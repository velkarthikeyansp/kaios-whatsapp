#!/usr/bin/env bash
# Fetch the oxidezap source (MIT, https://github.com/oxidezap/client) at the
# commit this setup was built and run with. Override with REF=<commit|branch>.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/oxidezap-client"
REF="${REF:-a77fc4c7aeda2106e7103cfae2dbbc777c6f10c8}"
[ -d "$DIR/.git" ] || git clone https://github.com/oxidezap/client "$DIR"
git -C "$DIR" fetch --quiet origin
git -C "$DIR" checkout --quiet "$REF"
echo "oxidezap-client at $(git -C "$DIR" rev-parse --short HEAD)"
