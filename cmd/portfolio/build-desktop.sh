#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

platform=$1
shift
version=${VERSION:-v0.1.3}
if [[ ! "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]]; then
    printf 'Invalid VERSION\n' >&2
    exit 2
fi
ldflags="-X portfolio/internal/buildinfo.Version=$version"
for arch in "$@"; do
    printf 'Building %s/%s\n' "$platform" "$arch"
    case "$platform" in
        linux)
            mkdir -p "bin/linux-$arch"
            GOOS=linux GOARCH="$arch" CGO_ENABLED=0 "${GO:-go}" build -trimpath -ldflags "$ldflags" -o "bin/linux-$arch/portfolio" ./cmd/portfolio
            ;;
        windows)
            mkdir -p "bin/windows-$arch"
            GOOS=windows GOARCH="$arch" CGO_ENABLED=0 "${GO:-go}" build -trimpath -ldflags "$ldflags" -o "bin/windows-$arch/portfolio.exe" ./cmd/portfolio
            ;;
        darwin)
            bundle="bin/macos-$arch/Portfolio.app/Contents"
            mkdir -p "$bundle/MacOS"
            GOOS=darwin GOARCH="$arch" CGO_ENABLED=0 "${GO:-go}" build -trimpath -ldflags "$ldflags" -o "$bundle/MacOS/portfolio-service" ./cmd/portfolio
            cp cmd/portfolio/macos/Info.plist "$bundle/Info.plist"
            cp cmd/portfolio/macos/launcher.sh "$bundle/MacOS/portfolio"
            chmod +x "$bundle/MacOS/portfolio"
            ;;
        *) printf 'Unsupported desktop platform: %s\n' "$platform" >&2; exit 2 ;;
    esac
done
