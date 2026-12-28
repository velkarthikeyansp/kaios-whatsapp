#!/usr/bin/env bash
# Fetch the oxidezap source (MIT, https://github.com/oxidezap/client) at the
# commit this setup was built and run with. Override with REF=<commit|branch>.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/oxidezap-client"
REF="${REF:-a77fc4c7aeda2106e7103cfae2dbbc777c6f10c8}"
[ -d "$DIR/.git" ] || git clone https://github.com/oxidezap/client "$DIR"
# Our changes are patches on top; take them off before moving to another commit.
for p in "$ROOT"/build/patches/*.patch; do
  if git -C "$DIR" apply -R --check "$p" 2>/dev/null; then git -C "$DIR" apply -R "$p"; fi
done
git -C "$DIR" fetch --quiet origin
git -C "$DIR" checkout --quiet "$REF"
for p in "$ROOT"/build/patches/*.patch; do git -C "$DIR" apply "$p"; done
echo "oxidezap-client at $(git -C "$DIR" rev-parse --short HEAD), with build/patches applied"
