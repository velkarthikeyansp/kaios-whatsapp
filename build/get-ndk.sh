#!/usr/bin/env bash
# Fetch the Android NDK (r21e, Google's own download) that builds voip/ and
# unpack just its compiler: about 1.2 GB to download, 2.4 GB on disk.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$ROOT/.work"; mkdir -p "$WORK"; cd "$WORK"
[ -d android-ndk-r21e/toolchains ] && { echo "NDK already in $WORK"; exit 0; }
curl -fL --retry 3 -o ndk.zip https://dl.google.com/android/repository/android-ndk-r21e-linux-x86_64.zip
echo "c3ebc83c96a4d7f539bd72c241b2be9dcd29bda9  ndk.zip" | sha1sum -c -
unzip -q ndk.zip 'android-ndk-r21e/toolchains/llvm/*' android-ndk-r21e/source.properties
rm ndk.zip
