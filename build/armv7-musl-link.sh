#!/bin/sh
# Linker for armv7-unknown-linux-musleabihf, set by build-daemon.sh.
#
# The static alsa-lib and the toolchain's libstdc++ (via openh264) are both
# built for the toolchain's armv5te default, and call three legacy __sync
# helpers out of line. Rust's compiler_builtins lacks those three, and libgcc's
# copy lives in one object with others that compiler_builtins already defines
# (duplicate symbols). So link a native armv7 shim with exactly those three
# (see armv7-atomic-shim.c). OXZ_TC and OXZ_SHIM come from build-daemon.sh.
exec "$OXZ_TC/bin/armv7l-linux-musleabihf-gcc" "$@" "$OXZ_SHIM"
