# WhatsApp on KaiOS 2.5.4

A working WhatsApp setup for the **Nokia 8110 4G** (KaiOS 2.5.4), with:
- **Chats:** messages, photos, voice messages, video, documents, profile photos and notifications.
- **Linking:** link with a code on the phone, and link again after a logout.
- **Voice calls:** experimental.

It has two parts:

```
 ┌───────────── phone ─────────────────────────────────────────────┐
 │  Wabi app (KaiOS web app, ES5)                                  │
 │     │  ws://127.0.0.1:9527/ws  + /media sideband                │
 │  oxidezapd  (static armv7 Rust daemon, runs as root)  ──────────┼──► WhatsApp
 │     │  private socket, PCM                                      │
 │  oxz-voip (Android, one per call) ── OpenSL ES ── earpiece/mic  │
 └─────────────────────────────────────────────────────────────────┘
```

- **The daemon** is [oxidezap](https://github.com/oxidezap/client) (MIT), built
  with `build/build-daemon.sh` as one static binary for the phone's Cortex-A7.
  It talks to WhatsApp as a linked device, like WhatsApp Web, using
  [whatsapp-rust](https://github.com/oxidezap/whatsapp-rust).
- **The app** (`app/`) is a KaiOS front end written for the phone's
  browser engine (Gecko 48, plain ES5). It keeps within the phone's memory:
  about 38–40 MB in use. It is called **Wabi** on the phone
  (formerly OxideZap). See `app/README.md` for the app's features and keys.

> Unofficial. WhatsApp does not support third-party clients, and using one can
> get an account restricted. Use at your own risk.

## What you need

**The phone**
- A Nokia 8110 4G on KaiOS 2.5.4. This was built on software 17.00.17.01; other
  rooted KaiOS 2.5.x phones should run the daemon and app. Call audio goes
  through Android, so it should work on them too, but only the 8110 is tested.
- **Root over adb:** `adb shell id` must print `uid=0`. SELinux was permissive
  on the phone this was built on (`adb shell getenforce`).
- **For starting at boot** (optional but recommended): a boot hook that runs
  `/data/opt/init`. On the 8110 this is one line at the end of
  `/system/etc/init.qcom.post_boot.sh`:
  ```
  /data/opt/init & ###bootstrap###
  ```
  Adding it means remounting `/system` read-write, which belongs to your rooting
  method, so these scripts do not do it. Without the hook everything works until
  the next reboot; then start the daemon again with
  `adb shell sh /data/local/oxidezap/start.sh`.
- **WhatsApp on another phone** (the main one) to link from.

**The computer:** Linux x86_64 with
- `git`, `curl`, `make`, `pkg-config`, `file`, `zip`, `python3`;
- `clang`/`libclang` (used by bindgen);
- [rustup](https://rustup.rs). The daemon pins its own Rust version (1.100.0), and rustup installs it on first build.
- `adb` (Android platform tools);
- `node`, optional: it checks that the app's scripts are plain ES5.

The first daemon build takes a while and needs a few GB of disk and memory.
The release profile uses whole-program optimization, and its final link alone
needs several GB of RAM. `build-daemon.sh` therefore runs one job per 3 GB of
RAM, under a systemd memory cap of 60% of RAM (`JOBS=`/`MEM=` override both).
Uncapped, a build ran an 11 GB machine out of memory and crashed it. A rebuild
after a source update took about 12 minutes on an 8-thread machine.

## Build

```bash
build/get-toolchain.sh    # armv7 musl cross compiler (musl.cc, GCC 11.2.1) → toolchain/
build/fetch-source.sh     # oxidezap source at the tested commit → oxidezap-client/
build/get-ndk.sh          # Android NDK r21e, for the call audio helper (1.2 GB download)
build/build-voip.sh       # oxz-voip, the call audio helper → dist/
build/build-wake.sh       # oxz-wake, notifications while the phone sleeps → dist/
build/build-daemon.sh     # static alsa-lib + oxidezapd + oxidezap-cli → dist/
```

`fetch-source.sh` pins the commit this setup was tested with. `REF=<commit>`
builds another one. Newer daemons may change the call protocol version (see
Calls).

## Set up the phone

Connect the phone over USB with debugging enabled, then:

```bash
./install-daemon.sh    # daemon, scripts and boot hook → /data/local/oxidezap
./install-app.sh       # the Wabi app (restarts the phone UI, ~20 s black screen)
```

`install-app.sh` also:
- adds the app's permissions to `/data/local/permissions.sqlite`, since a
  sideloaded app gets none, so notifications, storage and the microphone would
  be refused;
- registers the app in `webapps.json`;
- bakes the daemon's access token into the app.

Both phone files are backed up to `phone-backup/` first.

### Link WhatsApp

1. Open **Wabi** on the phone. While the daemon isn't linked, it shows **Link WhatsApp**.
2. Press OK and type your number with the country code, e.g. `919876543210`.
3. The phone shows an 8-character code.
4. On your main phone, go to WhatsApp → Settings → **Linked devices** → **Link a device** → **Link with phone number instead**, and enter the code.
5. The first history sync takes a few minutes. The banner shows its progress.

From the computer instead: `adb shell /data/local/oxidezap/oxz auth --phone 919876543210`.

### Put it on the home screen

`tools/home-carousel.py --apply` puts Wabi in the middle of the home
screen's left carousel, so it's selected when the carousel opens. It writes the
launcher's `home.customization.sidemenu` setting through the phone's
developer tools socket, then restarts only the launcher.

## Update

```bash
build/fetch-source.sh && build/build-daemon.sh && ./install-daemon.sh   # daemon
./install-app.sh                                                       # app
```

`install-daemon.sh` restarts the daemon only if its binary changed.
Installing the app restarts the phone UI, and WhatsApp reconnects within
about 10 s.

## Notifications

There is no push server: the daemon on the phone is the only thing that hears
from WhatsApp, and Wabi shows the notifications. With **Instant notifications**
(Settings, on by default):
- **Wabi stays running, hidden.** If it is closed or killed, an alarm starts it
  again: after about a minute when you leave it, otherwise within 15 minutes.
- **`oxz-wake`** (`wake/`) keeps the connection up while the phone sleeps. On
  battery with the screen off it wakes the phone for about 2 s every 45 s; at
  20% battery or less, every 5 min. After a drop it has the daemon reconnect at
  once, and tries less often while there is no network. `start.sh` starts it.
- **`/data/local/oxidezap/wake.log`** has a line every 15 min with the battery
  level, the connection and whether Wabi is running. The interval is the
  helper's second argument, in seconds.

Without Wi-Fi or mobile data nothing arrives until the phone is online again.

## Calls (experimental)

- **Making and answering:** voice calls work from a chat's Options, contact info
  and the Calls list. Incoming calls ring while Wabi is running.
- **How it works:** the app uses the daemon's desktop protocol for calls, as the
  app's own protocol has none. For each call the daemon starts `oxz-voip`
  (`voip/`), a small program that plays and records through Android's own audio
  system (OpenSL ES). Android picks the earpiece or headset and the mic, so
  nothing is specific to one phone's sound card. The Speaker key writes
  `oxidezap/route.txt` to phone storage, and `oxz-voip` passes that on to Android.
- **Checking a phone:** `oxz-voip-probe` plays clicks in the earpiece, records
  them with the mic and prints the delay. On the 8110 that is about 300 ms there
  and back, or 350 ms through `oxz-voip`:
  ```bash
  adb push dist/oxz-voip dist/oxz-voip-probe /data/local/tmp/
  adb shell 'cd /data/local/tmp; chmod 755 oxz-voip*; ./oxz-voip-probe; OXZ_VOIP=./oxz-voip ./oxz-voip-probe'
  ```
- **Without `oxz-voip`** (not built, or a daemon without `build/patches/`) the
  daemon uses the sound card directly. `phone/oxz-callaudio.sh` then sets the
  8110's mixer before each call and confirms in `oxidezap/route.ack`.
- **If calls drop at once,** look for `Audio device setup failed` or `oxz-voip`
  in `/data/local/oxidezap/daemon.log`.
- **Protocol version:** the app speaks desktop protocol **47**, which is what the
  pinned daemon uses. A daemon built from newer source may use another number.
  Calls and *Link again* then report a version mismatch until
  `CONTROL_PROTOCOL` (`app/js/core.js`) and `PROTOCOL` (`app/js/calls.js`) are
  updated.
- **Expect rough edges:** no echo cancellation on speaker that we know of, and calls
  don't ring once the app is closed.

## Repository layout

| Path | What |
| --- | --- |
| `build/` | toolchain and source fetchers, the daemon build, the armv7 linker shim |
| `build/patches/` | our changes to the daemon, applied by `fetch-source.sh` |
| `wake/` | `oxz-wake`, which keeps WhatsApp reachable while the phone sleeps |
| `voip/` | `oxz-voip`, the call audio helper, and its test program |
| `phone/` | scripts installed to `/data/local/oxidezap` and `/data/opt/init` |
| `app/` | the Wabi KaiOS app (`app/README.md`) |
| `install-daemon.sh`, `install-app.sh` | put it all on the phone |
| `tools/home-carousel.py` | put Wabi in the middle of the home screen carousel |
| `tools/oxz-call-test.py` | place or answer a call from the computer (needs `adb forward tcp:9527 tcp:9527` and the token) |

On the phone, everything lives in `/data/local/oxidezap`:
- `oxidezapd`, `oxidezap-cli` and `alsa/`;
- `start.sh` and `oxz`;
- the audio scripts;
- `home/`, `run/` and `tmp/`, which hold the account database, the media cache and the token at `run/oxidezap/web.token`.

Logs are `daemon.log`, `boot.log` and `callaudio.log`.

## Troubleshooting

- **"Daemon offline" in the app:**
  - Check it's running: `adb shell 'ps | grep oxidezapd'`.
  - Read the log: `adb shell tail -50 /data/local/oxidezap/daemon.log`.
  - Start it: `adb shell sh /data/local/oxidezap/start.sh`.
- **The app says "No daemon token":** run `./install-app.sh` again once the daemon has created `run/oxidezap/web.token`.
- **Wi-Fi calling (VoWiFi) stops after installing the app:** restarting the phone UI turns IP forwarding off. `install-app.sh` turns it back on, and a reboot does too.
- **Scripting this phone over adb:**
  - `adb shell` always exits 0, whatever the command does, so test its output instead.
  - The phone's `pidof` prints every process.
  - Background jobs can keep `adb shell` open, so use `timeout`.

## Uninstall

1. Remove Wabi from the phone's app list, or delete its `webapps.json` entry with the UI stopped.
2. Stop the call audio helper and the daemon, then delete their folder:
   `adb shell 'kill $(cat /data/local/oxidezap/run/callaudio.pid); pkill oxidezapd; rm -r /data/local/oxidezap'`.
3. Remove the oxidezap line from `/data/opt/init`.
4. Remove the linked device from WhatsApp on your main phone.

## Credits and licences

- **The daemon:**
  - oxidezap — MIT;
  - whatsapp-rust — MIT;
  - alsa-lib — LGPL-2.1, statically linked: `build/build-daemon.sh` and
    the pinned sources here are what's needed to rebuild and relink it.
- **The app's PDF viewer:** PDF.js 1.10.100 — Apache-2.0 (`app/lib/`, unmodified).
- **The app's design** follows solid-telekram (GPL-3.0). It was re-implemented, not copied.
- **This repository's own files** (app, scripts) don't carry a licence yet.
