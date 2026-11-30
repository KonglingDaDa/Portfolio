#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

if [[ ! -x ./bin/portfolio ]]; then
    make build
fi

CHROME_BIN="${CHROMIUM_EXECUTABLE:-}"
if [[ -z "$CHROME_BIN" ]]; then
    for candidate in /home/desk/.cache/ms-playwright/*/chrome-linux*/chrome; do
        if [[ -x "$candidate" ]]; then
            CHROME_BIN="$candidate"
            break
        fi
    done
fi
if [[ -z "$CHROME_BIN" ]]; then
    CHROME_BIN="$(command -v chromium || command -v google-chrome || true)"
fi

PW_MOD="${PLAYWRIGHT_MODULE:-}"
if [[ -z "$PW_MOD" ]]; then
    for candidate in ./frontend/node_modules/playwright-core /tmp/p4tools/node_modules/playwright-core /tmp/pwshot/node_modules/playwright-core; do
        if [[ -d "$candidate" ]]; then
            PW_MOD="$candidate"
            break
        fi
    done
fi

if [[ -z "$CHROME_BIN" || -z "$PW_MOD" ]]; then
    echo "Environment missing Chromium ($CHROME_BIN) or playwright-core ($PW_MOD)" >&2
    exit 2
fi

CHROMIUM_EXECUTABLE="$CHROME_BIN" PLAYWRIGHT_MODULE="$PW_MOD" \
    node frontend/src/features/regression/hardreview-r1.mjs
