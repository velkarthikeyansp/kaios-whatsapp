/* Can this phone do call audio through OpenSL ES from our process, and with
 * what delay? Plays a short tone burst once a second on the voice stream while
 * recording the mic, then finds each burst in the recording.
 *
 *   oxz-voip-probe [seconds] [out.raw]     raw is 16 kHz mono S16LE
 *   OXZ_VOIP=<oxz-voip> oxz-voip-probe ...  the same through the helper, fed
 *                                          60 ms at a time as the daemon does */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "sl_audio.h"

#define MAX_S 20
#define BURST (RATE / 50) /* 20 ms */
#define TONE 1000.0

static int16_t rec[RATE * MAX_S];
static volatile int rec_n, play_n;
static int total;
/* When each burst was handed over, and when the first recording arrived. */
static double t_burst[MAX_S + 2], t_rec0;

static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}

static void play(int16_t *out, void *u) {
  (void)u;
  if (play_n % RATE == RATE / 2 && play_n / RATE < MAX_S + 2) t_burst[play_n / RATE] = now();
  for (int i = 0; i < BLOCK; i++) {
    int p = (play_n + i) % RATE - RATE / 2; /* bursts at 0.5 s, 1.5 s, ... */
    out[i] = p >= 0 && p < BURST ? (int16_t)(20000 * sin(2 * M_PI * TONE * p / RATE)) : 0;
  }
  play_n += BLOCK;
}

static void record(const int16_t *in, void *u) {
  (void)u;
  if (!rec_n) t_rec0 = now();
  if (rec_n + BLOCK <= total) memcpy(rec + rec_n, in, BLOCK * 2);
  rec_n += BLOCK;
}

/* Strength of the tone in the BURST samples from s. */
static double tone_at(int s) {
  double a = 0, b = 0;
  for (int i = 0; i < BURST; i++) {
    a += rec[s + i] * cos(2 * M_PI * TONE * i / RATE);
    b += rec[s + i] * sin(2 * M_PI * TONE * i / RATE);
  }
  return sqrt(a * a + b * b) * 2 / BURST;
}

/* Stand in for the daemon: start the helper, write 60 ms every 60 ms, read. */
static int through_helper(const char *helper, int secs) {
  int sv[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv)) return perror("socketpair"), 1;
  double t0 = now();
  pid_t pid = fork();
  if (pid == 0) {
    dup2(sv[0], 0);
    close(sv[0]);
    close(sv[1]);
    execl(helper, helper, getenv("OXZ_ROUTE"), (char *)NULL);
    _exit(127);
  }
  close(sv[0]);
  char ok = 0;
  if (read(sv[1], &ok, 1) != 1 || ok != 'R') return fprintf(stderr, "helper did not start\n"), 1;
  printf("helper ready after %.0f ms\n", (now() - t0) * 1000);
  double start = now(), next = start;
  int16_t out[BLOCK * 3], in[BLOCK];
  size_t have = 0;
  while (now() - start < secs + 1) {
    if (now() >= next) {
      for (int i = 0; i < 3; i++) play(out + i * BLOCK, NULL);
      if (write(sv[1], out, sizeof out) != sizeof out) break;
      next += 0.06;
    }
    ssize_t n;
    while ((n = recv(sv[1], (char *)in + have, sizeof in - have, MSG_DONTWAIT)) > 0)
      if ((have += n) == sizeof in) record(in, NULL), have = 0;
    if (n == 0) break;
    usleep(2000);
  }
  close(sv[1]);
  int st;
  t0 = now();
  waitpid(pid, &st, 0);
  printf("helper exit status %d, %.0f ms after the call ended\n", st, (now() - t0) * 1000);
  return 0;
}

int main(int argc, char **argv) {
  int secs = argc > 1 ? atoi(argv[1]) : 6;
  if (secs < 2 || secs > MAX_S) secs = 6;
  total = secs * RATE;
  const char *helper = getenv("OXZ_VOIP");
  if (helper) {
    if (through_helper(helper, secs)) return 1;
  } else {
    if (sl_open(play, record, NULL) || sl_run()) return 1;
    printf("opened: uid %d, recording preset %u\n", (int)getuid(), sl_preset());
    sleep(secs + 1);
    sl_stop();
  }
  int got = rec_n < total ? rec_n : total, played = play_n;

  int peak = 0;
  double sum = 0;
  for (int i = 0; i < got; i++) {
    int v = abs(rec[i]);
    if (v > peak) peak = v;
    sum += (double)rec[i] * rec[i];
  }
  printf("played %d samples, recorded %d, peak %d, rms %.0f\n", played, got, peak,
         got ? sqrt(sum / got) : 0);
  /* The first block handed over began 20 ms before it arrived. */
  double rec_start = t_rec0 - (double)BLOCK / RATE;
  for (int n = 0; n < MAX_S; n++) {
    double sent = t_burst[n] - rec_start;
    if (!t_burst[n]) break;
    int from = (int)(sent * RATE), best = 0;
    if (from + RATE * 8 / 10 + BURST > got) break;
    if (from < 0) continue;
    double top = 0, floor_ = 0;
    int count = 0;
    for (int s = from; s < from + RATE * 8 / 10; s += 16) {
      double v = tone_at(s);
      floor_ += v;
      count++;
      if (v > top) top = v, best = s;
    }
    floor_ /= count;
    printf("burst %d: round trip %4.0f ms, tone %.0f, average %.0f%s\n", n,
           (best - from) * 1000.0 / RATE, top, floor_, top > 5 * floor_ ? "" : "  (not clear)");
  }
  if (argc > 2) {
    FILE *f = fopen(argv[2], "wb");
    if (f) fwrite(rec, 2, got, f), fclose(f);
  }
  return 0;
}
