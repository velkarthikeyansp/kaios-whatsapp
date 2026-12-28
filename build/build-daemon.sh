#!/usr/bin/env bash
# Cross-compile the oxidezap daemon (oxidezapd) and CLI (oxidezap-cli) as fully
# static armv7 musl binaries for the Nokia 8110 4G (Snapdragon 205, KaiOS 2.5.4).
#
# Uses the project's own release build (pinned Rust toolchain, its release
# profile and .cargo/config.toml). Adds only what cross-compiling needs: the
# armv7 musl C/C++ compiler, a static alsa-lib, and bindgen pointed at the musl
# headers. Output: dist/ (oxidezapd, oxidezap-cli, alsa/).
#
# Environment (all optional):
#   SRC   oxidezap source       default: <repo>/oxidezap-client (build/fetch-source.sh)
#   TC    musl cross toolchain  default: <repo>/toolchain/armv7l-linux-musleabihf-cross (build/get-toolchain.sh)
#   JOBS  parallel jobs         default: one per 3 GB of RAM, at most CPUs minus 2
#   MEM   memory cap (systemd)  default: 60% of RAM, e.g. MEM=6G
#
# Memory: the release profile uses fat LTO with one codegen unit, so the final
# link alone needs several GB. Uncapped, a build ran an 11 GB machine out of
# memory and swap and took it down. With systemd the build runs in a scope
# capped at MEM with little swap, so a runaway build is killed instead.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${SRC:-$ROOT/oxidezap-client}"
TC="${TC:-$ROOT/toolchain/armv7l-linux-musleabihf-cross}"
WORK="$ROOT/.work"
DIST="$ROOT/dist"
TARGET=armv7-unknown-linux-musleabihf
ALSA_VER="${ALSA_VER:-1.2.14}"
MEM_KB=$(awk '/MemTotal/ {print $2}' /proc/meminfo)
CPU_JOBS=$(( $(nproc) > 3 ? $(nproc) - 2 : 1 ))
RAM_JOBS=$(( MEM_KB / 3145728 )); [ "$RAM_JOBS" -ge 1 ] || RAM_JOBS=1
JOBS="${JOBS:-$(( RAM_JOBS < CPU_JOBS ? RAM_JOBS : CPU_JOBS ))}"
MEM="${MEM:-$(( MEM_KB * 6 / 10 / 1024 ))M}"
SYSROOT="$WORK/sysroot"
PREFIX="$TC/bin/armv7l-linux-musleabihf-"
export PATH="$HOME/.cargo/bin:$PATH"

CC="${PREFIX}gcc"; CXX="${PREFIX}g++"; AR="${PREFIX}ar"
[ -x "$CC" ] && [ -x "$CXX" ] || { echo "cross compiler missing under $TC (run build/get-toolchain.sh)" >&2; exit 1; }
[ -f "$SRC/Cargo.toml" ] || { echo "oxidezap source missing at $SRC (run build/fetch-source.sh)" >&2; exit 1; }
command -v cargo >/dev/null || { echo "cargo not found: install rustup (https://rustup.rs)" >&2; exit 1; }

# Build at low priority and under a memory cap, so the machine stays usable
# (if systemd is around; otherwise lower JOBS by hand on small machines).
if [ -z "${IN_SCOPE:-}" ] && command -v systemd-run >/dev/null && systemd-run --user --scope --quiet true 2>/dev/null; then
  echo "building with $JOBS jobs, memory capped at $MEM"
  exec env IN_SCOPE=1 JOBS="$JOBS" systemd-run --user --scope --quiet \
    -p CPUWeight=20 -p IOWeight=20 -p MemoryMax="$MEM" -p MemorySwapMax=512M \
    nice -n 10 ionice -c2 -n7 "$0" "$@"
fi
[ -n "${IN_SCOPE:-}" ] || echo "WARNING: no systemd scope, so no memory cap; with less than 12 GB RAM use JOBS=2" >&2
mkdir -p "$WORK"

