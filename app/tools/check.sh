#!/usr/bin/env bash
# Gecko 48 guard: every script must parse as plain ES5 (no arrows, let/const,
# template strings, classes...). Uses acorn: from ACORN_DIR if set, else npx.
set -euo pipefail
cd "$(dirname "$0")/.."
for f in js/*.js; do
  if [ -n "${ACORN_DIR:-}" ]; then
    node "$ACORN_DIR/node_modules/acorn/bin/acorn" --ecma5 --silent "$f"
  else
    npx --yes acorn@8 --ecma5 --silent "$f"
  fi
  echo "ES5 ok: $f"
done
# APIs newer than Firefox 48 that parse fine but fail at run time.
if grep -nE '\.(includes|padStart|padEnd|closest|append|prepend|replaceWith|toggleAttribute)\(|Object\.(values|entries)|\bfetch\(|Symbol\.|\.flat\(|scrollIntoView\(\{' js/*.js | grep -vE '^[^:]+:[0-9]+:\s*(\*|//)'; then
  echo "post-Firefox-48 API used (above)" >&2; exit 1
fi
echo "API scan ok"
