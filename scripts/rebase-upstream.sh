#!/usr/bin/env bash
set -euo pipefail

# Shilpi Maintenance & Upstream Patch-Series Check Routine (Phase 21)
# Usage:
#   bash scripts/rebase-upstream.sh --check
#   bash scripts/rebase-upstream.sh <target-branch-or-tag> [--dry-run]

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ "${1:-}" == "--check" ]]; then
  echo "=== Shilpi Upstream Maintenance Verification ==="
  git status --short
  echo "Current branch: $(git rev-parse --abbrev-ref HEAD)"
  echo "HEAD commit:    $(git rev-parse --short HEAD)"
  node frontend/desktop/scripts/generate-inventories.mjs --verify
  echo "Maintenance check OK."
  exit 0
fi

TARGET_REF="${1:-}"
if [[ -z "$TARGET_REF" ]]; then
  echo "Usage: $0 <upstream-tag-or-branch> [--dry-run] | --check" >&2
  exit 1
fi

DRY_RUN="${2:-}"
if ! git rev-parse --verify "$TARGET_REF" >/dev/null 2>&1; then
  echo "ERROR: Target git ref '$TARGET_REF' not found locally. Fetch first with: git fetch --tags" >&2
  exit 1
fi

CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
BASE_MERGE="$(git merge-base HEAD "$TARGET_REF")"
echo "Branch: $CURRENT_BRANCH | Target: $TARGET_REF | Merge-base: $BASE_MERGE"

if [[ "$DRY_RUN" == "--dry-run" ]]; then
  git merge-tree "$BASE_MERGE" HEAD "$TARGET_REF" >/dev/null && echo "Dry-run merge-tree completed cleanly."
  exit 0
fi

if [[ -n "$(git status --porcelain)" ]]; then
  echo "ERROR: Working tree must be clean before rebasing." >&2
  exit 1
fi

git rebase "$TARGET_REF"
node frontend/desktop/scripts/generate-inventories.mjs --verify
npm --prefix frontend/desktop run typecheck
npm --prefix frontend/desktop test
echo "Rebase onto $TARGET_REF completed and verified."
