# Working notes

Status as of 2026-12-24.

## Instant notifications (`wake/oxz-wake.c`)
- `oxz-wake` is a root helper. On battery with the screen off it pings every 45 s, or every 300 s at 20% charge or less.
- Not yet tested: delivery while the phone sleeps.
- Not yet measured: battery drain. The guess is about 6% a day extra (assumes 80 mA awake and a 1500 mAh battery).
- To measure it, read `/data/local/oxidezap/wake.log` (and `wake.log.1`, the only older log kept). It gets a line about every 15 minutes with battery %, online state, pings and messages. Use only unplugged, online stretches, and compare with a night with Instant notifications off.
- `daemon.log` is in UTC.

## Installing
- `install-app.sh` overwrites the installed package. If the phone has a customised build (other name or icons), put the update on top of that package instead.
- Restarting b2g drops VoWiFi, which can stay down for more than 10 minutes. Turning airplane mode on and off makes it retry.
- `tools/home-carousel.py --apply` has a hardcoded list with the old Facebook entry, so it undoes the carousel change made for kaios-facebook.
