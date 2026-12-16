#!/usr/bin/env bash
# Builds the release daemon and places it in the Orca plugin (packages/orca/bin/code-beaver),
# where the plugin's worker looks first.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
cargo build --release
mkdir -p packages/orca/bin
# Copy then rename: overwriting the file in place while a daemon runs from it leaves macOS with a
# stale code signature for that file, and it kills the new binary at launch (exit 137).
cp target/release/code-beaver packages/orca/bin/.code-beaver.new
mv -f packages/orca/bin/.code-beaver.new packages/orca/bin/code-beaver
echo "packages/orca/bin/code-beaver ($(du -h packages/orca/bin/code-beaver | cut -f1))"
