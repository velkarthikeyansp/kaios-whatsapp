/* oxz-wake: keeps WhatsApp reachable while the phone sleeps, cheaply.
 *
 * The phone suspends when its screen is off, and then the daemon's timers stop
 * and WhatsApp drops the connection. A permanent wake lock would fix that and
 * empty the battery. This wakes the phone for a moment instead:
 *
 *  - every PING_S (battery, screen off): one small send, so the connection
 *    stays up. A message arriving on it then wakes the phone through Wi-Fi;
 *  - on a message: hold the phone awake a few seconds so Wabi can notify;
 *  - on a dropped connection: hold it awake and tell the daemon to reconnect
 *    now, not after its own back-off (up to 15 min), backing off here instead
 *    when there is no network;
 *  - battery at LOW_PCT or less: only every SAVER_S.
 *
 * It also asks the low-memory killer to prefer other apps over a hidden Wabi.
 * All locks have a timeout, so if this dies the phone sleeps as before.
 * Off while Wabi's "Instant notifications" is off (oxidezap/instant.txt).
 *
 *   oxz-wake TOKEN_FILE [PING_S]     log: stdout */
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#define PORT 9527
#define BOOTTIME 7
#define BOOTTIME_ALARM 9
#define SAVER_S 300
#define LOW_PCT 20
#define KEEP 4096 /* only the start of a frame matters here */
#define WABI_ADJ 300 /* below keyboard and launcher, above other hidden apps */

static int ping_s = 45, alarm_fd, ws = -1, online, account;
static const char *token_file;
static char frame[KEEP + 1];

static void say(const char *f, ...) {
  char t[32]; time_t n = time(0); struct tm tm;
  strftime(t, sizeof t, "%m-%d %H:%M:%S", localtime_r(&n, &tm));
  printf("%s ", t);
  va_list a; va_start(a, f); vprintf(f, a); va_end(a);
  putchar('\n'); fflush(stdout);
}

static int slurp(const char *p, char *b, int n) {
  int f = open(p, O_RDONLY | O_CLOEXEC), r = f < 0 ? -1 : (int)read(f, b, n - 1);
  if (f >= 0) close(f);
  b[r > 0 ? r : 0] = 0;
  return r;
}
static int number(const char *p, int other) {
  char b[32]; return slurp(p, b, sizeof b) > 0 ? atoi(b) : other;
}
static void spit(const char *p, const char *s) {
  int f = open(p, O_WRONLY | O_CLOEXEC);
  if (f >= 0) { if (write(f, s, strlen(s)) < 0) { /* best effort */ } close(f); }
}
/* A later, shorter hold must not cut a longer one short. */
static int64_t held_until;
static int64_t now_ms(void) {
  struct timespec t; clock_gettime(BOOTTIME, &t);
  return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}
static void hold(int ms) {
  int64_t end = now_ms() + ms; char b[64];
  if (end <= held_until) return;
  held_until = end;
  snprintf(b, sizeof b, "oxz_wake %lld", ms * 1000000LL);
  spit("/sys/power/wake_lock", b);
}

static int screen_on(void) { return number("/sys/class/leds/lcd-backlight/brightness", 0) > 0; }
static int battery(void) { return number("/sys/class/power_supply/battery/capacity", 100); }
static int charging(void) {
  char b[32]; slurp("/sys/class/power_supply/battery/status", b, sizeof b);
  return !strncmp(b, "Charging", 8) || !strncmp(b, "Full", 4);
}
static int enabled(void) {
  static const char *at[] = { "/storage/emulated/oxidezap/instant.txt", "/sdcard/oxidezap/instant.txt" };
  char b[16];
  for (unsigned i = 0; i < sizeof at / sizeof *at; i++)
    if (slurp(at[i], b, sizeof b) > 0) return strncmp(b, "off", 3) != 0;
  return 1;
}

/* Gecko sets a hidden app's score back now and then, so this is repeated. */
static int protect_wabi(void) {
  DIR *d = opendir("/proc"); struct dirent *e; int found = 0;
  if (!d) return 0;
  while ((e = readdir(d))) {
    char p[64], b[32], v[16];
    int pid = atoi(e->d_name);
    if (pid <= 0) continue;
    snprintf(p, sizeof p, "/proc/%d/comm", pid); slurp(p, b, sizeof b);
    if (strcmp(b, "Wabi\n") && strcmp(b, "WhatsApp\n")) continue;
    found = 1;
    snprintf(p, sizeof p, "/proc/%d/oom_score_adj", pid);
    if (number(p, 0) > WABI_ADJ) { snprintf(v, sizeof v, "%d", WABI_ADJ); spit(p, v); }
  }
  closedir(d);
  return found;
}

