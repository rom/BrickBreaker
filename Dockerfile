# syntax=docker/dockerfile:1
#
# BrickBreaker: one static Go binary with the front-end embedded, running as
# an unprivileged user on a read-only root file system.
#
#   docker build -t brickbreaker .
#   docker run -d -p 8080:8080 --read-only --cap-drop ALL \
#     --security-opt no-new-privileges -v brickbreaker-data:/data brickbreaker
#
# or: docker compose up -d --build   (see docker-compose.yml, docs/INSTALL.md)

ARG NODE_IMAGE=node:22-alpine
ARG GO_IMAGE=golang:1.24-alpine

# --- 1. front-end --------------------------------------------------------------
FROM ${NODE_IMAGE} AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
COPY web/ ./
RUN npm run build

# --- 2. server (embeds web/dist) ---------------------------------------------
FROM ${GO_IMAGE} AS server
ARG VERSION=docker
WORKDIR /src
# CGO_ENABLED=0: a static binary, and required by the hardening code.
ENV CGO_ENABLED=0 GOFLAGS=-mod=readonly
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY web/embed.go web/
COPY --from=web /src/web/dist ./web/dist
RUN go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" -o /out/brickbreaker ./cmd/brickbreaker \
 && mkdir -p /out/data

# --- 3. runtime ----------------------------------------------------------------
# distroless/static: no shell, no package manager; runs as uid/gid 65532.
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=server /out/brickbreaker /usr/local/bin/brickbreaker
# /data must belong to the runtime user so that a fresh named volume
# inherits the ownership and scores can be written.
COPY --from=server --chown=65532:65532 /out/data /data
ENV BRICKBREAKER_ADDR=0.0.0.0 \
    BRICKBREAKER_PORT=8080 \
    BRICKBREAKER_DATA_DIR=/data
VOLUME /data
EXPOSE 8080
USER 65532:65532
# The image has no curl/wget: the binary probes its own /api/health.
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/brickbreaker", "-healthcheck"]
ENTRYPOINT ["/usr/local/bin/brickbreaker"]
