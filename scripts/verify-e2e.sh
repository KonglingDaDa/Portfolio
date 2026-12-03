#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

printf '\n== Build fresh embedded binary ==\n'
make build

printf '\n== Run modular Playwright full-stack E2E suite ==\n'
npm --prefix frontend run test:e2e
