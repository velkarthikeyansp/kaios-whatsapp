/* oxz-voip: call audio for oxidezapd, through Android's audio system.
 *
 * The daemon starts one per call, with a stream socket as stdin, and ends it
 * by closing that socket. On the socket, both ways: 16 kHz mono S16LE, no
 * framing. The helper first writes one byte, 'R', once both directions are
 * open; if they do not open it exits instead, and the call is refused.
 *
 *   daemon -> socket -> ring -> voice stream (earpiece, headset or speaker)
 *   mic    -> socket -> daemon
 *
 * Earpiece or speaker is read from the route file the app writes ("speaker
 * <token>"): the one given as argument, or oxidezap/route.txt in the phone's
 * storage. Android is then told, as for any call, and moves the sound. */
#include <dlfcn.h>
#include <errno.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include "sl_audio.h"

/* The daemon writes 60 ms at a time. Start playing (and restart after running
 * dry) with that much in hand, and never hold more than RING_MAX: beyond it
 * the oldest audio goes, so a stall costs a gap and not a lasting delay. */
#define PREFILL (RATE * 60 / 1000)
#define RING_MAX (RATE * 180 / 1000)
/* Audio that is still waiting at the lowest point of a whole second is only
 * delay (it piles up while Android starts its output), so it is dropped. */
#define TRIM_EVERY 50 /* blocks */
#define SOCK 0

static int16_t ring[RING_MAX];
static int head, count, filling = 1;
static int low = RING_MAX, blocks;
static unsigned underruns, dropped, trimmed, mic_dropped;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;

static void play(int16_t *out, void *u) {
  (void)u;
  pthread_mutex_lock(&lock);
  if (filling && count >= PREFILL) filling = 0;
  int n = filling ? 0 : count < BLOCK ? count : BLOCK;
  for (int i = 0; i < n; i++) out[i] = ring[(head + i) % RING_MAX];
  head = (head + n) % RING_MAX;
  count -= n;
  if (n < BLOCK) {
    if (!filling) underruns++;
    filling = 1;
  }
  if (filling) {
    low = RING_MAX;
    blocks = 0;
  } else {
    if (count < low) low = count;
    if (++blocks == TRIM_EVERY) {
      if (low > BLOCK) {
        int cut = low - BLOCK / 2;
        head = (head + cut) % RING_MAX;
        count -= cut;
        trimmed += cut;
      }
      low = RING_MAX;
      blocks = 0;
    }
  }
  pthread_mutex_unlock(&lock);
  memset(out + n, 0, (BLOCK - n) * sizeof *out);
}

static void push(const int16_t *in, int n) {
  pthread_mutex_lock(&lock);
  for (int i = 0; i < n; i++) {
    if (count == RING_MAX) {
      head = (head + 1) % RING_MAX;
      count--;
      dropped++;
    }
    ring[(head + count++) % RING_MAX] = in[i];
  }
  pthread_mutex_unlock(&lock);
}

/* A block this small goes onto a Unix socket whole or not at all, so dropping
 * one never leaves the stream half a sample out. */
static void record(const int16_t *in, void *u) {
  (void)u;
  if (send(SOCK, in, BLOCK * 2, MSG_DONTWAIT | MSG_NOSIGNAL) < 0) mic_dropped++;
}

/* ---- earpiece or speaker ------------------------------------------------ */

/* android::AudioSystem::setForceUse(FOR_COMMUNICATION, NONE or SPEAKER). Not
 * an NDK function, so looked up by name: without it calls stay on whatever
 * the phone picks, which is the earpiece. */
static int (*set_force_use)(int usage, int config);

static void find_routing(void) {
  void *h = dlopen("libmedia.so", RTLD_NOW);
  if (h)
    set_force_use = (int (*)(int, int))dlsym(
        h, "_ZN7android11AudioSystem11setForceUseE24audio_policy_force_use_t25audio_policy_forced_cfg_t");
  if (!set_force_use) fprintf(stderr, "oxz-voip: no speaker switching on this phone\n");
}

static void route(int speaker) {
  static int current;
  if (!set_force_use || speaker == current) return;
  int r = set_force_use(0, speaker);
  fprintf(stderr, "oxz-voip: %s (%d)\n", speaker ? "speaker" : "earpiece", r);
  current = speaker;
}

static FILE *open_route(const char *path) {
  static const char *const usual[] = {"/storage/emulated/oxidezap/route.txt",
                                      "/sdcard/oxidezap/route.txt"};
  if (path) return fopen(path, "r");
  FILE *f = fopen(usual[0], "r");
  return f ? f : fopen(usual[1], "r");
}

static int wants_speaker(const char *path, int now) {
  char b[8] = "";
  FILE *f = open_route(path);
  if (!f) return now; /* the app replaces the file by deleting it first */
  size_t n = fread(b, 1, 7, f);
  fclose(f);
  return n ? !strncmp(b, "speaker", 7) : now;
}

int main(int argc, char **argv) {
  const char *route_file = argc > 1 ? argv[1] : NULL;
  signal(SIGPIPE, SIG_IGN);
  int size = 8192; /* a few mic blocks; more would only be delay */
  setsockopt(SOCK, SOL_SOCKET, SO_SNDBUF, &size, sizeof size);

  find_routing();
  int speaker = wants_speaker(route_file, 0);
  route(speaker);
  /* 'R' before anything records, so it is the first byte on the socket. */
  if (sl_open(play, record, NULL) || send(SOCK, "R", 1, MSG_NOSIGNAL) != 1 || sl_run()) {
    route(0);
    return 1;
  }
  fprintf(stderr, "oxz-voip: call audio open, recording preset %u\n", sl_preset());

  unsigned char buf[4096];
  size_t have = 0;
  for (;;) {
    struct pollfd p = {SOCK, POLLIN, 0};
    int r = poll(&p, 1, 250);
    if (r < 0 && errno != EINTR) break;
    if (r > 0) {
      ssize_t n = read(SOCK, buf + have, sizeof buf - have);
      if (n == 0 || (n < 0 && errno != EINTR)) break; /* the call ended */
      if (n > 0) {
        have += n;
        push((int16_t *)buf, have / 2);
        if (have & 1) buf[0] = buf[have - 1];
        have &= 1;
      }
    }
    static int ticks;
    if (r == 0 || ++ticks % 4 == 0) route(speaker = wants_speaker(route_file, speaker));
  }

  /* If Android's audio service is stuck, closing can hang: do not outlive the
   * call holding the mic. */
  alarm(3);
  sl_stop();
  route(0);
  fprintf(stderr, "oxz-voip: closed; %u gaps, %u ms dropped, %u ms trimmed, %u mic blocks dropped\n",
          underruns, dropped * 1000 / RATE, trimmed * 1000 / RATE, mic_dropped);
  return 0;
}