/* ---- a small WebSocket client ---- */
static int put(int s, const void *b, size_t n) {
  while (n) {
    ssize_t r = send(s, b, n, MSG_NOSIGNAL);
    if (r <= 0) return -1;
    b = (const char *)b + r; n -= r;
  }
  return 0;
}
static int get(int s, void *b, size_t n) {
  while (n) {
    ssize_t r = recv(s, b, n, 0);
    if (r <= 0) return -1;
    b = (char *)b + r; n -= r;
  }
  return 0;
}
static int emit(int s, int op, const char *t, size_t n) { /* zero mask: loopback */
  uint8_t h[8] = { 0x80 | op }; int k;
  if (n < 126) { h[1] = 0x80 | n; k = 2; } else { h[1] = 0x80 | 126; h[2] = n >> 8; h[3] = n; k = 4; }
  if (put(s, h, k)) return -1;
  memset(h, 0, 4);
  return put(s, h, 4) || put(s, t, n) ? -1 : 0;
}
static int text(int s, const char *t) { return emit(s, 1, t, strlen(t)); }
/* 1 = text in `frame` (its first KEEP bytes), 0 = other, -1 = closed */
static int next(int s) {
  uint8_t h[8]; uint64_t n;
  if (get(s, h, 2)) return -1;
  int op = h[0] & 15;
  n = h[1] & 127;
  if (n == 126) { if (get(s, h, 2)) return -1; n = h[0] << 8 | h[1]; }
  else if (n == 127) { if (get(s, h, 8)) return -1; n = 0; for (int i = 0; i < 8; i++) n = n << 8 | h[i]; }
  size_t k = n < KEEP ? n : KEEP;
  if (get(s, frame, k)) return -1;
  frame[k] = 0;
  char skip[2048];
  for (n -= k; n; ) { size_t c = n < sizeof skip ? n : sizeof skip; if (get(s, skip, c)) return -1; n -= c; }
  if (op == 8) return -1;
  if (op == 9) return emit(s, 10, frame, k < 125 ? k : 125);
  return op == 1;
}
static int dial(void) {
  char tok[128], q[512], c; struct timeval tv = { 10, 0 };
  struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(PORT) };
  if (slurp(token_file, tok, sizeof tok) <= 0) return -1;
  tok[strcspn(tok, "\r\n")] = 0;
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  int s = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (s < 0) return -1;
  setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  setsockopt(s, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);
  snprintf(q, sizeof q, "GET /ws?token=%s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\n"
    "Connection: Upgrade\r\nSec-WebSocket-Key: b3h6LXdha2UtaGVscGVyIQ==\r\nSec-WebSocket-Version: 13\r\n"
    "Origin: app://oxidezap.local\r\n\r\n", tok, PORT);
  if (connect(s, (void *)&a, sizeof a) || put(s, q, strlen(q))) goto bad;
  size_t n = 0;
  while (n < 4 || memcmp(q + n - 4, "\r\n\r\n", 4)) {
    if (n >= sizeof q - 1 || get(s, &c, 1)) goto bad;
    q[n++] = c;
  }
  q[n] = 0;
  if (strstr(q, " 101 ")) return s;
bad:
  close(s);
  return -1;
}

static void set_online(int on) {
  if (on != online) say(on ? "online" : "offline");
  online = on;
}
static int is_connected(void) { return strstr(frame, "\"state\":\"connected\"") != 0; }

static void attach(void) {
  if ((ws = dial()) < 0) return;
  text(ws, "{\"id\":1,\"action\":\"hello\",\"params\":{\"protocol\":1,\"client_name\":\"oxz-wake\","
           "\"read_only\":false,\"session_events\":true,\"account_selection\":true}}");
  for (int i = 0, r; i < 200; i++) {
    if ((r = next(ws)) < 0) break;
    if (!r || !strstr(frame, "\"id\":1")) continue;
    char *a = strstr(frame, "\"local_account\":");
    if (!strstr(frame, "\"status\":\"ok\"")) { say("daemon refused: %.120s", frame); break; }
    account = a ? atoi(a + 16) : 0;
    text(ws, "{\"id\":2,\"action\":\"get_status\"}");
    say("attached to the daemon");
    return;
  }
  close(ws); ws = -1;
}

