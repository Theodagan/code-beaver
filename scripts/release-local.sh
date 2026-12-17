#!/usr/bin/env bash
# Trigger the manual GitHub Actions release workflow from your local machine.
# Requires: gh (authenticated) and push access to the repo.
set -euo pipefail

VERSION="${VERSION:-0.1.0}"
PUBLISH_PACKAGES="${PUBLISH_PACKAGES:-true}"
CREATE_GITHUB_RELEASE="${CREATE_GITHUB_RELEASE:-true}"
DRY_RUN="${DRY_RUN:-false}"
REF="${REF:-$(git rev-parse --abbrev-ref HEAD)}"

usage() {
  cat <<USAGE
Usage: scripts/release-local.sh [--version X.Y.Z] [--dry-run] [--no-publish] [--no-github-release] [--ref <git-ref>]

Triggers .github/workflows/release.yml via GitHub Actions (workflow_dispatch, GitHub Packages publish).
Environment overrides: VERSION, PUBLISH_PACKAGES, CREATE_GITHUB_RELEASE, DRY_RUN, REF.

Examples:
  scripts/release-local.sh --version 0.1.0
  scripts/release-local.sh --version 0.1.0 --dry-run
  DRY_RUN=true scripts/release-local.sh
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    --no-publish) PUBLISH_PACKAGES=false; shift ;;
    --no-github-release) CREATE_GITHUB_RELEASE=false; shift ;;
    --ref) REF="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown arg: $1" >&2; usage; exit 2 ;;
  esac
done

if ! command -v gh >/dev/null 2>&1; then
  echo "gh CLI is required (https://cli.github.com/)" >&2
  exit 1
fi

gh auth status >/dev/null

REPO="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
echo "Repo:    $REPO"
echo "Ref:     $REF"
echo "Version: $VERSION"
echo "Publish GitHub Packages: $PUBLISH_PACKAGES"
echo "Create GitHub release: $CREATE_GITHUB_RELEASE"
echo "Dry run:              $DRY_RUN"

gh workflow run release.yml \
  --ref "$REF" \
  -f version="$VERSION" \
  -f publish_packages="$PUBLISH_PACKAGES" \
  -f create_github_release="$CREATE_GITHUB_RELEASE" \
  -f dry_run="$DRY_RUN"

echo "Workflow dispatched. Recent runs:"
sleep 2
gh run list --workflow release.yml --limit 1
