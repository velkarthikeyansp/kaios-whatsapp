#!/usr/bin/env bash
# Install (or update) the Wabi app on a rooted Nokia 8110 4G over adb.
# Run install-daemon.sh first.
#
# 1. Checks the scripts parse as ES5 (Gecko 48), if node is available.
# 2. Makes sure the daemon allows the app's origin (app://oxidezap.local):
#    pushes phone/start.sh and restarts oxidezapd once if it does not yet.
# 3. Bakes the daemon's web token into config.js and packages the app.
# 4. Registers it in /data/local/webapps/webapps.json (backed up under
#    phone-backup/ first) with the phone UI stopped, then restarts the UI
#    (about 20 s of black screen) and restores IP forwarding for VoWiFi.
#
# With --quick, steps 1 to 3 and then only the package is replaced: for updates
# that change no permission. No black screen, and VoWiFi stays up.
set -euo pipefail

WORK="$(cd "$(dirname "$0")" && pwd)"
APP="$WORK/app"
ID="oxidezap.local"
NAME="Wabi"
DEST="/data/local/webapps/$ID"
D=/data/local/oxidezap
TOKEN_FILE="$D/run/oxidezap/web.token"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

# 1. Gecko 48 syntax guard.
if command -v node >/dev/null; then "$APP/tools/check.sh" | tail -1; else echo "node not found; skipping the ES5 check"; fi

# 2. The daemon must list our origin in --web-allow.
adb push "$WORK/phone/start.sh" "$D/start.sh" >/dev/null
adb shell chmod 755 "$D/start.sh"
PID=$(adb shell 'ps | grep "[o]xidezapd"' | awk '{print $2}' | head -1)
if [ -z "$PID" ] || ! adb shell "tr '\\0' ' ' < /proc/$PID/cmdline" | grep -q "app://$ID"; then
  echo "restarting oxidezapd so it allows app://$ID"
  [ -n "$PID" ] && adb shell "kill $PID"
  # (adb shell does not return exit codes on this phone: test the output.)
  for _ in 1 2 3 4 5 6 7 8 9 10; do adb shell 'ps | grep "[o]xidezapd"' | grep -q oxidezapd || break; sleep 1; done
  timeout 30 adb shell "sh $D/start.sh > /dev/null 2>&1" < /dev/null || true
  sleep 3
fi

# 3. Token and package.
TOKEN="$(adb shell cat "$TOKEN_FILE" | tr -d '\r\n')"
[ "${#TOKEN}" -ge 16 ] || { echo "could not read the token from $TOKEN_FILE" >&2; exit 1; }
mkdir "$STAGE/app"
cp -r "$APP"/{index.html,style.css,manifest.webapp,icon56.png,icon112.png,js,lib} "$STAGE/app/"
printf 'var OXZ_URL = "ws://127.0.0.1:9527/ws";\nvar OXZ_TOKEN = "%s";\n' "$TOKEN" > "$STAGE/app/config.js"
# With oxz-voip, Android sets the audio path and no script has to confirm it.
if adb shell "ls $D/oxz-voip 2>/dev/null" | grep -q oxz-voip; then
  echo 'var OXZ_ANDROID_AUDIO = true;' >> "$STAGE/app/config.js"
fi
(cd "$STAGE/app" && zip -qr "$STAGE/application.zip" .)
echo "package: $(stat -c %s "$STAGE/application.zip") bytes"

# --quick: the app is installed already and its permissions have not changed.
# The phone's own installer swaps the package; the phone UI keeps running.
if [ "${1:-}" = --quick ]; then
  "$WORK/tools/register-app.py" "$ID" "$STAGE/application.zip" --restart
  echo "updated"; exit 0
fi

# 4. Register with the UI stopped. Restarting b2g also restarts netd, which
# turns IP forwarding off; VoWiFi (IMS over IWLAN) needs it, so remember it.
IMS=0; "$WORK/ims-state.sh" && IMS=1
FWD=$(adb shell 'cat /proc/sys/net/ipv4/ip_forward /proc/sys/net/ipv6/conf/all/forwarding' | tr -d '\r' | tr '\n' ' ')
adb shell stop b2g
mkdir -p "$WORK/phone-backup"
adb pull /data/local/webapps/webapps.json "$STAGE/webapps.json" >/dev/null
cp "$STAGE/webapps.json" "$WORK/phone-backup/webapps.json.$(date +%Y%m%d-%H%M%S)"

