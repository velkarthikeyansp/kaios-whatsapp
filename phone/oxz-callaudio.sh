#!/system/bin/sh
# Switch the phone's audio path for OxideZap calls.
#
# oxidezapd plays and records call audio on hw:0,0 (MultiMedia1). On this
# Qualcomm sound card that front end cannot even start until a mixer path
# links it to the earpiece/speaker and mic (the kernel refuses with "no
# backend DAIs enabled"), and the daemon opens it the moment a call is placed
# or answered: if the path is not there yet, the call fails on the spot. So
# the app arms the path first, through a file in phone storage:
#
#   oxidezap/route.txt   "<earpiece|speaker|off> <token>"   written by the app
#   oxidezap/route.ack   "<mode> <token>"                   written back here
#
# A new token arms the path; the app waits for the ack, then dials or
# answers. While oxidezapd holds the mic (a call is up) the path follows the
# file's mode (speaker toggling); when it lets go, or if nothing uses an armed
# path within 45 s, the path goes off. The phone's audio service rewrites the
# mixer whenever it plays a sound itself, so during a call it is re-applied
# every few seconds.
D=/data/local/oxidezap
STATUS=/proc/asound/card0/pcm0c/sub0/status
DIRS="/storage/emulated/oxidezap /sdcard/oxidezap"
cur=off; n=0; last_tok=; armed_at=-1; in_call=0

route_file() {
  for d in $DIRS; do [ -f "$d/route.txt" ] && { echo "$d"; return; }; done
}

while true; do
  n=$((n + 1))
  dir=$(route_file)
  mode=off; tok=
  if [ -n "$dir" ]; then
    set -- $(cat "$dir/route.txt" 2>/dev/null)
    mode=${1:-off}; tok=$2
    case "$mode" in speaker|earpiece|off) ;; *) mode=earpiece ;; esac
  fi
  if [ -n "$tok" ] && [ "$tok" != "$last_tok" ]; then
    last_tok=$tok
    if [ "$mode" = off ]; then armed_at=-1; else armed_at=$n; fi
  fi

  # Is the mic held by oxidezapd? (This phone's pidof is broken: it prints
  # every pid, so ask the owner's own command line.)
  own=$(sed -n 's/^owner_pid[[:space:]]*:[[:space:]]*//p' "$STATUS" 2>/dev/null)
  holding=0
  if [ -n "$own" ] && grep -q oxidezapd /proc/$own/cmdline 2>/dev/null; then holding=1; fi

  want=off
  if [ $holding = 1 ]; then
    in_call=1
    if [ "$mode" = off ]; then want=earpiece; else want=$mode; fi
  elif [ $in_call = 1 ]; then
    in_call=0; armed_at=-1                      # the call ended
  elif [ $armed_at -ge 0 ] && [ $((n - armed_at)) -lt 45 ]; then
    want=$mode                                  # armed, waiting for the call
  else
    armed_at=-1
  fi

  if [ "$want" != "$cur" ] || { [ "$want" != off ] && [ $((n % 4)) -eq 0 ]; }; then
    sh $D/oxz-audio.sh "$want" >/dev/null 2>&1
    [ "$want" != "$cur" ] && echo "$(date +%T) call audio: $want"
    cur=$want
  fi
  # Tell the app the path is in place for its token.
  if [ -n "$dir" ] && [ -n "$tok" ]; then
    ack="$cur $tok"
    [ "$(cat "$dir/route.ack" 2>/dev/null)" = "$ack" ] || echo "$ack" > "$dir/route.ack"
  fi
  sleep 1
done
