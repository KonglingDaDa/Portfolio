SHELL := /bin/bash
GO ?= go
APP := ./cmd/portfolio
VERSION ?= v0.1.4
OBFUSCATE ?= 0
GO_BUILD := $(GO) build -trimpath -ldflags "-s -w -X portfolio/internal/buildinfo.Version=$(VERSION)"
LINUX_ARCHES := amd64 arm64
MAC_ARCHES := arm64 amd64
WINDOWS_ARCHES := amd64 arm64
ADDR ?= 127.0.0.1:8791
WEB_PORT ?= 5174

.PHONY: dev test test-race test-web test-e2e verify build build-native build-web build-linux build-windows build-macos linux-binaries windows-binaries macos-bundles release-package publish-release

dev:
	./frontend/scripts/build.sh --deps-only
	mkdir -p bin
	CGO_ENABLED=0 $(GO_BUILD) -o bin/portfolio-dev $(APP)
	@set -e; \
	bin/portfolio-dev --addr "$(ADDR)" & api=$$!; \
	trap 'kill "$$api" 2>/dev/null || true; wait "$$api" 2>/dev/null || true' EXIT; \
	cd frontend && PORTFOLIO_API_TARGET="http://$(ADDR)" npm run dev -- --host 127.0.0.1 --port "$(WEB_PORT)"

test:
	$(GO) test ./...

test-race:
	$(GO) test -race ./...

test-web:
	./frontend/scripts/build.sh --deps-only
	npm --prefix frontend run test

test-e2e:
	./scripts/verify-e2e.sh

verify:
	./scripts/verify.sh

build-web:
	./frontend/scripts/build.sh

build: build-web
	$(MAKE) build-native

build-native:
	GO="$(GO)" VERSION="$(VERSION)" OBFUSCATE="$(OBFUSCATE)" ./cmd/portfolio/build-desktop.sh native

build-linux: build-web
	$(MAKE) linux-binaries

linux-binaries:
	GO="$(GO)" VERSION="$(VERSION)" OBFUSCATE="$(OBFUSCATE)" ./cmd/portfolio/build-desktop.sh linux $(LINUX_ARCHES)

build-windows: build-web
	$(MAKE) windows-binaries

windows-binaries:
	GO="$(GO)" VERSION="$(VERSION)" OBFUSCATE="$(OBFUSCATE)" ./cmd/portfolio/build-desktop.sh windows $(WINDOWS_ARCHES)

build-macos: build-web
	$(MAKE) macos-bundles

macos-bundles:
	GO="$(GO)" VERSION="$(VERSION)" OBFUSCATE="$(OBFUSCATE)" ./cmd/portfolio/build-desktop.sh darwin $(MAC_ARCHES)

release-package:
	$(GO) run ./cmd/portfolio-release package --version "$(VERSION)"

publish-release:
	./scripts/publish-github.sh "$(VERSION)"
