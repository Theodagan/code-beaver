#!/usr/bin/env bash
# Seeds /work with the demo project when nothing is mounted there, so a review can be tried at once.
set -euo pipefail
if [ -z "$(ls -A /work 2>/dev/null)" ]; then
  cp -R /opt/code-beaver-demo/. /work/
fi
if [ ! -d /work/.git ] && [ -f /work/.code-beaver-demo ]; then
  (cd /work && rm .code-beaver-demo && mv src/cart.ts.changed /tmp/cart.ts.changed \
    && git init -q && git add . && git commit -qm "demo: initial version" \
    && mv /tmp/cart.ts.changed src/cart.ts)
  echo "Demo project ready in /work: src/cart.ts has uncommitted changes worth reviewing."
fi
if [ -f /opt/code-beaver-demo-review/report.json ] && git -C /work log --format=%s -1 2>/dev/null | grep -q '^demo: initial version$'; then
  # A finished, mocked review so the UI can be explored without running a reviewer (idempotent).
  /opt/code-beaver-demo-review/seed-review.sh code-beaver /work /opt/code-beaver-demo-review/report.json >/dev/null \
    && echo "Demo review published: 5 findings to explore." || echo "Could not seed the demo review." >&2
fi
if [ -f /run/code-beaver/host-auth.json ]; then
  opencode auth import /run/code-beaver/host-auth.json >/dev/null && echo "Imported the host's opencode logins."
fi
exec "$@"
