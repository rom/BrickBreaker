# Configuration

Every BrickBreaker server option can be set in three ways:

| Source | Example | Notes |
|--------|---------|-------|
| configuration file | `port: 9000` | YAML or JSON, given with `-config FILE` or `BRICKBREAKER_CONFIG` |
| environment variable | `BRICKBREAKER_PORT=9000` | `BRICKBREAKER_` + flag name in upper case, `-` becomes `_` |
| command-line flag | `-port 9000` or `-port=9000` | `--port` works too |

## Precedence

Later sources override earlier ones, option by option:

```
built-in defaults  <  configuration file  <  environment variables  <  command-line flags
```

So a packaged configuration file can be adjusted for one run with a flag,
and a container can override a mounted file with an environment variable:

```sh
# file says port: 8080, the environment says 9000, the flag wins: 9100
BRICKBREAKER_PORT=9000 brickbreaker -config /etc/brickbreaker/config.yaml -port 9100
```

Empty environment variables are ignored (they do not reset an option).

To see the result of all sources, print the effective configuration:

```sh
brickbreaker -config /etc/brickbreaker/config.yaml -print-config
```

## Changing the network port

```sh
brickbreaker -port 9000                     # flag
BRICKBREAKER_PORT=9000 brickbreaker         # environment
echo 'port: 9000' > my.yaml && brickbreaker -config my.yaml
```