# ---- 1. static alsa-lib (cpal -> alsa-sys) ----------------------------------
# Its config dir is the on-phone path, baked into the library. Installs are
# staged, so nothing is written to /data on this machine.
if [ ! -f "$SYSROOT/lib/libasound.a" ]; then
  mkdir -p "$WORK/src" && cd "$WORK/src"
  [ -d "alsa-lib-$ALSA_VER" ] || \
    curl -fsSL "https://www.alsa-project.org/files/pub/lib/alsa-lib-$ALSA_VER.tar.bz2" | tar xj
  cd "alsa-lib-$ALSA_VER"
  CC="$CC" AR="$AR" ./configure --host=arm-linux-musleabihf \
    --prefix="$SYSROOT" --enable-static --disable-shared \
    --disable-python --disable-ucm --disable-topology --disable-alisp \
    --with-configdir=/data/local/oxidezap/alsa \
    --with-plugindir=/data/local/oxidezap/alsa/plugins
  make -j"$JOBS"
  rm -rf "$WORK/stage" && make install DESTDIR="$WORK/stage"
  mkdir -p "$SYSROOT/share"
  cp -a "$WORK/stage$SYSROOT/." "$SYSROOT/"
  rm -rf "$SYSROOT/share/alsa" && cp -a "$WORK/stage/data/local/oxidezap/alsa" "$SYSROOT/share/alsa"
  rm -rf "$WORK/stage"
fi

# ---- 1b. the atomic shim the linker wrapper adds (see armv7-atomic-shim.c) ----
"$CC" -c -O2 -march=armv7-a -mfpu=vfpv3-d16 -mfloat-abi=hard -fPIC -Wall \
  "$ROOT/build/armv7-atomic-shim.c" -o "$WORK/armv7-atomic-shim.o"
export OXZ_TC="$TC" OXZ_SHIM="$WORK/armv7-atomic-shim.o"

# ---- 2. cargo build -----------------------------------------------------------
cd "$SRC"
rustup target add "$TARGET" >/dev/null 2>&1 || true
T=${TARGET//-/_}; TU=${T^^}
export "CC_$T=$CC" "CXX_$T=$CXX" "AR_$T=$AR"
# Rust's armv7 default is -mfpu=vfpv3-d16 (no NEON); libopus's runtime-dispatched
# NEON files then fail with "target specific option mismatch". The SD205's
# Cortex-A7 has NEON-VFPv4, so enable it for C/C++ only (same hard-float ABI).
export "CFLAGS_$T=-mfpu=neon-vfpv4" "CXXFLAGS_$T=-mfpu=neon-vfpv4"
export "CARGO_TARGET_${TU}_LINKER=$ROOT/build/armv7-musl-link.sh"
# bindgen (v4l2 camera bindings) parses the target's headers, not the host's.
export "BINDGEN_EXTRA_CLANG_ARGS_$T=--target=armv7-unknown-linux-musleabihf --sysroot=$TC/armv7l-linux-musleabihf -I$TC/armv7l-linux-musleabihf/include"
export PKG_CONFIG_ALLOW_CROSS=1 PKG_CONFIG_SYSROOT_DIR=/ \
       PKG_CONFIG_LIBDIR="$SYSROOT/lib/pkgconfig" PKG_CONFIG_ALL_STATIC=1
export CARGO_BUILD_JOBS="$JOBS"

date +"build started %F %T"
cargo build --release --locked --target "$TARGET" \
  -p oxidezap-daemon --bin oxidezapd \
  -p oxidezap-cli --bin oxidezap-cli
date +"build finished %F %T"

OUT="$SRC/target/$TARGET/release"
mkdir -p "$DIST" && rm -rf "$DIST/alsa"   # keep build-voip.sh's output
cp "$OUT/oxidezapd" "$OUT/oxidezap-cli" "$DIST/"
cp -r "$SYSROOT/share/alsa" "$DIST/alsa"
file "$DIST/oxidezapd" "$DIST/oxidezap-cli" 2>/dev/null || true
ls -lh "$DIST"