python3 -I - "$STAGE/webapps.json" "$ID" "$NAME" <<'PY'
import json, sys, time
path, app_id, name = sys.argv[1], sys.argv[2], sys.argv[3]
apps = json.load(open(path))
old = apps.get(app_id, {})
local_id = old.get("localId") or max(v.get("localId", 0) for v in apps.values()) + 1
apps[app_id] = {
    "origin": "app://" + app_id,
    "installOrigin": "app://" + app_id,
    "manifestURL": "app://" + app_id + "/manifest.webapp",
    "appStatus": 2, "receipts": [], "kind": "packaged",
    "installTime": old.get("installTime", int(time.time() * 1000)),
    "updateTime": int(time.time() * 1000),
    "installState": "installed", "removable": True, "id": app_id,
    "basePath": "/data/local/webapps", "localId": local_id,
    "sideloaded": True, "enabled": True, "blockedStatus": 0,
    "name": name, "csp": "", "role": "", "redirects": None,
    "widgetPages": [], "userAgentInfo": "", "additionalLanguages": {},
    "installerAppId": 0, "installerIsBrowser": False, "storeId": "",
    "storeVersion": 0, "downloading": False, "readyToApplyDownload": False,
}
json.dump(apps, open(path, "w"))
open(path + ".localid", "w").write(str(local_id))
print("registered", app_id, "localId", local_id)
PY

# 5. Grant the manifest's permissions. A sideloaded webapps.json entry gets
# none on its own (Gecko only installs them through its installer), and
# without them notifications, alarms, storage and the microphone are refused.
adb pull /data/local/permissions.sqlite "$STAGE/permissions.sqlite" >/dev/null
cp "$STAGE/permissions.sqlite" "$WORK/phone-backup/permissions.sqlite.$(date +%Y%m%d-%H%M%S)"
python3 -I - "$STAGE/permissions.sqlite" "app://$ID^appId=$(cat "$STAGE/webapps.json.localid")" <<'PY'
import sqlite3, sys, time
db, origin = sys.argv[1], sys.argv[2]
perms = ["desktop-notification", "alarms", "systemXHR", "audio-capture",
         "audio-channel-content", "audio-channel-normal", "indexedDB", "contacts-read",
         "device-storage:sdcard-read", "device-storage:sdcard-write", "device-storage:sdcard-create",
         "device-storage:pictures-read", "device-storage:pictures-write", "device-storage:pictures-create",
         "device-storage:videos-read", "device-storage:videos-write", "device-storage:videos-create",
         "device-storage:music-read", "device-storage:music-write", "device-storage:music-create"]
c = sqlite3.connect(db)
c.execute("delete from moz_perms where origin = ?", (origin,))
now = int(time.time() * 1000)
for p in perms:
    c.execute("insert into moz_perms (origin, type, permission, expireType, expireTime, modificationTime) values (?,?,1,0,0,?)", (origin, p, now))
# Location stays a question the phone asks (3 = prompt).
c.execute("insert into moz_perms (origin, type, permission, expireType, expireTime, modificationTime) values (?,?,3,0,0,?)", (origin, "geolocation", now))
c.commit(); c.close()
print("granted", len(perms) + 1, "permissions to", origin)
PY

adb shell mkdir -p "$DEST"
adb push "$STAGE/application.zip" "$DEST/application.zip" >/dev/null
adb push "$APP/manifest.webapp" "$DEST/manifest.webapp" >/dev/null
adb push "$STAGE/webapps.json" /data/local/webapps/webapps.json >/dev/null
adb push "$STAGE/permissions.sqlite" /data/local/permissions.sqlite >/dev/null
adb shell chmod 600 "$DEST/application.zip" "$DEST/manifest.webapp" /data/local/webapps/webapps.json /data/local/permissions.sqlite
adb shell start b2g
set -- $FWD
if [ "$1" = 1 ] || [ "$2" = 1 ]; then
  sleep 20
  adb shell "echo $1 > /proc/sys/net/ipv4/ip_forward; echo $2 > /proc/sys/net/ipv6/conf/all/forwarding; echo 2 > /proc/sys/net/ipv6/conf/wlan0/accept_ra"
  echo "restored IP forwarding ($1 $2) for VoWiFi"
fi
# 6. Let Gecko's own installer see the package too, or Share in the phone's
# Contacts app does not offer it.
"$WORK/tools/register-app.py" "$ID" "$STAGE/application.zip" || echo "WARNING: not registered as a share target (above)"
if [ "$IMS" = 1 ]; then
  echo "waiting up to 4 minutes for VoWiFi to come back"
  sleep 45  # the old tunnel lingers for some seconds before it drops
  "$WORK/ims-state.sh" wait 180 || echo "WARNING: VoWiFi was up before and is not back yet. The modem can wait 10 minutes between tries; airplane mode on and off makes it retry at once."
fi
echo "installed; the phone UI is restarting. Look for '$NAME' in the app list."
