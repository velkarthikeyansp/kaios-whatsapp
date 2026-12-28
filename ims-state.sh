#!/usr/bin/env bash
# Is VoWiFi (IMS over Wi-Fi) up? Read-only. Two encrypted tunnel states (one
# each way) means the tunnel to the carrier stands.
#   ./ims-state.sh            print the state once
#   ./ims-state.sh wait 180   wait up to that many seconds for the tunnel
set -u
state() {
  timeout 20 adb shell 'echo "tunnel=$(ip xfrm state | grep -c ^src) forwarding=$(cat /proc/sys/net/ipv4/ip_forward)/$(cat /proc/sys/net/ipv6/conf/all/forwarding)"; logcat -d -b radio -v time | grep -E "ims_registered: [0-9]" | tail -1' < /dev/null | tr -d '\r'
}
S=$(state)
if [ "${1:-}" = wait ]; then
  END=$(($(date +%s) + ${2:-180}))
  while ! grep -q "tunnel=[1-9]" <<< "$S" && [ "$(date +%s)" -lt "$END" ]; do sleep 5; S=$(state); done
fi
echo "VoWiFi $(date +%T): $S"
grep -q "tunnel=[1-9]" <<< "$S"
