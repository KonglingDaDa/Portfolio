#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

if [[ -L frontend/node_modules ]]; then
    # Paseo may link a shared dependency cache. Do not run npm ci through it.
    # Compare npm's installed resolution with this checkout's lockfile first.
    node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
const expected = JSON.parse(readFileSync('frontend/package-lock.json', 'utf8')).packages;
const actual = JSON.parse(readFileSync('frontend/node_modules/.package-lock.json', 'utf8')).packages;
for (const [name, pkg] of Object.entries(expected)) {
  if (!name || pkg.optional && !actual[name]) continue;
  if (pkg.version !== actual[name]?.version || pkg.integrity !== actual[name]?.integrity) {
    throw new Error('Shared frontend dependency differs from lockfile: ' + name + '. Relink or install an isolated node_modules.');
  }
}
JS
else
    # npm ci ensures a local, unlinked install matches the checkout.
    (cd frontend && npm ci --prefer-offline --no-audit --no-fund)
fi
if [[ "${1:-}" == --deps-only ]]; then
    exit 0
fi
(cd frontend && npm run typecheck && npm run build)

# Replace generated files only; preserve the tracked .keep.
find internal/webdist/app -mindepth 1 -maxdepth 1 ! -name '.keep' -exec rm -rf -- {} +
cp -R frontend/dist/. internal/webdist/app/
