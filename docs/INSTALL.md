# Installing BrickBreaker

BrickBreaker is one self-contained program, `brickbreaker`: a small Go web
server with the game (HTML, JavaScript, sounds, 3D assets) built into the
binary. It serves the game and a JSON API for settings and high scores, and
keeps the high scores in one file, `highscores.json`.

- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Building from source](#building-from-source)
- [Installing a release binary](#installing-a-release-binary)
- [Running as a systemd service](#running-as-a-systemd-service)
- [Docker](#docker)
- [TLS (HTTPS)](#tls-https)
- [Behind a reverse proxy](#behind-a-reverse-proxy)
- [Arcade launcher integration](#arcade-launcher-integration)
- [HTTP API](#http-api)
- [Upgrading](#upgrading)
- [Uninstalling](#uninstalling)

Configuration options are described in [CONFIGURATION.md](CONFIGURATION.md),
the security design in [SECURITY.md](SECURITY.md).

## Requirements

To **run** BrickBreaker:

- Linux (amd64 or arm64), macOS or Windows. The process hardening
  (Landlock, seccomp, no_new_privs) is Linux only; it uses whatever the
  kernel offers and skips the rest with a warning. Landlock needs Linux 5.13
  (TCP port rules 6.7), seccomp-bpf 3.17 with `SECCOMP_RET_KILL_PROCESS`
  from 4.14.
- Any current browser with WebGL for the 3D view.
- Nothing else: no runtime, no database.

To **build** it:

- Go 1.24 or newer
- Node.js 20 or newer with npm (front-end build with Vite)
- GNU make, git
- Optional: Docker (image), openssl (self-signed certificates), certbot or
  lego (Let's Encrypt), shellcheck (`make lint`)

## Quick start

```sh
git clone https://github.com/rom/BrickBreaker.git
cd BrickBreaker
make run                       # builds everything, serves http://127.0.0.1:8080/
make run PORT=9000             # another port
make run ADDR=0.0.0.0          # reachable from other devices on your network
```

Scores are written to `./data/highscores.json`.

## Building from source

```sh
make build                     # = make web + Go build → bin/brickbreaker
make test                      # Go tests (incl. hardening) + front-end tests
make lint                      # go vet, gofmt, shellcheck
make help                      # all targets
```

`make build` runs `npm ci && npm run build` in `web/` (output: `web/dist/`)
and then compiles the server with the front-end embedded:

```sh
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w -X main.version=$(git describe --tags --always)" \
  -o bin/brickbreaker ./cmd/brickbreaker
```

`CGO_ENABLED=0` matters: the hardening applies per-thread security settings
with `syscall.AllThreadsSyscall`, which Go only supports without cgo. A cgo
build runs, but logs that the hardening could not be applied. The Makefile
exports `CGO_ENABLED=0` for every target.

**How the front-end is embedded.** The Go package `web` (`web/embed.go`)
embeds `web/dist` with `//go:embed all:dist`. A committed
`web/dist/.gitkeep` makes sure that directory always exists, so `go build`,
`go vet` and `go test` work on a fresh checkout before the front-end was
built. A binary built that way starts normally, serves the API, and answers
`/` with a "front-end not built" page (HTTP 503). Vite empties `web/dist` on
every build; `make web` and `make web-placeholder` put `.gitkeep` back.
Everything else in `web/dist` is ignored by git.

During development you can skip embedding and serve the build from disk, or
use Vite's hot reload:

```sh
make dev                       # API on :8080 + Vite on http://localhost:5173 (proxies /api)
./bin/brickbreaker -static web/dist
```

Cross-compiled release binaries (Linux amd64/arm64, macOS amd64/arm64,
Windows amd64) with checksums:

```sh
make release VERSION=v1.0.0    # → dist/brickbreaker-v1.0.0-linux-amd64 ..., dist/SHA256SUMS
```

## Installing a release binary

```sh
sha256sum -c --ignore-missing SHA256SUMS
sudo install -m 0755 brickbreaker-v1.0.0-linux-amd64 /usr/local/bin/brickbreaker
brickbreaker -version
brickbreaker -addr 0.0.0.0 -port 8080 -data-dir ~/.local/share/brickbreaker
```

The server refuses to run as root (use `-allow-root` only if you must; all
capabilities are dropped anyway).

## Running as a systemd service

From a source checkout after `make build`:

```sh
sudo scripts/install.sh                      # port 8080 on 127.0.0.1
sudo scripts/install.sh -a 0.0.0.0 -p 8080   # reachable from the network
sudo scripts/install.sh -a :: -p 443         # public HTTPS port (configure TLS, see below)
```

`scripts/install.sh` is idempotent and keeps an existing configuration and
the scores. It

1. creates the system user and group `brickbreaker`;
2. installs `/usr/local/bin/brickbreaker`;
3. creates `/etc/brickbreaker/config.yaml` (from
   `configs/brickbreaker.example.yaml`, with `dataDir: /var/lib/brickbreaker`),
   `/etc/brickbreaker/tls/` and `/var/lib/brickbreaker/` (0700);
4. installs `deploy/systemd/brickbreaker.service` and the certificate
   reload units, sets `SocketBindAllow=` to the configured port(s) and, for
   ports below 1024, grants `CAP_NET_BIND_SERVICE`;
5. loads the SELinux module (`deploy/selinux/`) when SELinux is enabled and
   `selinux-policy-devel` is installed, otherwise the AppArmor profile
   (`deploy/apparmor/`) when AppArmor is enabled (`-M none` skips both);
6. checks the configuration as the service user, enables and starts the
   service.

Manual installation:

```sh
sudo useradd --system --user-group --home-dir /var/lib/brickbreaker --shell /usr/sbin/nologin brickbreaker
sudo install -m 0755 bin/brickbreaker /usr/local/bin/
sudo install -d -o root -g brickbreaker -m 0750 /etc/brickbreaker /etc/brickbreaker/tls
sudo install -o root -g brickbreaker -m 0640 configs/brickbreaker.example.yaml /etc/brickbreaker/config.yaml
sudoedit /etc/brickbreaker/config.yaml        # dataDir: /var/lib/brickbreaker, addr, port, ...
sudo install -m 0644 deploy/systemd/brickbreaker*.{service,path} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now brickbreaker
```

Day to day:

```sh
systemctl status brickbreaker
journalctl -u brickbreaker -f                 # logs (hardening report at start)
sudo systemctl reload brickbreaker            # re-read the TLS certificate (SIGHUP)
sudo systemctl restart brickbreaker           # after configuration changes
systemd-analyze security brickbreaker         # exposure score (1.1 "OK" with systemd 255)
```

If you change `port` or `tls.redirectHttpPort` later, also change
`SocketBindAllow=` in `/etc/systemd/system/brickbreaker.service` (or
re-run `scripts/install.sh`) — the unit forbids binding any other port.

### Ports below 1024

Do not run the server as root. Either

- keep it on 8080/8443 and put a reverse proxy or a firewall redirect in
  front, or
- grant only `CAP_NET_BIND_SERVICE`. In the systemd unit uncomment
  `CapabilityBoundingSet=CAP_NET_BIND_SERVICE`,
  `AmbientCapabilities=CAP_NET_BIND_SERVICE` and `SystemCallFilter=capset`,
  set `PrivateUsers=no`, and add the ports to `SocketBindAllow=`
  (`scripts/install.sh -p 443` does all of this). Outside systemd:
  `sudo setcap cap_net_bind_service=+ep /usr/local/bin/brickbreaker`.

The server drops the capability right after it has opened its listeners.

## Docker

```sh
docker build -t brickbreaker .                 # or: make docker-build
docker run -d --name brickbreaker -p 8080:8080 \
  --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:size=8m -v brickbreaker-data:/data brickbreaker
```

or with Compose (same hardening, health check, resource limits):

```sh
docker compose up -d --build
docker compose logs -f
```

The image is built in three stages (Node build of the front-end, static Go
build, `gcr.io/distroless/static-debian12:nonroot`). It contains only the
binary, runs as uid 65532, works with a read-only root file system, keeps
the scores in the `/data` volume and checks itself with
`brickbreaker -healthcheck`. Configure it with `BRICKBREAKER_*` environment
variables or mount a configuration file and pass `-config`:

```sh
docker run -d -p 8443:8443 -v brickbreaker-data:/data -v "$PWD/tls:/tls:ro" \
  -e BRICKBREAKER_PORT=8443 -e BRICKBREAKER_TLS_CERT=/tls/fullchain.pem \
  -e BRICKBREAKER_TLS_KEY=/tls/privkey.pem brickbreaker
docker kill -s HUP <container>                 # reload a renewed certificate
```

The private key must be readable by uid 65532 (e.g. `chmod 0644` on a copy
used only by the container, or `chgrp 65532` + `0640`).

Landlock and the seccomp allow list are applied inside the container too
(on top of Docker's default seccomp profile). Where a container runtime
blocks the needed system calls, the server logs a warning and continues.

## TLS (HTTPS)

The server terminates TLS itself (TLS 1.2+, HTTP/2, X25519/ML-KEM key
exchange). Configure the certificate chain and key:

```sh
brickbreaker -port 8443 -tls-cert /etc/brickbreaker/tls/fullchain.pem -tls-key /etc/brickbreaker/tls/privkey.pem
```

Optionally redirect plain HTTP: `-redirect-http-port 8080` (or 80). HTTPS
responses carry `Strict-Transport-Security` (`-hsts-max-age`, 0 = off).

Certificates are re-read on `SIGHUP` without dropping connections.
`deploy/systemd/brickbreaker-certs-reload.path` watches
`/etc/brickbreaker/tls/fullchain.pem` and `privkey.pem` and reloads
automatically:

```sh
sudo systemctl enable --now brickbreaker-certs-reload.path
```

### Self-signed (LAN, development)

```sh
make certs NAMES="game.lan 192.168.1.20"       # → tls/
sudo scripts/gen-selfsigned.sh -o /etc/brickbreaker/tls game.lan 192.168.1.20
```

`scripts/gen-selfsigned.sh` creates a local CA (`ca.pem`, reused on later
runs) and an ECDSA P-256 server certificate for `localhost`, `127.0.0.1`,
`::1` and the names/addresses you pass, replaces the files atomically
(key `0640`, group `brickbreaker` when it exists) and prints the flags to
use. Import `ca.pem` into the browsers or operating systems of your
players to avoid certificate warnings.

### Let's Encrypt

The machine must be reachable on port 80 under the domain name.

```sh
# certbot or lego standalone (port 80 must be free while it runs):
sudo scripts/letsencrypt.sh -d game.example.com -m admin@example.com

# webroot: BrickBreaker itself answers the challenges on its redirect port
# (tls.redirectHttpPort: 80, tls.acmeWebroot: /var/www/brickbreaker-acme):
sudo scripts/letsencrypt.sh -d game.example.com -m admin@example.com -w /var/www/brickbreaker-acme

# test against the staging environment first:
sudo scripts/letsencrypt.sh -d game.example.com -s
```

The script uses certbot (or lego with `-c lego`, or automatically when
certbot is missing), requests an ECDSA certificate, installs a deploy hook
(certbot) or a daily `brickbreaker-lego-renew.timer` (lego) and copies the
certificate atomically to `/etc/brickbreaker/tls/fullchain.pem` (0644) and
`privkey.pem` (0640, `root:brickbreaker`), then reloads the service. It is
safe to re-run; `-r` only reinstalls the hook. Then configure:

```yaml
port: 443
tls:
  cert: /etc/brickbreaker/tls/fullchain.pem
  key: /etc/brickbreaker/tls/privkey.pem
  redirectHttpPort: 80
  acmeWebroot: /var/www/brickbreaker-acme     # only with -w
```

and allow ports 80/443 as described in [Ports below 1024](#ports-below-1024).

## Behind a reverse proxy

[`deploy/nginx/brickbreaker.conf`](../deploy/nginx/brickbreaker.conf) is a
complete nginx example (HTTP→HTTPS, Let's Encrypt webroot, HTTP/2). Run
BrickBreaker on loopback and trust the proxy for the client address:

```sh
brickbreaker -addr 127.0.0.1 -port 8080 -trust-proxy -trusted-proxies 127.0.0.1/32,::1/128
```

Important for any proxy:

- pass the original `Host` including a non-default port (nginx:
  `proxy_set_header Host $http_host;`): score submissions are rejected
  when the browser's `Origin` does not match it;
- append the client address to `X-Forwarded-For`
  (`$proxy_add_x_forwarded_for`), otherwise all players share one rate
  limit;
- keep the server's security headers (do not add a second CSP);
- TLS and HSTS are the proxy's job then.

With Caddy:

```
game.example.com {
	reverse_proxy 127.0.0.1:8080
}
```

## Arcade launcher integration

BrickBreaker plugs into the Arcade launcher
like the other games: the launcher starts it on a loopback port, proxies it
under its own origin, reads its high scores for the hall of fame and maps
the cabinet's buttons to its keys.

1. Add the catalog entry
   [`deploy/arcadelauncher/brickbreaker.json`](../deploy/arcadelauncher/brickbreaker.json)
   to the `games` array of the launcher's `configs/arcade.json` (or of
   `/etc/arcade/config.json`), and put a 960×600 cover image
   `brickbreaker.jpg` into the launcher's `web/img/covers/`.
2. Build and install the game with the launcher's script, which clones the
   repository from the entry's `source` block, runs `make build` and
   installs `bin/brickbreaker`:

   ```sh
   scripts/build-games.sh brickbreaker
   ```

3. Restart the launcher.

What the entry relies on:

| Catalog field | Value | Server side |
|---------------|-------|-------------|
| `command`, `args` | `brickbreaker -addr {address} -port {port} -data-dir {data} -trust-proxy=true` | flags of this server; scores go to `{data}/highscores.json` |
| `healthPath` | `/api/health` | `200 {"status":"ok","version":"..."}` once listening |
| `highScores.paths` | `/api/highscores?variant=all&difficulty=all` | overall top 10 |
| `highScores.list` / `name` / `score` / `date` / `detail` | `entries` / `name` / `score` / `date` / `variant` | entry fields; `date` is RFC 3339 |
| `highScores.submitPath` | `/api/highscores` | the launcher's bridge watches this POST to detect "game over" |
| `nativeGamepad` | `true` | the game reads the Gamepad API itself |
| `keys` | arrows, `a`=Space (launch/fire), `b`=KeyV (2D/3D), start=Enter, select=Escape | game key bindings |

Notes:

- `-trust-proxy=true` with the default `trustedProxies`
  (`127.0.0.0/8,::1/128`) makes the rate limit use the player address that
  the launcher's gateway puts into `X-Forwarded-For`.
- The launcher keeps the public `Host` header, so the same-origin check of
  score submissions works unchanged. It removes `Cross-Origin-Opener-Policy`
  and `X-Frame-Options` and rewrites CSP `frame-ancestors` to its own
  origin; no BrickBreaker setting is needed for that. Run stand-alone in
  someone else's frame, set `-frame-ancestors`.
- The launcher sandboxes its games itself (Landlock, seccomp, rlimits) and
  leaves the Landlock and seccomp system calls available to them, so
  BrickBreaker's own, narrower hardening stacks on top of the launcher's.
- `launcherUrl` is ignored inside the launcher frame (the launcher handles
  "exit"); set it for a stand-alone installation linked from a portal.

## HTTP API

All responses are JSON (`Cache-Control: no-store`). Errors are
`{"error": "message"}` with a 4xx/5xx status.

| Request | Response |
|---------|----------|
| `GET /api/health` | `{"status":"ok","version":"v1.0.0"}` |
| `GET /api/config` | `{"defaultLanguage":"en","defaultDifficulty":"normal","defaultVariant":"arkanoid","defaultView":"2d","demoIdleSeconds":30,"launcherUrl":"","version":"v1.0.0","unlockAllLevels":false,"maxScores":10}` |
| `GET /api/highscores?variant=V&difficulty=D` | `{"entries":[{"name","score","level","variant","difficulty","hero","date","durationMs"}, ...]}` — best first. Both parameters are optional; `all` or missing means any. Both `all`: the overall table. |
| `POST /api/highscores` | body `{"name","score","level","variant","difficulty","hero","durationMs","bricks"}` (≤ 4 KiB, `Content-Type: application/json`) → `{"accepted":true,"rank":3,"entries":[...]}`; `rank` is the 1-based place in the table of that variant and difficulty (0 = not in the top N), `entries` is that table |

```sh
curl -s localhost:8080/api/highscores?variant=zen
curl -s -X POST localhost:8080/api/highscores -H 'Content-Type: application/json' \
  -d '{"name":"Åsa","score":12345,"level":4,"variant":"arkanoid","difficulty":"normal","hero":"pip","durationMs":240000,"bricks":180}'
```

POST status codes: `400` invalid or implausible submission, `403`
cross-site request, `413` body too large, `415` wrong content type, `429`
rate limited (`Retry-After` header). Validation details are in
[SECURITY.md](SECURITY.md#input-validation).

## Upgrading

From source:

```sh
git pull
make build
sudo scripts/install.sh            # replaces the binary atomically, keeps config and scores, restarts
```

Manually: `sudo install -m 0755 bin/brickbreaker /usr/local/bin/brickbreaker && sudo systemctl restart brickbreaker`.

Docker: `docker compose up -d --build` (the `brickbreaker-data` volume keeps
the scores).

The score file format is versioned (`"version": 1`) and is re-validated on
load; new versions read older files. Back it up with
`cp /var/lib/brickbreaker/highscores.json ~/highscores-$(date +%F).json`.
After an upgrade, compare your configuration with the new
`configs/brickbreaker.example.yaml` — unknown keys are reported at start,
so removed options cannot be overlooked.

## Uninstalling

```sh
sudo scripts/install.sh --uninstall           # keeps /etc/brickbreaker, /var/lib/brickbreaker and the user
sudo rm -r /etc/brickbreaker /var/lib/brickbreaker && sudo userdel brickbreaker   # everything
```
