#!/usr/bin/env bash
# Every check, in the order a failure is cheapest to read:
# Rust unit tests → daemon/CLI end-to-end → opencode plugin (typecheck, suites, against the
# daemon) → Orca worker loads under Node → Orca manifest, panel render and worker test.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Shipped installer copies must not drift from the canonical root install.sh.
diff -q install.sh packages/opencode/install.sh >/dev/null
diff -q install.sh packages/orca/install.sh >/dev/null

echo "== cargo test"
cargo test --quiet
echo "== daemon + CLI end-to-end"
cargo build --quiet
scripts/e2e.sh target/debug/code-beaver
echo "== opencode plugin"
scripts/check-opencode.sh
echo "== Orca plugin"
scripts/build-orca.sh >/dev/null
cd packages/orca
# Orca runs the worker with Node's type stripping: no enums, no parameter properties, explicit .ts imports.
node --no-warnings --input-type=module -e "import('./src/worker.ts').then(() => console.log('worker loads under Node'))"
orca plugin validate . | head -1
orca plugin check . | tail -n +2
orca plugin test .
echo "all checks passed"
