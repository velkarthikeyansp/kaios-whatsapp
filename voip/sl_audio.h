/* Call audio through Android's own audio system (OpenSL ES).
 *
 * 16 kHz mono S16, in 20 ms blocks. Playback is on the voice stream, so the
 * phone's audio policy picks the earpiece, headset or speaker; nothing here
 * touches the mixer. */
#ifndef SL_AUDIO_H
#define SL_AUDIO_H
#include <stdint.h>

#define RATE 16000
#define BLOCK 320 /* samples: 20 ms */

/* Called on OpenSL's own threads; must not block. */
typedef void (*play_cb)(int16_t *out, void *user);      /* fill BLOCK samples */
typedef void (*rec_cb)(const int16_t *in, void *user);  /* take BLOCK samples */

/* Open both directions, then start them: no callback runs before sl_run. 0 on
 * success; on failure everything is closed again and the reason is on stderr. */
int sl_open(play_cb play, rec_cb rec, void *user);
int sl_run(void);
void sl_stop(void);
/* The recording preset that opened (see SLES/OpenSLES_AndroidConfiguration.h). */
unsigned sl_preset(void);
#endif
