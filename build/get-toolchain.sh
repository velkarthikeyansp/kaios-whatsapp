#!/usr/bin/env bash
# Fetch the prebuilt armv7 musl cross toolchain (GCC 11.2.1, from musl.cc) into
# <repo>/toolchain/. Linux x86_64 hosts only.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NAME=armv7l-linux-musleabihf-cross
mkdir -p "$ROOT/toolchain"
if [ -x "$ROOT/toolchain/$NAME/bin/armv7l-linux-musleabihf-gcc" ]; then
  echo "toolchain already present"; exit 0
fi
curl -fL "https://musl.cc/$NAME.tgz" | tar xz -C "$ROOT/toolchain"
"$ROOT/toolchain/$NAME/bin/armv7l-linux-musleabihf-gcc" --version | head -1
