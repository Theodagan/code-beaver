#!/usr/bin/env bash
# Runs opencode 2 with this repository's Code Beaver plugin inside Docker, isolated from the
# opencode installed on this machine (its own config, agents, sessions and daemon).
#
#   scripts/opencode-docker.sh                 # the demo project (a cart with bugs to review)
#   scripts/opencode-docker.sh ~/code/my-app   # your project, mounted read-write at /work
#   scripts/opencode-docker.sh --rebuild       # supported too; every launch checks source changes
#   scripts/opencode-docker.sh --host-auth     # copy this machine's opencode logins in (auth export/import)
#   scripts/opencode-docker.sh -- bash         # a shell in the container instead of opencode
#
# Provider credentials: ANTHROPIC_API_KEY / OPENAI_API_KEY / OPENROUTER_API_KEY / GEMINI_API_KEY
# are passed through when set; --host-auth exports this machine's opencode logins into a private
# temporary file, mounts it read-only, and the container imports it at start (then it is deleted).
# Sessions and findings persist in the Docker volume `code-beaver-opencode-data`.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE=code-beaver-opencode
host_auth=0
project=""
command=()
while [ $# -gt 0 ]; do
  case "$1" in
    --rebuild) : ;; # Compatibility: the image is now refreshed on every launch.
    --host-auth) host_auth=1 ;;
    --) shift; command=("$@"); break ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) project="$1" ;;
  esac
  shift
done
# Docker reuses unchanged layers, but must see the current source before starting the TUI.
# Merely checking that the image exists leaves previous plugin code and artwork installed.
docker build -f "$ROOT/docker/opencode/Dockerfile" -t "$IMAGE" "$ROOT"
args=(--rm -it --name "code-beaver-opencode-$$" -v code-beaver-opencode-data:/home/beaver/.local/share)
if [ -n "$project" ]; then
  args+=(-v "$(cd "$project" && pwd):/work")
fi
for key in ANTHROPIC_API_KEY OPENAI_API_KEY OPENROUTER_API_KEY GEMINI_API_KEY GOOGLE_GENERATIVE_AI_API_KEY; do
  if [ -n "${!key:-}" ]; then args+=(-e "$key"); fi
done
if [ "$host_auth" = 1 ]; then
  secrets="$(mktemp -d)"
  chmod 700 "$secrets"
  trap 'rm -rf "$secrets"' EXIT
  (umask 077 && opencode auth export > "$secrets/auth.json")
  args+=(-v "$secrets/auth.json:/run/code-beaver/host-auth.json:ro")
fi
if [ ${#command[@]} -eq 0 ]; then command=(opencode); fi
docker run "${args[@]}" "$IMAGE" "${command[@]}"
