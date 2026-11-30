#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

platform=$1
shift
for arch in "$@"; do
    printf 'Building %s/%s\n' "$platform" "$arch"
    case "$platform" in
        windows)
            mkdir -p "bin/windows-$arch"
            GOOS=windows GOARCH="$arch" CGO_ENABLED=0 "${GO:-go}" build -trimpath -o "bin/windows-$arch/portfolio.exe" ./cmd/portfolio
            ;;
        darwin)
            bundle="bin/macos-$arch/Portfolio.app/Contents"
            mkdir -p "$bundle/MacOS"
            GOOS=darwin GOARCH="$arch" CGO_ENABLED=0 "${GO:-go}" build -trimpath -o "$bundle/MacOS/portfolio-service" ./cmd/portfolio
            cp cmd/portfolio/macos/Info.plist "$bundle/Info.plist"
            cp cmd/portfolio/macos/launcher.sh "$bundle/MacOS/portfolio"
            chmod +x "$bundle/MacOS/portfolio"
            ;;
        *) printf 'Unsupported desktop platform: %s\n' "$platform" >&2; exit 2 ;;
    esac
done
