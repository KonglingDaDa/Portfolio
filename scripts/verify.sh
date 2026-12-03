#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."

printf '\n== Go formatting and DTO parity ==\n'
unformatted=$(gofmt -l cmd internal)
if [[ -n "$unformatted" ]]; then
    printf 'Run gofmt on:\n%s\n' "$unformatted" >&2
    exit 1
fi
(cd internal/contracts && go run ./cmd/gen-types -check -out ../../frontend/src/contracts/types.ts)

printf '\n== Frontend typecheck, unit tests (Vitest), and bundle ==\n'
./frontend/scripts/build.sh
npm --prefix frontend run test

printf '\n== Go vet and tests ==\n'
go vet ./...
go test ./...

printf '\n== Embedded native and cross-platform builds ==\n'
make build-native linux-binaries windows-binaries macos-bundles
python3 ./scripts/smoke-native.py ./bin/portfolio

printf '\n== Git whitespace ==\n'
git diff --check
git diff --cached --check
printf '\nAll verification checks passed.\n'