The server listens on `127.0.0.1` (this machine only) by default. To be
reachable from other devices use `-addr 0.0.0.0` (IPv4) or `-addr ::` (IPv4
and IPv6). Ports below 1024 need `CAP_NET_BIND_SERVICE`; see
[INSTALL.md](INSTALL.md#ports-below-1024). With systemd, also adapt
`SocketBindAllow=` in the unit (scripts/install.sh does this for you).

## Actions

These flags select what the program does; they are not part of the
configuration file.

| Flag | Description |
|------|-------------|
| `-config FILE` | read this YAML or JSON configuration file (also `BRICKBREAKER_CONFIG`) |
| `-print-config` | print the effective configuration as YAML and exit |
| `-write-config FILE` | write the effective configuration as YAML to FILE (mode 0640; refuses to overwrite) and exit |
| `-check-config` | validate the configuration, load the TLS key pair, then exit (0 = OK); used by `ExecStartPre` |
| `-healthcheck` | GET `/api/health` of the server described by the other options (loopback for wildcard addresses, HTTPS without certificate verification when TLS is configured) and exit 0 (healthy) or 1. Used by the Docker `HEALTHCHECK` |
| `-version` | print the version and exit |
| `-help` | list all flags with their environment variables and keys |

## All options

Defaults are shown in the configuration file syntax. `(empty)` means an
empty string. Lists are comma separated in flags and environment variables
and YAML lists (or a comma separated string) in the file.

### Network and files

| Flag | Environment variable | Key | Default | Description |
|------|----------------------|-----|---------|-------------|
| `-addr` | `BRICKBREAKER_ADDR` | `addr` | `127.0.0.1` | Interface address to listen on: `127.0.0.1`, `0.0.0.0`, `::`, a specific address or a host name. Empty = all interfaces. |
| `-port` | `BRICKBREAKER_PORT` | `port` | `8080` | TCP port of the game; HTTPS when TLS is configured. `0` picks a free port (logged at start). |
| `-data-dir` (alias `-data`) | `BRICKBREAKER_DATA_DIR` | `dataDir` | `data` | Directory for `highscores.json`. Created with mode 0700 if missing. Empty = scores are kept in memory only. |
| `-static` | `BRICKBREAKER_STATIC` | `static` | (empty) | Serve the front-end from this directory (e.g. `web/dist`) instead of the build embedded in the binary. Must exist. |

### TLS

| Flag | Environment variable | Key | Default | Description |
|------|----------------------|-----|---------|-------------|
| `-tls-cert` | `BRICKBREAKER_TLS_CERT` | `tls.cert` | (empty) | PEM certificate chain (leaf first). Together with `-tls-key` it enables HTTPS (TLS 1.2+, HTTP/2). Re-read on `SIGHUP`. |
| `-tls-key` | `BRICKBREAKER_TLS_KEY` | `tls.key` | (empty) | PEM private key (ECDSA or RSA). Re-read on `SIGHUP`. |
| `-redirect-http-port` (alias `-tls-redirect-port`) | `BRICKBREAKER_REDIRECT_HTTP_PORT` | `tls.redirectHttpPort` | `0` | With TLS: also listen for plain HTTP on this port and answer every request with `308` to `https://host:port/...`. `0` = off. |
| `-hsts-max-age` | `BRICKBREAKER_HSTS_MAX_AGE` | `tls.hstsMaxAge` | `31536000` | `Strict-Transport-Security: max-age=N` on HTTPS responses. `0` = no HSTS header. |
| `-acme-webroot` | `BRICKBREAKER_ACME_WEBROOT` | `tls.acmeWebroot` | (empty) | Serve ACME http-01 challenges (`/.well-known/acme-challenge/TOKEN`) from `DIR/.well-known/acme-challenge/` on the redirect listener, for `certbot --webroot` / `lego --http.webroot` renewals without downtime. Needs `tls.redirectHttpPort`. |

### Reverse proxy

| Flag | Environment variable | Key | Default | Description |
|------|----------------------|-----|---------|-------------|
| `-trust-proxy` | `BRICKBREAKER_TRUST_PROXY` | `proxy.trust` | `false` | Take the client address (used to rate limit score submissions) from `X-Forwarded-For` / `X-Real-IP`, but only for requests whose TCP peer is in `trustedProxies`. The chain is read from the right; the first address that is not a trusted proxy is the client. |
| `-trusted-proxies` | `BRICKBREAKER_TRUSTED_PROXIES` | `proxy.trustedProxies` | `127.0.0.0/8,::1/128` | CIDR prefixes or single addresses of trusted proxies. The default fits a proxy on the same host and the arcade launcher. |

### HTTP

| Flag | Environment variable | Key | Default | Description |
|------|----------------------|-----|---------|-------------|
| `-frame-ancestors` | `BRICKBREAKER_FRAME_ANCESTORS` | `http.frameAncestors` | `'self'` | CSP `frame-ancestors` sources: `'self'`, `'none'`, origins like `https://arcade.example.com`, `*.example.com`. Quote the keywords (`"'self'"` in YAML). `X-Frame-Options` is sent only for exactly `'self'` (SAMEORIGIN) or `'none'` (DENY). |
| `-compress` | `BRICKBREAKER_COMPRESS` | `http.compress` | `true` | gzip compressible static files (HTML, JS, CSS, JSON, SVG, glTF JSON, WASM, TTF/OTF, ICO) for clients that accept it. A precompressed `NAME.gz` next to `NAME` is preferred. |

### Game client defaults

Served by `GET /api/config`. Players can change these in the game.

| Flag | Environment variable | Key | Default | Description |
|------|----------------------|-----|---------|-------------|
| `-default-language` | `BRICKBREAKER_DEFAULT_LANGUAGE` | `game.defaultLanguage` | `en` | `en` or `sv`, for browsers that prefer neither. |
| `-default-difficulty` | `BRICKBREAKER_DEFAULT_DIFFICULTY` | `game.defaultDifficulty` | `normal` | `superEasy`, `easy`, `normal`, `hard`, `superHard` or `insane`. |
| `-default-variant` | `BRICKBREAKER_DEFAULT_VARIANT` | `game.defaultVariant` | `arkanoid` | `arkanoid`, `classic`, `progressive`, `cavity`, `double`, `timeAttack`, `zen` or `survival`. |
| `-default-view` | `BRICKBREAKER_DEFAULT_VIEW` | `game.defaultView` | `2d` | `2d` or `3d`. |
| `-demo-idle-seconds` | `BRICKBREAKER_DEMO_IDLE_SECONDS` | `game.demoIdleSeconds` | `30` | Seconds without input on the title screen before the attract-mode demo starts, 0–3600. `0` = never. |
| `-start-level-unlock` (alias `-unlock-all-levels`) | `BRICKBREAKER_START_LEVEL_UNLOCK` | `game.unlockAllLevels` | `false` | Let players start at any level, not only levels they have reached. |
| `-launcher-url` (alias `-base-url`) | `BRICKBREAKER_LAUNCHER_URL` | `game.launcherUrl` | (empty) | Where "Quit" leads when the game is not inside the arcade launcher frame: an absolute `http(s)://` URL or a path starting with `/`. |

### High scores

| Flag | Environment variable | Key | Default | Description |
|------|----------------------|-----|---------|-------------|
| `-max-scores` | `BRICKBREAKER_MAX_SCORES` | `scores.max` | `10` | Entries kept per table, 1–100. There is one table per variant and difficulty plus the overall table. |
| `-score-rate-limit` | `BRICKBREAKER_SCORE_RATE_LIMIT` | `scores.ratePerMinute` | `6` | Submissions per minute and client address, 0–600. `0` = unlimited. Excess requests get `429` with `Retry-After`. |
| `-score-rate-burst` | `BRICKBREAKER_SCORE_RATE_BURST` | `scores.rateBurst` | `3` | Submissions a client may make at once before the per-minute rate applies, 1–100. |

### Logging

| Flag | Environment variable | Key | Default | Description |
|------|----------------------|-----|---------|-------------|
| `-log-level` | `BRICKBREAKER_LOG_LEVEL` | `log.level` | `info` | `debug` (also logs every static file request and the Landlock rules), `info` (API requests, new high scores, start/stop), `warn`, `error`. |
| `-log-format` | `BRICKBREAKER_LOG_FORMAT` | `log.format` | `text` | `text` (logfmt) or `json`. Logs go to standard error. |

### Hardening (Linux)

See [SECURITY.md](SECURITY.md) for what each mechanism does.

| Flag | Environment variable | Key | Default | Description |
|------|----------------------|-----|---------|-------------|
| `-harden` | `BRICKBREAKER_HARDEN` | `hardening.enabled` | `true` | Master switch for everything below. |
| `-no-new-privs` | `BRICKBREAKER_NO_NEW_PRIVS` | `hardening.noNewPrivs` | `true` | Set `PR_SET_NO_NEW_PRIVS`. Always set when Landlock or seccomp is on. |
| `-landlock` | `BRICKBREAKER_LANDLOCK` | `hardening.landlock` | `true` | Restrict file system access to the static directory, configuration, certificate directories and ACME webroot (read only) and the data directory (read/write); with Landlock ABI 4+ restrict TCP bind to the configured ports and forbid TCP connect. |
| `-seccomp` | `BRICKBREAKER_SECCOMP` | `hardening.seccomp` | `true` | Install the seccomp-bpf system call allow list. |
| `-seccomp-action` | `BRICKBREAKER_SECCOMP_ACTION` | `hardening.seccompAction` | `errno` | For calls outside the allow list: `errno` (fail with EPERM), `kill` (kill the process), `trap` (SIGSYS; the Go runtime prints a stack trace, for debugging), `log` (allow and log to the kernel audit log, for testing). |
| `-allow-root` | `BRICKBREAKER_ALLOW_ROOT` | `hardening.allowRoot` | `false` | The server refuses to start as uid 0 unless this is set. All capabilities are dropped either way. |
| `-harden-strict` | `BRICKBREAKER_HARDEN_STRICT` | `hardening.strict` | `false` | Fail to start when a mechanism is unavailable (old kernel, container without seccomp, cgo build) instead of logging a warning. |

## Validation

The configuration is validated before anything starts, and all problems are
reported at once with the key that is wrong. The process exits with status 2:

```text
$ brickbreaker -port 70000 -default-variant pong
brickbreaker: invalid configuration:
  port: 70000 is out of range (1-65535, or 0 for a random free port)
  game.defaultVariant: "pong" is not one of arkanoid, classic, progressive, cavity, double, timeAttack, zen, survival
```

Unknown keys in the file are errors too, so typos never go unnoticed:

```text
$ brickbreaker -config typo.yaml
brickbreaker: invalid configuration:
  configuration file typo.yaml: yaml: unmarshal errors:
    line 1: field prot not found in type config.Config
```

## Example files

The annotated example with every key and its default is
[`configs/brickbreaker.example.yaml`](../configs/brickbreaker.example.yaml).

A public server with TLS on 443 and the HTTP redirect on 80:

```yaml
addr: "::"
port: 443
dataDir: /var/lib/brickbreaker
tls:
  cert: /etc/brickbreaker/tls/fullchain.pem
  key: /etc/brickbreaker/tls/privkey.pem
  redirectHttpPort: 80
  acmeWebroot: /var/www/brickbreaker-acme
game:
  defaultLanguage: sv
  launcherUrl: https://example.com/
log:
  format: json
```

Behind nginx or another reverse proxy on the same host:

```yaml
addr: 127.0.0.1
port: 8080
dataDir: /var/lib/brickbreaker
proxy:
  trust: true
  trustedProxies: [127.0.0.1/32, "::1/128"]
```

The same as JSON:

```json
{
  "addr": "127.0.0.1",
  "port": 8080,
  "dataDir": "/var/lib/brickbreaker",
  "proxy": { "trust": true, "trustedProxies": ["127.0.0.1/32", "::1/128"] }
}
```

A kiosk / LAN party machine that starts in Swedish, in 3D, with every
level unlocked:

```sh
brickbreaker -addr 0.0.0.0 -default-language sv -default-view 3d \
  -start-level-unlock -demo-idle-seconds 20 -launcher-url /
```

Docker, configured only with environment variables:

```sh
docker run -d -p 8080:8080 -e BRICKBREAKER_DEFAULT_DIFFICULTY=easy \
  -e BRICKBREAKER_LOG_FORMAT=json -v brickbreaker-data:/data brickbreaker
```

Create a configuration file from the current flags:

```sh
brickbreaker -port 9000 -default-language sv -write-config /etc/brickbreaker/config.yaml
```

## Signals

| Signal | Effect |
|--------|--------|
| `SIGHUP` | re-read the TLS certificate and key (`systemctl reload brickbreaker`); on error the old pair stays active. The configuration file is not re-read: restart for other changes. |
| `SIGINT`, `SIGTERM` | graceful shutdown: stop accepting, finish running requests (up to 10 s), exit 0 |
