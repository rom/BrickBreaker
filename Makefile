# BrickBreaker – build & run helpers.
#
#   make              build the front-end and the server binary (bin/brickbreaker)
#   make run          build and start the server (ADDR / PORT / CONFIG / DATA configurable)
#   make dev          API server + Vite hot-reload dev server
#   make test         Go tests + front-end tests
#   make release      cross-compiled binaries in dist/ (VERSION=v1.2.3)
#   make help         list all targets
#
# Examples:
#   make run PORT=9000
#   make run ADDR=0.0.0.0 PORT=8080              # reachable from your LAN
#   make run CONFIG=configs/brickbreaker.example.yaml
#
# The Go package web/ embeds web/dist. A committed web/dist/.gitkeep keeps
# `go build`/`go vet`/`go test` working before the front-end is built (the
# binary then serves a "front-end not built" page); `make web-placeholder`
# restores it if Vite's emptyOutDir removed it.

ADDR    ?= 127.0.0.1
PORT    ?= 8080
DATA    ?= data
CONFIG  ?=
BIN     ?= bin/brickbreaker
IMAGE   ?= brickbreaker
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
CERTS   ?= tls

WEB_DIR := web
WEB_SRC := $(shell find $(WEB_DIR)/src $(WEB_DIR)/public -type f 2>/dev/null) \
           $(wildcard $(WEB_DIR)/index.html $(WEB_DIR)/package.json $(WEB_DIR)/vite.config.ts $(WEB_DIR)/tsconfig.json)
GO_SRC  := $(shell find cmd internal web -name '*.go' -not -path '*/node_modules/*' 2>/dev/null) go.mod go.sum

GO       ?= go
GOFLAGS_BUILD := -trimpath
LDFLAGS  := -s -w -X main.version=$(VERSION)
# Static binaries without cgo: required by the hardening (AllThreadsSyscall).
export CGO_ENABLED = 0

RUN_ARGS := -addr $(ADDR) -port $(PORT) -data-dir $(DATA) $(if $(CONFIG),-config $(CONFIG))

.DEFAULT_GOAL := build
.PHONY: all build web web-placeholder deps go run dev test test-go test-web typecheck lint fmt \
        release docker-build docker-run certs clean distclean help

all: build

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

deps: $(WEB_DIR)/node_modules/.package-lock.json ## Install front-end dependencies (npm ci)

$(WEB_DIR)/node_modules/.package-lock.json: $(WEB_DIR)/package.json $(wildcard $(WEB_DIR)/package-lock.json)
	cd $(WEB_DIR) && if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
	@touch $@

web: $(WEB_DIR)/dist/index.html ## Build the front-end into web/dist

$(WEB_DIR)/dist/index.html: $(WEB_DIR)/node_modules/.package-lock.json $(WEB_SRC)
	cd $(WEB_DIR) && npm run build
	@touch $(WEB_DIR)/dist/.gitkeep

web-placeholder: ## Make sure web/dist exists so the Go code compiles without a front-end build
	@mkdir -p $(WEB_DIR)/dist && touch $(WEB_DIR)/dist/.gitkeep

build: $(BIN) ## Build the front-end and the server binary (bin/brickbreaker)

$(BIN): $(WEB_DIR)/dist/index.html $(GO_SRC)
	@mkdir -p $(dir $(BIN))
	$(GO) build $(GOFLAGS_BUILD) -ldflags "$(LDFLAGS)" -o $(BIN) ./cmd/brickbreaker

go: web-placeholder ## Build only the Go binary (embeds whatever is in web/dist)
	@mkdir -p $(dir $(BIN))
	$(GO) build $(GOFLAGS_BUILD) -ldflags "$(LDFLAGS)" -o $(BIN) ./cmd/brickbreaker

run: build ## Build and run the server (ADDR, PORT, DATA, CONFIG)
	./$(BIN) $(RUN_ARGS)

dev: deps web-placeholder ## API server on 127.0.0.1:8080 + Vite dev server with hot reload
	@echo "Game with hot reload: http://localhost:5173  (API proxied to 127.0.0.1:8080)"
	@trap 'kill 0' INT TERM EXIT; \
	  $(GO) run ./cmd/brickbreaker -addr 127.0.0.1 -port 8080 -data-dir $(DATA) -harden=false -log-level debug & \
	  cd $(WEB_DIR) && npx vite --host $(ADDR)

test: test-go test-web ## Run all tests (Go + front-end)

test-go: web-placeholder ## go vet + Go unit tests (including the hardening tests)
	$(GO) vet ./...
	$(GO) test ./...

test-web: deps ## Front-end tests (vitest, headless)
	cd $(WEB_DIR) && npx vitest run

typecheck: deps ## TypeScript type check
	cd $(WEB_DIR) && npm run typecheck

lint: web-placeholder ## go vet, gofmt check and shellcheck (if installed)
	$(GO) vet ./...
	@out=$$(gofmt -l cmd internal web/*.go); if [ -n "$$out" ]; then echo "gofmt needed:"; echo "$$out"; exit 1; fi
	@if command -v shellcheck >/dev/null; then \
	  shellcheck scripts/*.sh deploy/selinux/build.sh && echo "shellcheck OK"; \
	else echo "shellcheck not installed, skipped"; fi

fmt: ## Format the Go code
	gofmt -w cmd internal web/*.go

release: web ## Cross-compile release binaries into dist/ (VERSION=v1.2.3)
	@rm -rf dist && mkdir -p dist
	@set -e; for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64; do \
	  os=$${target%/*}; arch=$${target#*/}; ext=; [ $$os = windows ] && ext=.exe; \
	  out=dist/brickbreaker-$(VERSION)-$$os-$$arch$$ext; \
	  echo "  $$out"; \
	  GOOS=$$os GOARCH=$$arch $(GO) build $(GOFLAGS_BUILD) -ldflags "$(LDFLAGS)" -o $$out ./cmd/brickbreaker; \
	done
	@cd dist && (sha256sum * 2>/dev/null || shasum -a 256 *) > SHA256SUMS && echo "  dist/SHA256SUMS"

docker-build: ## Build the Docker image (IMAGE, VERSION)
	docker build --build-arg VERSION=$(VERSION) -t $(IMAGE):$(VERSION) -t $(IMAGE):latest .

docker-run: docker-build ## Run the image hardened on PORT, scores in the brickbreaker-data volume
	docker run --rm -it -p $(PORT):8080 --read-only --cap-drop ALL --security-opt no-new-privileges \
	  --tmpfs /tmp:size=8m -v brickbreaker-data:/data --name brickbreaker $(IMAGE):latest

certs: ## Create a local CA + self-signed certificate in tls/ (NAMES="game.lan 192.168.1.20")
	scripts/gen-selfsigned.sh -o $(CERTS) $(NAMES)

clean: ## Remove build output (bin/, dist/, web/dist except .gitkeep)
	rm -rf bin dist
	@if [ -d $(WEB_DIR)/dist ]; then find $(WEB_DIR)/dist -mindepth 1 -maxdepth 1 ! -name .gitkeep -exec rm -rf {} +; fi

distclean: clean ## Also remove web/node_modules
	rm -rf $(WEB_DIR)/node_modules
