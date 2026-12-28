#!/usr/bin/env bash
# Build the call audio helper (voip/) against Android's own libraries.
# One build for every armv7 KaiOS 2.5 phone. Output: dist/oxz-voip and the
# test program dist/oxz-voip-probe.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NDK="${NDK:-$ROOT/.work/android-ndk-r21e}"
CC="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/armv7a-linux-androideabi21-clang"
[ -x "$CC" ] || { echo "no NDK at $NDK (run build/get-ndk.sh)" >&2; exit 1; }
mkdir -p "$ROOT/dist"; cd "$ROOT/voip"
FLAGS=(-O2 -s -Wall -Wextra -Werror)
"$CC" "${FLAGS[@]}" -o "$ROOT/dist/oxz-voip" oxz-voip.c sl_audio.c -lOpenSLES -ldl
"$CC" "${FLAGS[@]}" -o "$ROOT/dist/oxz-voip-probe" probe.c sl_audio.c -lOpenSLES -lm
ls -l "$ROOT/dist/oxz-voip" "$ROOT/dist/oxz-voip-probe"
