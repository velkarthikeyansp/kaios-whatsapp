#include "sl_audio.h"

#include <SLES/OpenSLES.h>
#include <SLES/OpenSLES_Android.h>
#include <SLES/OpenSLES_AndroidConfiguration.h>
#include <stdio.h>
#include <string.h>

/* Blocks queued in each direction. Two is the least that keeps one playing
 * while the next is filled. */
#define QUEUED 2

static SLObjectItf engine_obj, mix_obj, play_obj, rec_obj;
static SLEngineItf engine;
static SLPlayItf play_itf;
static SLRecordItf rec_itf;
static SLAndroidSimpleBufferQueueItf play_q, rec_q;
static int16_t play_buf[QUEUED][BLOCK], rec_buf[QUEUED][BLOCK];
static int play_i, rec_i;
static play_cb on_play;
static rec_cb on_rec;
static void *cb_user;
static unsigned preset_used;

#define TRY(what, expr)                                              \
  do {                                                               \
    SLresult r_ = (expr);                                            \
    if (r_ != SL_RESULT_SUCCESS) {                                   \
      fprintf(stderr, "opensl: %s failed: %u\n", what, (unsigned)r_); \
      return -1;                                                     \
    }                                                                \
  } while (0)

static void play_done(SLAndroidSimpleBufferQueueItf q, void *ctx) {
  (void)ctx;
  int16_t *b = play_buf[play_i];
  play_i = (play_i + 1) % QUEUED;
  on_play(b, cb_user);
  (*q)->Enqueue(q, b, sizeof play_buf[0]);
}

static void rec_done(SLAndroidSimpleBufferQueueItf q, void *ctx) {
  (void)ctx;
  int16_t *b = rec_buf[rec_i];
  rec_i = (rec_i + 1) % QUEUED;
  on_rec(b, cb_user);
  (*q)->Enqueue(q, b, sizeof rec_buf[0]);
}

static SLDataFormat_PCM pcm(void) {
  SLDataFormat_PCM f = {SL_DATAFORMAT_PCM, 1, SL_SAMPLINGRATE_16,
                        SL_PCMSAMPLEFORMAT_FIXED_16, SL_PCMSAMPLEFORMAT_FIXED_16,
                        SL_SPEAKER_FRONT_CENTER, SL_BYTEORDER_LITTLEENDIAN};
  return f;
}

static int open_engine(void) {
  TRY("create engine", slCreateEngine(&engine_obj, 0, NULL, 0, NULL, NULL));
  TRY("realize engine", (*engine_obj)->Realize(engine_obj, SL_BOOLEAN_FALSE));
  TRY("engine interface", (*engine_obj)->GetInterface(engine_obj, SL_IID_ENGINE, &engine));
  return 0;
}

static int open_player(void) {
  TRY("create output mix", (*engine)->CreateOutputMix(engine, &mix_obj, 0, NULL, NULL));
  TRY("realize output mix", (*mix_obj)->Realize(mix_obj, SL_BOOLEAN_FALSE));
  SLDataLocator_AndroidSimpleBufferQueue loc = {SL_DATALOCATOR_ANDROIDSIMPLEBUFFERQUEUE, QUEUED};
  SLDataFormat_PCM fmt = pcm();
  SLDataSource src = {&loc, &fmt};
  SLDataLocator_OutputMix out = {SL_DATALOCATOR_OUTPUTMIX, mix_obj};
  SLDataSink sink = {&out, NULL};
  const SLInterfaceID ids[] = {SL_IID_ANDROIDSIMPLEBUFFERQUEUE, SL_IID_ANDROIDCONFIGURATION};
  const SLboolean need[] = {SL_BOOLEAN_TRUE, SL_BOOLEAN_TRUE};
  TRY("create player", (*engine)->CreateAudioPlayer(engine, &play_obj, &src, &sink, 2, ids, need));
  SLAndroidConfigurationItf cfg;
  TRY("player config", (*play_obj)->GetInterface(play_obj, SL_IID_ANDROIDCONFIGURATION, &cfg));
  SLint32 stream = SL_ANDROID_STREAM_VOICE;
  TRY("voice stream", (*cfg)->SetConfiguration(cfg, SL_ANDROID_KEY_STREAM_TYPE, &stream, sizeof stream));
  TRY("realize player", (*play_obj)->Realize(play_obj, SL_BOOLEAN_FALSE));
  TRY("play interface", (*play_obj)->GetInterface(play_obj, SL_IID_PLAY, &play_itf));
  TRY("player queue", (*play_obj)->GetInterface(play_obj, SL_IID_ANDROIDSIMPLEBUFFERQUEUE, &play_q));
  TRY("player callback", (*play_q)->RegisterCallback(play_q, play_done, NULL));
  return 0;
}