/* The daemon's other protocol has the "reconnect now" button. */
static void reconnect_now(void) {
  int s = dial(); char b[256];
  if (s < 0) return;
  snprintf(b, sizeof b, "{\"id\":1,\"request\":\"hello\",\"protocol\":47,\"scope\":{\"scope\":\"account\",\"account\":%d},"
    "\"session_events\":false,\"owns_window\":false,\"call_video\":false}", account);
  text(s, b);
  for (int i = 0, r, sent = 0; i < 50; i++) {
    if ((r = next(s)) < 0) break;
    if (!r) continue;
    if (strstr(frame, "\"type\":\"error\"")) { say("reconnect: %.160s", frame); break; }
    if (!sent && strstr(frame, "\"type\":\"hello\"")) { sent = 1; text(s, "{\"id\":2,\"request\":\"reconnect_session\"}"); }
    else if (sent && strstr(frame, "\"id\":2")) break;
  }
  close(s);
}

static void arm(int s) {
  struct itimerspec t = { { 0, 0 }, { s, 0 } };
  syscall(__NR_timerfd_settime, alarm_fd, 0, &t, 0);
}

int main(int c, char **v) {
  setvbuf(stdout, 0, _IOLBF, 0);
  if (c < 2) { fprintf(stderr, "usage: oxz-wake TOKEN_FILE [PING_S]\n"); return 2; }
  token_file = v[1];
  if (c > 2 && atoi(v[2]) >= 15) ping_s = atoi(v[2]);
  signal(SIGPIPE, SIG_IGN);
  alarm_fd = syscall(__NR_timerfd_create, BOOTTIME_ALARM, O_CLOEXEC);
  if (alarm_fd < 0) { say("no wake-up timer: %s", strerror(errno)); return 1; }
  say("start, every %d s", ping_s);
  int misses = 0; unsigned pings = 0, messages = 0; int64_t report = now_ms();
  arm(1);
  for (;;) {
    struct pollfd p[2] = { { alarm_fd, POLLIN, 0 }, { ws, POLLIN, 0 } };
    if (poll(p, ws < 0 ? 1 : 2, -1) < 0) continue;
    if (ws >= 0 && p[1].revents) {
      int r = next(ws);
      if (r < 0) { say("daemon connection closed"); close(ws); ws = -1; online = 0; hold(3000); arm(5); }
      else if (r && strstr(frame, "\"event\":\"message_received\"")) {
        if (strstr(frame, "status@broadcast")) { hold(1500); continue; } /* never notified */
        messages++; hold(8000); protect_wabi();
      } else if (r && (strstr(frame, "\"event\":\"connection_changed\"") || strstr(frame, "\"id\":2,") || strstr(frame, "\"id\":2}"))) {
        int on = is_connected();
        set_online(on);
        if (on) { misses = 0; hold(8000); arm(ping_s); } /* queued messages follow */
        else if (enabled()) { hold(12000); arm(3); }
      }
    }
    if (p[0].revents) {
      uint64_t n;
      if (read(alarm_fd, &n, sizeof n) < 0) { /* spurious */ }
      if (!enabled()) { arm(SAVER_S); continue; }
      hold(2000);
      int saver = !charging() && battery() <= LOW_PCT, wait = saver ? SAVER_S : ping_s;
      if (ws < 0) { attach(); if (ws < 0) wait = 60; }
      else if (!online) {
        /* 3 tries close together, then slower: no network is no reason to burn */
        hold(12000);
        reconnect_now();
        if (!saver) wait = misses < 3 ? 15 : misses < 10 ? 60 : SAVER_S;
        misses++;
      } else if (!screen_on() && !charging()) {
        text(ws, "{\"id\":3,\"action\":\"set_presence\",\"params\":{\"state\":\"unavailable\"}}");
        pings++;
      }
      int wabi = protect_wabi();
      if (now_ms() - report >= 900000) {
        say("battery %d%%%s, %s, Wabi %s, %u pings, %u messages", battery(), charging() ? " charging" : "",
          online ? "online" : "offline", wabi ? "running" : "closed", pings, messages);
        report = now_ms(); pings = messages = 0;
      }
      arm(wait);
    }
  }
}
