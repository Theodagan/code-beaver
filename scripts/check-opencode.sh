#!/usr/bin/env bash
# The opencode plugin (packages/opencode): typecheck and every suite, the daemon-backed ones
# against the debug build of the daemon (cargo build first; scripts/check.sh does).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/packages/opencode"
[ -d node_modules ] || bun install --frozen-lockfile >/dev/null
[ -d plugins/code-beaver/node_modules ] || (cd plugins/code-beaver && bun install >/dev/null)
export CODE_BEAVER_BIN="${CODE_BEAVER_BIN:-$ROOT/target/debug/code-beaver}"
./node_modules/.bin/tsc --project plugins/code-beaver/tsconfig.json
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
if bun run test >"$log" 2>&1; then
  grep -E "^ℹ (pass|fail)|^ *[0-9]+ (pass|fail)" "$log" | paste -sd' ' -
  echo "opencode plugin: all checks passed"
else
  grep -E "\(fail\)|✖|error" "$log" | head -40
  echo "opencode plugin: checks FAILED (full log above)"
  exit 1
fi