static int open_recorder(SLuint32 preset) {
  SLDataLocator_IODevice dev = {SL_DATALOCATOR_IODEVICE, SL_IODEVICE_AUDIOINPUT,
                                SL_DEFAULTDEVICEID_AUDIOINPUT, NULL};
  SLDataSource src = {&dev, NULL};
  SLDataLocator_AndroidSimpleBufferQueue loc = {SL_DATALOCATOR_ANDROIDSIMPLEBUFFERQUEUE, QUEUED};
  SLDataFormat_PCM fmt = pcm();
  SLDataSink sink = {&loc, &fmt};
  const SLInterfaceID ids[] = {SL_IID_ANDROIDSIMPLEBUFFERQUEUE, SL_IID_ANDROIDCONFIGURATION};
  const SLboolean need[] = {SL_BOOLEAN_TRUE, SL_BOOLEAN_TRUE};
  TRY("create recorder", (*engine)->CreateAudioRecorder(engine, &rec_obj, &src, &sink, 2, ids, need));
  SLAndroidConfigurationItf cfg;
  TRY("recorder config", (*rec_obj)->GetInterface(rec_obj, SL_IID_ANDROIDCONFIGURATION, &cfg));
  TRY("recording preset", (*cfg)->SetConfiguration(cfg, SL_ANDROID_KEY_RECORDING_PRESET, &preset, sizeof preset));
  TRY("realize recorder", (*rec_obj)->Realize(rec_obj, SL_BOOLEAN_FALSE));
  TRY("record interface", (*rec_obj)->GetInterface(rec_obj, SL_IID_RECORD, &rec_itf));
  TRY("recorder queue", (*rec_obj)->GetInterface(rec_obj, SL_IID_ANDROIDSIMPLEBUFFERQUEUE, &rec_q));
  TRY("recorder callback", (*rec_q)->RegisterCallback(rec_q, rec_done, NULL));
  preset_used = preset;
  return 0;
}

static void destroy(SLObjectItf *o) {
  if (*o) (**o)->Destroy(*o);
  *o = NULL;
}

static int open_all(void) {
  if (open_engine() || open_player()) return -1;
  /* Voice communication asks for the phone's own call processing where it has
   * any. Not every phone has that input, hence the plain mic after it. */
  if (open_recorder(SL_ANDROID_RECORDING_PRESET_VOICE_COMMUNICATION)) {
    destroy(&rec_obj);
    if (open_recorder(SL_ANDROID_RECORDING_PRESET_GENERIC)) return -1;
  }
  return 0;
}

static int run_all(void) {
  memset(play_buf, 0, sizeof play_buf);
  play_i = rec_i = 0;
  for (int i = 0; i < QUEUED; i++) {
    TRY("queue recording", (*rec_q)->Enqueue(rec_q, rec_buf[i], sizeof rec_buf[i]));
    TRY("queue playback", (*play_q)->Enqueue(play_q, play_buf[i], sizeof play_buf[i]));
  }
  TRY("start recording", (*rec_itf)->SetRecordState(rec_itf, SL_RECORDSTATE_RECORDING));
  TRY("start playback", (*play_itf)->SetPlayState(play_itf, SL_PLAYSTATE_PLAYING));
  return 0;
}

int sl_open(play_cb play, rec_cb rec, void *user) {
  on_play = play;
  on_rec = rec;
  cb_user = user;
  if (open_all() == 0) return 0;
  sl_stop();
  return -1;
}

int sl_run(void) {
  if (run_all() == 0) return 0;
  sl_stop();
  return -1;
}

void sl_stop(void) {
  /* Destroy waits for a callback in progress, so none runs after this. */
  destroy(&rec_obj);
  destroy(&play_obj);
  destroy(&mix_obj);
  destroy(&engine_obj);
}

unsigned sl_preset(void) { return preset_used; }
