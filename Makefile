SHELL := /bin/bash
GO ?= go
APP := ./cmd/portfolio
GO_BUILD := $(GO) build -trimpath
MAC_ARCHES := arm64 amd64
WINDOWS_ARCHES := amd64 arm64
ADDR ?= 127.0.0.1:8791
WEB_PORT ?= 5174

.PHONY: dev test test-e2e verify build build-native build-web build-windows build-macos windows-binaries macos-bundles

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

test-e2e:
	./scripts/verify-e2e.sh

verify:
	./scripts/verify.sh

build-web:
	./frontend/scripts/build.sh

build: build-web
	$(MAKE) build-native

build-native:
	mkdir -p bin
	CGO_ENABLED=0 $(GO_BUILD) -o bin/portfolio $(APP)

build-windows: build-web
	$(MAKE) windows-binaries

windows-binaries:
	GO="$(GO)" ./cmd/portfolio/build-desktop.sh windows $(WINDOWS_ARCHES)

build-macos: build-web
	$(MAKE) macos-bundles

macos-bundles:
	GO="$(GO)" ./cmd/portfolio/build-desktop.sh darwin $(MAC_ARCHES)
