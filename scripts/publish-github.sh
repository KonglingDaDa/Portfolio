#!/usr/bin/env bash
# Bridges the local SHA-1 workspace repository to the SHA-256 GitHub repository
# (https://github.com/KonglingDaDa/Portfolio) and optionally tags & triggers a signed release.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_URL="${PORTFOLIO_GITHUB_URL:-https://github.com/KonglingDaDa/Portfolio.git}"
TAG="${1:-}"

if [[ -n "$TAG" && ! "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]]; then
    printf 'Invalid release tag %q (expected vMAJOR.MINOR.PATCH)\n' "$TAG" >&2
    exit 2
fi

if [[ -n "$(git -C "$ROOT" status --porcelain)" ]]; then
    printf 'Working tree in %s is not clean; commit changes before publishing.\n' "$ROOT" >&2
    exit 1
fi

BRIDGE="$(mktemp -d "${TMPDIR:-/tmp}/portfolio-gh-sha256-XXXXXX")"
trap 'rm -rf "$BRIDGE"' EXIT

git init --object-format=sha256 --initial-branch=main "$BRIDGE" >/dev/null
git -C "$BRIDGE" config user.name "$(git -C "$ROOT" config user.name || echo KonglingDaDa)"
git -C "$BRIDGE" config user.email "$(git -C "$ROOT" config user.email || echo noreply@github.com)"
git -C "$BRIDGE" remote add origin "$REPO_URL"

# Export full local master history into the SHA-256 repository without mutating binary blob streams.
git -C "$ROOT" fast-export master | git -C "$BRIDGE" fast-import --quiet
git -C "$BRIDGE" branch -f main refs/heads/master
git -C "$BRIDGE" checkout -f main >/dev/null
git -C "$BRIDGE" branch -D master >/dev/null

# Preserve linear lineage on top of remote main if remote already exists.
if git -C "$BRIDGE" fetch --quiet origin main 2>/dev/null; then
    LOCAL_HEAD="$(git -C "$BRIDGE" rev-parse HEAD)"
    LOCAL_TREE="$(git -C "$BRIDGE" rev-parse 'HEAD^{tree}')"
    # Record origin/main as second parent while keeping exact verified local tree.
    MERGED="$(git -C "$BRIDGE" commit-tree "$LOCAL_TREE" -p "$LOCAL_HEAD" -p origin/main -m "chore(release): sync workspace master to GitHub main")"
    git -C "$BRIDGE" reset --soft "$MERGED"
    git -C "$BRIDGE" reset --quiet
fi

git -C "$BRIDGE" push origin main:main

if [[ -n "$TAG" ]]; then
    git -C "$BRIDGE" tag -f -a "$TAG" -m "Portfolio $TAG"
    git -C "$BRIDGE" push origin "refs/tags/$TAG:refs/tags/$TAG"
fi
