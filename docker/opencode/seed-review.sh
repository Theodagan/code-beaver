#!/usr/bin/env bash
# Seeds the demo checkout with a finished, mocked Code Beaver review so the opencode UI (sidebar,
# finding detail, report, testing advice) can be explored at once, without running a reviewer.
# Goes through the daemon's real review.start / review.publish, so the data is what a reviewer
# would have produced. Idempotent: does nothing when the checkout already has findings.
#
#   seed-review.sh <code-beaver binary> <demo checkout> <report.json>
set -euo pipefail
bin="$1" dir="$2" report="$3"
cd "$dir"
if ! "$bin" findings --all --dir "$dir" | grep -q '^No '; then exit 0; fi
started="$("$bin" call review.start "$(printf '{"directory":"%s","sessionId":"demo-seed","actionId":"demo-seed-review","scope":"uncommitted","name":"Demo review · cart discounts"}' "$dir")")"
request="$(printf '%s' "$started" | python3 -c 'import json,sys; print(json.load(sys.stdin)["request"]["id"])')"
fingerprint="$(printf '%s' "$started" | python3 -c 'import json,sys; print(json.load(sys.stdin)["request"]["snapshot"]["sourceFingerprint"])')"
"$bin" review publish --dir "$dir" --request "$request" --fingerprint "$fingerprint" --file "$report"
