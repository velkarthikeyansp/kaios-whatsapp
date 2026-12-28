#!/usr/bin/env bash
# Build oxz-wake (wake/), which keeps WhatsApp reachable while the phone
# sleeps. Output: dist/oxz-wake.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NDK="${NDK:-$ROOT/.work/android-ndk-r21e}"
CC="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/armv7a-linux-androideabi21-clang"
[ -x "$CC" ] || { echo "no NDK at $NDK (run build/get-ndk.sh)" >&2; exit 1; }
mkdir -p "$ROOT/dist"
"$CC" -O2 -s -Wall -Wextra -Werror -o "$ROOT/dist/oxz-wake" "$ROOT/wake/oxz-wake.c"
ls -l "$ROOT/dist/oxz-wake"
