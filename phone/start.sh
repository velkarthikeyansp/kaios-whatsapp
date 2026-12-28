#!/system/bin/sh
# Start the oxidezap daemon detached, with the web bridge for the Gecko app.
# Called at boot by /data/opt/init; safe to run by hand (does nothing if running).
D=/data/local/oxidezap
cd "$D" || exit 1
export HOME=$D/home XDG_RUNTIME_DIR=$D/run TMPDIR=$D/tmp RUST_LOG=${RUST_LOG:-info}
# Call audio. With oxz-voip installed the daemon runs it for each call and
# Android routes the sound. Without it the daemon uses the sound card itself,
# and oxz-callaudio.sh sets the mixer around calls; one copy of that.
# (toolbox ps shows it only as "sh", so check the pid file's cmdline).
P=$(cat $D/run/callaudio.pid 2>/dev/null)
if [ -x $D/oxz-voip ]; then
  export OXZ_VOIP_HELPER=$D/oxz-voip
  if grep -q callaudio /proc/${P:-0}/cmdline 2>/dev/null; then
    kill $P; sh $D/oxz-audio.sh off > /dev/null
  fi
elif ! grep -q callaudio /proc/${P:-0}/cmdline 2>/dev/null; then
  nohup sh $D/oxz-callaudio.sh >> $D/callaudio.log 2>&1 < /dev/null &
  echo $! > $D/run/callaudio.pid
fi
# Keeps WhatsApp reachable while the phone sleeps (wake/oxz-wake.c).
if [ -x $D/oxz-wake ] && ! ps | grep -q "[o]xz-wake"; then
  [ -f $D/wake.log ] && mv -f $D/wake.log $D/wake.log.1
  nohup $D/oxz-wake $D/run/oxidezap/web.token >> $D/wake.log 2>&1 < /dev/null &
fi
if ps | grep -q "[o]xidezapd"; then
  echo "oxidezapd already running"; exit 0
fi
[ -f daemon.log ] && mv -f daemon.log daemon.log.1
nohup ./oxidezapd --headless --web 127.0.0.1:9527 \
  --web-allow app://oxidezap.local \
  > daemon.log 2>&1 < /dev/null &
PID=$!
# Stay a moment: if this shell exits at once (the last command of an adb
# session), the session can take the daemon down before nohup has set it up.
sleep 2
if kill -0 $PID 2>/dev/null; then echo "oxidezapd started (pid $PID)"; else echo "oxidezapd failed to start; see $D/daemon.log"; exit 1; fi
