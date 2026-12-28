#!/usr/bin/env bash
# Install (or update) the oxidezap daemon on a rooted Nokia 8110 4G over adb.
#
# Everything lives in /data/local/oxidezap:
#   oxidezapd, oxidezap-cli   the daemon and its CLI (from dist/)
#   alsa/                     alsa-lib config (its path is baked into the build)
#   home/.asoundrc            routes the daemon's audio through hw:0,0
#   start.sh                  starts the daemon (and the call audio helper)
#   oxz                       runs the CLI against the running daemon
#   oxz-voip                  plays and records call audio through Android
#   oxz-audio.sh              without oxz-voip: sets the audio path
#   oxz-callaudio.sh          without oxz-voip: switches it around calls
# and /data/opt/init starts it at boot (see README: boot hook).
#
# The daemon is restarted only when its binary changes or it is not running.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
DIST="$ROOT/dist"
D=/data/local/oxidezap
sh_() { timeout 30 adb shell "$@" < /dev/null; }
# This phone's adbd does not pass exit codes back (adb shell false exits 0),
# so test on the phone and compare what it prints.
ok() { [ "$(sh_ "if $1; then echo y; fi" | tr -d '\r')" = y ]; }

[ -x "$DIST/oxidezapd" ] && [ -x "$DIST/oxidezap-cli" ] && [ -d "$DIST/alsa" ] || {
  echo "dist/ is incomplete: run build/build-daemon.sh first" >&2; exit 1; }
adb get-state >/dev/null 2>&1 || { echo "no phone on adb" >&2; exit 1; }
[ "$(sh_ id -u | tr -d '\r')" = 0 ] || { echo "adb shell is not root on this phone" >&2; exit 1; }

echo "phone: $(sh_ getprop ro.product.model | tr -d '\r'), $(sh_ getprop ro.build.version.base_os | tr -d '\r')"
sh_ "mkdir -p $D/home $D/run $D/tmp $D/alsa && chmod 777 $D/home $D/tmp"

# Binary: only push (and restart) when it differs.
local_sum=$(md5sum "$DIST/oxidezapd" | cut -d' ' -f1)
phone_sum=$(sh_ "md5sum $D/oxidezapd 2>/dev/null" | cut -d' ' -f1 | tr -d '\r')
restart=0
if [ "$local_sum" != "$phone_sum" ]; then
  echo "pushing oxidezapd ($(du -h "$DIST/oxidezapd" | cut -f1))"
  PID=$(sh_ 'ps | grep "[o]xidezapd"' | awk '{print $2}' | head -1)
  if [ -n "$PID" ]; then sh_ "kill $PID"; restart=1; sleep 2; fi
  adb push "$DIST/oxidezapd" "$D/oxidezapd" >/dev/null
fi
adb push "$DIST/oxidezap-cli" "$D/oxidezap-cli" >/dev/null
adb push "$DIST/alsa/." "$D/alsa/" >/dev/null
adb push "$ROOT/phone/asoundrc" "$D/home/.asoundrc" >/dev/null
for f in start.sh oxz oxz-audio.sh oxz-callaudio.sh; do adb push "$ROOT/phone/$f" "$D/$f" >/dev/null; done
# The call audio helper needs a daemon built with build/patches/.
if [ -x "$DIST/oxz-voip" ] && grep -q OXZ_VOIP_HELPER "$DIST/oxidezapd"; then
  adb push "$DIST/oxz-voip" "$D/oxz-voip" >/dev/null
  sh_ "chmod 755 $D/oxz-voip"
  echo "call audio: through Android (oxz-voip)"
else
  sh_ "rm -f $D/oxz-voip"
  echo "call audio: sound card and mixer scripts (no oxz-voip in dist/, or a daemon without the patch)"
fi
sh_ "chmod 755 $D/oxidezapd $D/oxidezap-cli $D/start.sh $D/oxz $D/oxz-audio.sh $D/oxz-callaudio.sh"

# Instant notifications while the phone sleeps. Replaced under a new name, as
# the old one may be running; the new one starts with start.sh below.
if [ -x "$DIST/oxz-wake" ]; then
  adb push "$DIST/oxz-wake" "$D/oxz-wake.new" >/dev/null
  sh_ "chmod 755 $D/oxz-wake.new; mv -f $D/oxz-wake.new $D/oxz-wake"
  WPID=$(sh_ 'ps | grep "[o]xz-wake"' | awk '{print $2}' | head -1)
  [ -z "$WPID" ] || sh_ "kill $WPID"
else
  echo "note: no dist/oxz-wake (build/build-wake.sh): notifications wait while the phone sleeps"
fi

# Boot hook: the bootstrap line must already call /data/opt/init (README).
if ok "grep -q /data/opt/init /system/etc/init.qcom.post_boot.sh"; then
  if ok "grep -q oxidezap/start.sh /data/opt/init 2>/dev/null"; then
    echo "boot hook: already starts oxidezap"
  elif ok "[ -f /data/opt/init ]"; then
    echo "boot hook: adding oxidezap to the existing /data/opt/init"
    sh_ "echo '(sleep 20; $D/start.sh >> $D/boot.log 2>&1) &' >> /data/opt/init"
  else
    sh_ "mkdir -p /data/opt"
    adb push "$ROOT/phone/opt-init" /data/opt/init >/dev/null
    sh_ "chmod 755 /data/opt/init"
    echo "boot hook: installed /data/opt/init"
  fi
else
  echo "WARNING: nothing runs /data/opt/init at boot on this phone, so the daemon"
  echo "         will not start by itself after a reboot. See README: boot hook."
fi

# Start (a no-op for the daemon if it is already running; starts the helper).
sh_ "sh $D/start.sh > /dev/null 2>&1"
sleep 3
if ok 'ps | grep -q "[o]xidezapd"'; then
  echo "oxidezapd running$( [ $restart = 1 ] && echo ' (restarted with the new binary)')"
  ok "[ -f $D/run/oxidezap/web.token ]" && echo "web token present" || echo "web token not created yet (wait a few seconds)"
else
  echo "oxidezapd did not start: adb shell tail -30 $D/daemon.log" >&2; exit 1
fi
"$ROOT/ims-state.sh" || echo "note: VoWiFi is not up"
echo "next: ./install-app.sh"
