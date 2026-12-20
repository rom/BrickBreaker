# Security

BrickBreaker is a game, but its server is meant to be exposed to the
internet. This document describes what it defends against, how, and how to
deploy it with the least privilege.

- [Threat model](#threat-model)
- [HTTP hardening](#http-hardening)
- [Input validation](#input-validation)
- [Process hardening on Linux](#process-hardening-on-linux)
  - [Root, capabilities, no_new_privs](#root-capabilities-and-no_new_privs)
  - [Landlock](#landlock)
  - [seccomp-bpf allow list](#seccomp-bpf-allow-list)
  - [Checking what was applied](#checking-what-was-applied)
- [systemd sandbox](#systemd-sandbox)
- [SELinux](#selinux)
- [AppArmor](#apparmor)
- [Containers](#containers)
- [Certificates and keys](#certificates-and-keys)
- [Reporting a vulnerability](#reporting-a-vulnerability)

## Threat model

**Assets.** The availability of the game, the integrity of the high-score
tables (`highscores.json`), the TLS private key, and the host the server
runs on.

**Attackers.**

1. Anonymous internet clients that send arbitrary HTTP requests: forged or
   oversized score submissions, path traversal attempts, slow or many
   connections.
2. Other websites visited by a player that try to make the player's browser
   submit scores or embed the game (CSRF, clickjacking).
3. Content that ends up in the tables (player names) and is later shown to
   other players or by the arcade launcher (stored XSS, bidi spoofing).
4. An attacker who finds a memory-safety or logic bug in the server or one
   of its dependencies and gains code execution in the process.

**Out of scope.** Cheating by a player who modifies the game in their own
browser: the client is fully under the player's control, so a high score
cannot be proven. The server only rejects submissions that are malformed or
plainly impossible and limits how often they can be made. Denial of service
by volume is the job of the network (firewall, proxy, CDN). There are no
accounts and no personal data apart from the chosen player name and the
client IP address, which is used in memory for rate limiting and appears in
the logs.

**Design consequences.** A small attack surface (three API endpoints and
static files; no templates, database, cookies or sessions; two
dependencies: `golang.org/x/sys` and `gopkg.in/yaml.v3`), strict input
validation, and defense in depth so that even attacker 4 gains as little as
possible: the process cannot execute programs, open outbound connections,
or read or write files other than its own.

## HTTP hardening

Every response carries:

| Header | Value | Purpose |
|--------|-------|---------|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob: data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; frame-ancestors 'self'; form-action 'self'; object-src 'none'; base-uri 'self'` | Only the game's own scripts run (no inline script, no `eval`), no foreign connections, no plugins. `frame-ancestors` is configurable (`-frame-ancestors`); the arcade launcher rewrites it to its own origin. Inline *styles* are allowed because the UI positions elements dynamically. |
| `X-Content-Type-Options` | `nosniff` | No MIME sniffing. |
| `Referrer-Policy` | `no-referrer` | Nothing leaks to other sites. |
| `Permissions-Policy` | `gamepad=(self), fullscreen=(self), autoplay=(self), screen-wake-lock=(self)`, everything else (camera, microphone, geolocation, USB, payment, …) `()` | Only what the game needs. |
| `Cross-Origin-Opener-Policy` | `same-origin` | Isolates the browsing context. The arcade launcher removes it (meaningless inside its frame). |
| `Cross-Origin-Resource-Policy` | `same-origin` | Other sites cannot embed the game's resources. |
| `X-Frame-Options` | `SAMEORIGIN` (or `DENY` with `'none'`) | Clickjacking protection for old browsers; omitted when other origins may frame the game. |
| `Strict-Transport-Security` | `max-age=31536000` | Only on HTTPS (`-hsts-max-age`). |

Further measures:

- **Timeouts and limits**: `ReadHeaderTimeout` 5 s, `ReadTimeout` 20 s,
  `WriteTimeout` 60 s, `IdleTimeout` 120 s, request headers ≤ 16 KiB,
  request bodies ≤ 16 KiB (≤ 4 KiB for score submissions), graceful
  shutdown on SIGINT/SIGTERM.
- **TLS**: TLS 1.2 and 1.3 only, AEAD cipher suites with forward secrecy,
  hybrid post-quantum key exchange (X25519MLKEM768) preferred, HTTP/2.
  Certificates are reloaded on SIGHUP without a restart.
- **Static files**: served from an embedded, read-only file system (or a
  `-static` directory), paths are cleaned, dotfiles are never served,
  directory listings do not exist. Hashed `assets/` are cached immutably;
  `index.html` must be revalidated (`no-cache` + strong `ETag`), so an
  upgrade reaches every player immediately.
- **API responses**: `application/json; charset=utf-8`, `no-store`, JSON
  encoding escapes `<`, `>` and `&`.
- **No cookies, no CORS**: the API is same-origin only; nothing grants
  other origins access.
- Panics in handlers are caught and logged; the server keeps running.

## Input validation

`POST /api/highscores` is the only request that changes state. In order:

1. **Cross-site check.** Browser requests whose `Sec-Fetch-Site` is not
   `same-origin` (or `none`) are rejected with 403. If an `Origin` header is
   present, its host must equal the request's `Host` (a `Host` without port,
   as some proxies send it, matches on the name; behind a trusted proxy
   `X-Forwarded-Host` is accepted too). `Origin: null` is rejected. Clients
   that send neither header are not browsers and cannot be abused for CSRF.
2. **Content type** must be `application/json` (415 otherwise). This also
   rules out CORS "simple requests" (forms, `text/plain`).
3. **Rate limit** per client address: token bucket, `scores.ratePerMinute`
   (6) with a burst of `scores.rateBurst` (3); 429 with `Retry-After`. The
   client address is the TCP peer, or — only with `-trust-proxy` and only
   when the peer is a trusted proxy — the right-most untrusted address in
   `X-Forwarded-For`, so clients cannot choose their own bucket by sending
   the header themselves. The limiter's memory is bounded (50 000 keys).
4. **Size**: the body must be ≤ 4 KiB (413), a single JSON object of the
   right types (400).
5. **Fields**:
   - `name`: Unicode letters (å, ä, ö, é, Greek, Cyrillic, CJK, …),
     combining marks, digits, space, `-` and `_` only. Control characters,
     format characters (bidi overrides and isolates, zero-width characters),
     punctuation, symbols and emoji are removed, runs of white space
     collapsed, the result trimmed and cut to 16 characters. An empty
     result is rejected. Names therefore cannot carry markup, and they are
     safe to show in the arcade launcher.
   - `variant` and `difficulty`: one of the eight variants
     (`arkanoid classic progressive cavity double timeAttack zen survival`)
     and six difficulties (`superEasy easy normal hard superHard insane`).
   - `level`: 1–40, or 1–999 for `survival` (endless).
   - `hero`: empty or a lower-case identifier (≤ 24 characters).
   - `score` ≥ 0, `durationMs` 0 … 7 days, `bricks` 0 … 600 × level.
6. **Plausibility** (generous bounds that only stop obvious forgeries):
   - `durationMs ≥ (level − 1) × 1.5 s` — nobody clears a level in under
     1.5 s;
   - `score ≤ level × 250 000 + 100 000`;
   - `score ≤ seconds played × 25 000 + 100 000`.
7. **Storage**: entries are kept per (variant, difficulty) table and in the
   overall table, `scores.max` (10) each, ordered by score, then the
   earlier date, then the shorter game. The file is written atomically
   (temporary file in the same directory, `fsync`, `rename`, directory
   `fsync`, mode 0600), so a crash or full disk never leaves a half-written
   table. On start the file is re-validated: invalid entries are dropped and
   names cleaned again.

Query parameters of `GET /api/highscores` are validated against the same
enumerations (400 for unknown values).

## Process hardening on Linux

After the configuration is validated, the score file is loaded, the TLS
key pair is read and the listening sockets are open, and **before the
first request is accepted**, the server confines itself (package
`internal/harden`). The steps are irreversible and apply to all threads.
Each one degrades gracefully: if the kernel or the container does not
offer it, a warning is logged and the others are still applied
(`-harden-strict` turns the warning into a start failure). On macOS and
Windows the steps are skipped.

### Root, capabilities and no_new_privs

- The server **refuses to start as root** (`-allow-root` overrides). For
  ports below 1024, give it `CAP_NET_BIND_SERVICE` only (systemd
  `AmbientCapabilities=`, or `setcap`).
- Core dumps are disabled (`RLIMIT_CORE=0`) and the process is marked
  non-dumpable (`PR_SET_DUMPABLE=0`): other processes of the same user
  cannot ptrace it or read its memory (and with it the TLS key).
- **`PR_SET_NO_NEW_PRIVS`** is set on every thread: no set-uid binary or
  file capability can ever raise its privileges again (also a prerequisite
  for unprivileged Landlock and seccomp).
- **All capabilities are dropped** right after the listeners are open:
  ambient set cleared, bounding set emptied where `CAP_SETPCAP` allows it,
  effective/permitted/inheritable sets set to zero on every thread. Even
  when started as root (`-allow-root`), the process ends up with no
  capabilities.

### Landlock

[Landlock](https://docs.kernel.org/userspace-api/landlock.html) (Linux 5.13+,
unprivileged) restricts the process to:

| Path | Access |
|------|--------|
| `-static` directory (if used) | read files, list directories |
| configuration file | read |
| directories of the TLS certificate and key, and the targets of symlinks (Let's Encrypt `live/` → `archive/`) | read — directories rather than files, so renewed files (new inodes) stay readable for SIGHUP reloads |
| `tls.acmeWebroot` | read |
| `dataDir` | read, write, create, rename, delete files and directories |
| everything else | **denied** (no `/etc`, `/proc/self/…` of others, home directories, `/tmp`, devices, execution anywhere) |

The best available ABI is used (the kernel in development had ABI 7):

- ABI 1–3: file system rules (ABI 2 adds `REFER` for cross-directory
  renames, ABI 3 `TRUNCATE`);
- ABI 4+ (Linux 6.7): **TCP bind** is only allowed on the configured
  port(s) and **TCP connect is denied entirely** — the server never makes
  outbound connections;
- ABI 5: device `ioctl`s are covered;
- ABI 6+: abstract UNIX sockets and signals to processes outside the
  sandbox are scoped.

### seccomp-bpf allow list

A classic BPF program, built at start and loaded with
`SECCOMP_FILTER_FLAG_TSYNC` (all threads), allows only the system calls the
Go runtime, `net/http`, `crypto/tls`, the static file server and the atomic
score file update need — about 110 on amd64 (fewer on arm64, which has no
legacy calls):

- I/O on existing descriptors: `read`, `write`, `readv`, `writev`,
  `pread64`, `pwrite64`, `sendfile`, `splice`, `close`, `fcntl`, `dup*`,
  `pipe2`, …
- files (paths are further limited by Landlock): `openat`, `newfstatat`,
  `statx`, `getdents64`, `mkdirat`, `renameat(2)`, `unlinkat`, `fsync`,
  `fchmod`, …
- memory, signals, threads, time: `mmap`, `munmap`, `madvise`,
  `rt_sig*`, `futex`, `nanosleep`, `clock_gettime`, `getrandom`, …
- network on **already open** sockets: `accept4`, `recvfrom`, `sendto`,
  `recvmsg`, `sendmsg`, `setsockopt`, `getsockname`, `shutdown`, epoll.

Argument filters narrow four of them further:

| Call | Allowed only if |
|------|-----------------|
| `clone` | `CLONE_THREAD` is set (new threads, never new processes) |
| `kill`, `tgkill` | the target is the server's own process id |
| `prlimit64` | `new_limit` is NULL (reading limits only) |
| `clone3` | always fails with `ENOSYS` (its flags cannot be inspected), so the runtime falls back to `clone` |

Not allowed, among everything else: `socket`, `connect`, `bind`, `listen`
(no new sockets), `execve`/`execveat`, `ptrace`, `process_vm_*`, `mount`
and the new mount API, `unshare`/`setns`, `bpf`, `perf_event_open`,
`userfaultfd`, `io_uring_*`, `keyctl`, module loading, `kexec`, `reboot`,
`set*uid`/`set*gid`/`capset`, `chown`, `chroot`, `personality`, the clock
setters, and the Landlock and seccomp calls themselves (the sandbox cannot
be changed once sealed). System calls of another architecture are killed;
the x32 ABI is rejected.

The action for a call outside the list is configurable
(`-seccomp-action`):

| Action | Effect | Use |
|--------|--------|-----|
| `errno` (default) | the call fails with `EPERM` | production: an unexpected call in a rare code path becomes an error, not an outage |
| `kill` | `SECCOMP_RET_KILL_PROCESS` | maximum strictness; systemd restarts the service |
| `trap` | `SIGSYS`; the Go runtime prints the faulting stack and exits | finding a missing call while developing |
| `log` | allowed, but logged by the kernel audit subsystem | trying a new kernel or libc-free environment without risk |

The allow list is tested by the unit tests (`internal/harden`): a child
process confines itself with `kill` as the action and then serves HTTP
requests, creates, syncs and renames files — any missing system call would
kill it. A load test (3 000 static requests and 300 submissions in
parallel) under `kill` completed without a single failure.

### Checking what was applied

At start the server logs one line:

```text
level=INFO msg="hardening applied" os=linux no_new_privs=true landlock="on (ABI 7, network rules true)"
  capabilities_dropped=true seccomp="on (allow list of 110 system calls, default action errno)"
```

and in `/proc`:

```sh
grep -E 'NoNewPrivs|Seccomp|Cap(Inh|Prm|Eff|Amb)' /proc/$(pidof brickbreaker)/status
# NoNewPrivs: 1, Seccomp: 2, CapEff: 0000000000000000, ...
```

Disable individual mechanisms with `-landlock=false`, `-seccomp=false`,
`-no-new-privs=false` or all of them with `-harden=false` (for debugging
only). The binary must be built with `CGO_ENABLED=0` (the default of the
Makefile, Dockerfile and release builds); a cgo build logs that the
per-thread mechanisms could not be applied.

## systemd sandbox

[`deploy/systemd/brickbreaker.service`](../deploy/systemd/brickbreaker.service)
adds an outer sandbox that does not depend on the binary:

- dedicated user `brickbreaker`, `StateDirectory=brickbreaker` (0700),
  `UMask=0077`, `NoNewPrivileges=yes`, `SecureBits=noroot-locked`,
  empty `CapabilityBoundingSet=`/`AmbientCapabilities=`;
- `ProtectSystem=strict`, `ProtectHome=yes`, `PrivateTmp=yes`,
  `PrivateDevices=yes`, `ProtectProc=invisible`, `ProcSubset=pid`,
  read-write only `/var/lib/brickbreaker`, `NoExecPaths=/` with only the
  binary executable;
- `ProtectKernelTunables/Modules/Logs`, `ProtectControlGroups`,
  `ProtectClock`, `ProtectHostname`, `LockPersonality`,
  `MemoryDenyWriteExecute`, `RestrictRealtime`, `RestrictSUIDSGID`,
  `RemoveIPC`, `PrivateUsers`, `PrivateIPC`, `KeyringMode=private`;
- `RestrictNamespaces=yes`, `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`,
  `SocketBindDeny=any` + `SocketBindAllow=tcp:<port>`, examples for
  `IPAddressDeny=`/`IPAddressAllow=`;
- `SystemCallArchitectures=native`, `SystemCallFilter=@system-service`
  minus `@privileged @resources @mount @debug @obsolete …`, plus only the
  calls the built-in hardening needs (`seccomp`, `landlock_*`);
- `LimitNOFILE=8192`, `LimitCORE=0`, `TasksMax=256`, `MemoryMax=512M`,
  `CPUQuota=200%`, `Restart=on-failure`.

`systemd-analyze security brickbreaker.service` rates it **1.1 "OK"**
(systemd 255); with `CAP_NET_BIND_SERVICE` for ports below 1024 it is 1.4.
The remaining points are inherent to a network server (it needs internet
sockets and the host network) or optional (`IPAddressDeny=`,
`RootDirectory=`).

## SELinux

[`deploy/selinux/`](../deploy/selinux/) contains a policy module
(`brickbreaker.te`, `.fc`, `.if`). The server runs in its own domain
`brickbreaker_t` (entered from systemd via `brickbreaker_exec_t`), which may
only:

- create TCP sockets, bind `brickbreaker_port_t` (labelled by the build
  script, default 8080) or `http_port_t` (80/443), accept connections —
  **no `name_connect`**, so no outbound connections;
- read `brickbreaker_etc_t` (`/etc/brickbreaker`), `brickbreaker_cert_t`
  (`/etc/brickbreaker/tls`), Let's Encrypt `cert_t` files and the ACME
  webroot `brickbreaker_acme_t`;
- manage files in `brickbreaker_var_lib_t` (`/var/lib/brickbreaker`);
- read the few system files the Go runtime touches (sysctl, `/dev/urandom`,
  locale, `/etc` basics).

It cannot execute any other program, read home directories, `/tmp` or other
services' data. Build and load (needs `selinux-policy-devel`):

```sh
sudo deploy/selinux/build.sh 8080          # module + port label + restorecon
ps -eZ | grep brickbreaker_t
sudo ausearch -m AVC -ts recent -c brickbreaker   # denials, if any
```

`scripts/install.sh` does this automatically on SELinux systems.

## AppArmor

[`deploy/apparmor/usr.local.bin.brickbreaker`](../deploy/apparmor/usr.local.bin.brickbreaker)
confines the binary on Debian, Ubuntu and SUSE: TCP sockets, read access to
`/etc/brickbreaker`, Let's Encrypt and the ACME webroot, read/write to its
state directory, nothing executable, no ptrace, no mounts. Site-specific
paths (e.g. a `-static` directory elsewhere) go into
`/etc/apparmor.d/local/usr.local.bin.brickbreaker`.

```sh
sudo install -m 0644 deploy/apparmor/usr.local.bin.brickbreaker /etc/apparmor.d/
sudo apparmor_parser -r /etc/apparmor.d/usr.local.bin.brickbreaker
sudo aa-status | grep brickbreaker
```

## Containers

The Docker image is distroless (no shell, no package manager), contains a
single static binary, runs as uid 65532 and needs no writable path except
the `/data` volume. `docker-compose.yml` runs it with `read_only: true`,
`cap_drop: [ALL]`, `no-new-privileges`, a small `tmpfs` for `/tmp`, PID,
memory and CPU limits and a health check. The built-in Landlock and seccomp
layers work inside containers as well (they stack on top of the runtime's
default seccomp profile); a runtime that blocks them only produces a
warning.

## Certificates and keys

- `scripts/gen-selfsigned.sh`: ECDSA P-256 keys, a local CA restricted to
  `pathlen:0`, server certificates with `serverAuth` only and a 397-day
  lifetime; CA key 0600, server key 0640 (group `brickbreaker`), files
  replaced atomically.
- `scripts/letsencrypt.sh`: ECDSA keys, deploy hook / renewal timer that
  installs the key as `root:brickbreaker 0640` in `/etc/brickbreaker/tls`
  (0750) and reloads the service; SELinux labels are restored.
- The server reads the key once at start and on SIGHUP and keeps it in
  memory only; it cannot be dumped (non-dumpable, no core dumps) and,
  thanks to Landlock and the systemd sandbox, the process cannot read any
  other key on the system.
- Never commit keys: `*.pem`, `*.key` and `tls/` are in `.gitignore` and
  `.dockerignore`.

## Reporting a vulnerability

Please do not open a public issue for security problems. Report them
privately through GitHub's "Report a vulnerability" (security advisories)
on the BrickBreaker repository, with a description, the affected version
(`brickbreaker -version`) and, if possible, a proof of concept. Fixes are
credited to the reporter unless they prefer otherwise.
