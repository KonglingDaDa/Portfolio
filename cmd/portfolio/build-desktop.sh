#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."

platform=$1
shift || true
version=${VERSION:-v0.1.4}
if [[ ! "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]]; then
    printf 'Invalid VERSION\n' >&2
    exit 2
fi
obfuscate=${OBFUSCATE:-0}
go_bin=${GO:-go}
garble_bin=${GARBLE:-$(command -v garble 2>/dev/null || printf '%s/bin/garble' "$("$go_bin" env GOPATH)")}
if [[ "$obfuscate" == "1" && ! -x "$garble_bin" ]]; then
    printf 'OBFUSCATE=1 requires executable garble at %s\n' "$garble_bin" >&2
    exit 1
fi
ldflags="-s -w -X portfolio/internal/buildinfo.Version=$version"

compile_target() {
    local goos=$1 goarch=$2 out=$3
    if [[ "$obfuscate" == "1" ]]; then
        GOOS="$goos" GOARCH="$goarch" CGO_ENABLED=0 GOGARBLE='portfolio/*' \
            "$garble_bin" -literals -seed=random build -trimpath -ldflags "$ldflags" -o "$out" ./cmd/portfolio
    else
        GOOS="$goos" GOARCH="$goarch" CGO_ENABLED=0 \
            "$go_bin" build -trimpath -ldflags "$ldflags" -o "$out" ./cmd/portfolio
    fi
}

if [[ "$platform" == "native" ]]; then
    mkdir -p bin
    host_os=$("$go_bin" env GOOS)
    host_arch=$("$go_bin" env GOARCH)
    out="bin/portfolio"
    if [[ "$host_os" == "windows" ]]; then
        out="bin/portfolio.exe"
    fi
    printf 'Building native %s/%s (obfuscate=%s)\n' "$host_os" "$host_arch" "$obfuscate"
    compile_target "$host_os" "$host_arch" "$out"
    exit 0
fi

for arch in "$@"; do
    printf 'Building %s/%s (obfuscate=%s)\n' "$platform" "$arch" "$obfuscate"
    case "$platform" in
        linux)
            mkdir -p "bin/linux-$arch"
            compile_target linux "$arch" "bin/linux-$arch/portfolio"
            ;;
        windows)
            mkdir -p "bin/windows-$arch"
            compile_target windows "$arch" "bin/windows-$arch/portfolio.exe"
            ;;
        darwin)
            bundle="bin/macos-$arch/Portfolio.app/Contents"
            mkdir -p "$bundle/MacOS"
            compile_target darwin "$arch" "$bundle/MacOS/portfolio-service"
            cp cmd/portfolio/macos/Info.plist "$bundle/Info.plist"
            cp cmd/portfolio/macos/launcher.sh "$bundle/MacOS/portfolio"
            chmod +x "$bundle/MacOS/portfolio"
            ;;
        *) printf 'Unsupported desktop platform: %s\n' "$platform" >&2; exit 2 ;;
    esac
done
