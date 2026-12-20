#!/usr/bin/env bash
# Obtains (and sets up automatic renewal of) a Let's Encrypt certificate for
# BrickBreaker with certbot or lego, installs it into the service's
# certificate directory with the right owner and permissions and reloads the
# server (SIGHUP re-reads the certificate; no restart, no dropped games).
# Safe to run again: existing certificates are kept until they are due.
#
# Usage:
#   sudo scripts/letsencrypt.sh -d game.example.com -m admin@example.com [options]
# Options:
#   -d DOMAIN   DNS name for the certificate (repeatable; the first names it)
#   -m EMAIL    ACME account e-mail for expiry notices (recommended)
#   -w DIR      http-01 webroot mode: the challenge files are written to DIR.
#               Let BrickBreaker serve them on its HTTP redirect listener
#               (tls.redirectHttpPort: 80, tls.acmeWebroot: DIR), or point
#               a reverse proxy's /.well-known/acme-challenge/ at DIR.
#               Without -w the client's standalone server is used, which
#               needs port 80 to be free during issuance and renewal.
#   -c CLIENT   certbot | lego | auto              (default: auto, certbot first)
#   -t DIR      certificate directory of the service (default: /etc/brickbreaker/tls)
#   -g GROUP    group that may read the private key   (default: brickbreaker)
#   -S UNIT     systemd unit to reload               (default: brickbreaker.service)
#   -s          use the Let's Encrypt staging environment (testing; untrusted certs)
#   -r          only (re)install the deploy hook / renewal timer, request nothing
#   -h          show this help
#
# Result: DIR/fullchain.pem (0644) and DIR/privkey.pem (0640, root:GROUP).
# Configure the server with
#   tls: { cert: DIR/fullchain.pem, key: DIR/privkey.pem }
set -euo pipefail

usage() { sed -n '2,31p' "$0" | sed 's/^# \{0,1\}//'; }

domains=() email="" webroot="" client=auto target=/etc/brickbreaker/tls group=brickbreaker
unit=brickbreaker.service staging=0 hook_only=0
while getopts "d:m:w:c:t:g:S:srh" o; do
  case "$o" in
    d) domains+=("$OPTARG") ;;
    m) email=$OPTARG ;;
    w) webroot=$OPTARG ;;
    c) client=$OPTARG ;;
    t) target=$OPTARG ;;
    g) group=$OPTARG ;;
    S) unit=$OPTARG ;;
    s) staging=1 ;;
    r) hook_only=1 ;;
    h) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done
shift $((OPTIND - 1))
[ $# -eq 0 ] || { echo "error: unexpected argument '$1'" >&2; exit 1; }

die() { echo "error: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
[ ${#domains[@]} -gt 0 ] || die "at least one -d DOMAIN is required"
name_re='^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$'
for d in "${domains[@]}"; do [[ "$d" =~ $name_re ]] || die "invalid domain: $d"; done
if [ -n "$email" ] && ! [[ "$email" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$ ]]; then
  die "invalid e-mail address: $email"
fi
[[ "$group" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "invalid group: $group"
[[ "$unit" =~ ^[A-Za-z0-9@_.-]+$ ]] || die "invalid unit: $unit"
if [ -n "$webroot" ]; then
  [[ "$webroot" =~ ^/[A-Za-z0-9._/-]*$ ]] || die "-w needs an absolute path without spaces or special characters"
fi
[[ "$target" =~ ^/[A-Za-z0-9._/-]*$ ]] || die "-t needs an absolute path without spaces or special characters"
name=${domains[0]}

case "$client" in
  auto)
    if command -v certbot >/dev/null; then client=certbot
    elif command -v lego >/dev/null; then client=lego
    else die "neither certbot nor lego found (e.g. apt install certbot, or install lego from https://go-acme.github.io/lego/)"; fi ;;
  certbot|lego) command -v "$client" >/dev/null || die "$client not found" ;;
  *) die "-c must be certbot, lego or auto" ;;
esac

# --- the installer shared by both clients' hooks --------------------------------
install -d -m 0755 /usr/local/lib/brickbreaker
installer=/usr/local/lib/brickbreaker/install-cert.sh
cat > "$installer" <<EOF
#!/bin/sh
# Installed by scripts/letsencrypt.sh: copies a (renewed) certificate into
# $target atomically and reloads $unit.
# Usage: install-cert.sh FULLCHAIN PRIVKEY
set -eu
[ \$# -eq 2 ] || { echo "usage: \$0 FULLCHAIN PRIVKEY" >&2; exit 1; }
umask 077
grp=root
getent group $group >/dev/null 2>&1 && grp=$group
install -d -m 0750 -g "\$grp" "$target"
install -m 0644 "\$1" "$target/fullchain.pem.new"
install -m 0640 -g "\$grp" "\$2" "$target/privkey.pem.new"
mv -f "$target/privkey.pem.new" "$target/privkey.pem"
mv -f "$target/fullchain.pem.new" "$target/fullchain.pem"
if command -v restorecon >/dev/null 2>&1; then restorecon -R "$target" || true; fi
systemctl try-reload-or-restart $unit 2>/dev/null || pkill -HUP -x brickbreaker || true
EOF
chmod 0755 "$installer"
echo "installed $installer"

acme_staging=https://acme-staging-v02.api.letsencrypt.org/directory

if [ "$client" = certbot ]; then
  hook=/etc/letsencrypt/renewal-hooks/deploy/brickbreaker-$name.sh
  install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
  cat > "$hook" <<EOF
#!/bin/sh
# Installed by scripts/letsencrypt.sh (BrickBreaker, $name)
set -e
live=/etc/letsencrypt/live/$name
[ -n "\${RENEWED_LINEAGE:-}" ] && [ "\$RENEWED_LINEAGE" != "\$live" ] && exit 0
exec $installer "\$live/fullchain.pem" "\$live/privkey.pem"
EOF
  chmod 0755 "$hook"
  echo "installed certbot deploy hook $hook"
  [ "$hook_only" -eq 1 ] && exit 0

  args=(certonly --non-interactive --agree-tos --keep-until-expiring --expand
        --cert-name "$name" --key-type ecdsa --elliptic-curve secp256r1)
  for d in "${domains[@]}"; do args+=(-d "$d"); done
  if [ -n "$email" ]; then args+=(-m "$email"); else args+=(--register-unsafely-without-email); fi
  [ "$staging" -eq 1 ] && args+=(--staging)
  if [ -n "$webroot" ]; then
    install -d -m 0755 "$webroot/.well-known/acme-challenge"
    args+=(--webroot -w "$webroot")
  else
    args+=(--standalone --preferred-challenges http)
  fi
  certbot "${args[@]}"
  # certbot runs deploy hooks only for new certificates; install in any case.
  RENEWED_LINEAGE=/etc/letsencrypt/live/$name "$hook"
  echo "Renewal: certbot's systemd timer or cron job; the deploy hook installs and reloads."
else
  path=/etc/lego
  largs=(--accept-tos --path "$path" --key-type ec256)
  for d in "${domains[@]}"; do largs+=(--domains "$d"); done
  if [ -n "$email" ]; then largs+=(--email "$email"); fi
  [ "$staging" -eq 1 ] && largs+=(--server "$acme_staging")
  if [ -n "$webroot" ]; then
    install -d -m 0755 "$webroot/.well-known/acme-challenge"
    largs+=(--http --http.webroot "$webroot")
  else
    largs+=(--http)
  fi
  crt=$path/certificates/$name.crt
  key=$path/certificates/$name.key
  # lego passes the renewed files in LEGO_CERT_PATH / LEGO_CERT_KEY_PATH.
  renew_hook=/usr/local/lib/brickbreaker/lego-renew-hook.sh
  cat > "$renew_hook" <<EOF
#!/bin/sh
# Installed by scripts/letsencrypt.sh
exec $installer "\$LEGO_CERT_PATH" "\$LEGO_CERT_KEY_PATH"
EOF
  chmod 0755 "$renew_hook"

  # daily renewal timer (lego renews when fewer than 30 days are left)
  if command -v systemctl >/dev/null && [ -d /run/systemd/system ]; then
    # every argument was validated above: no spaces or quotes to escape
    cmd="$(command -v lego) ${largs[*]} renew --days 30 --renew-hook $renew_hook"
    cat > /etc/systemd/system/brickbreaker-lego-renew.service <<EOF
# Installed by scripts/letsencrypt.sh
[Unit]
Description=Renew the BrickBreaker Let's Encrypt certificate (lego)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=$cmd
EOF
    cat > /etc/systemd/system/brickbreaker-lego-renew.timer <<'EOF'
# Installed by scripts/letsencrypt.sh
[Unit]
Description=Daily renewal check of the BrickBreaker certificate

[Timer]
OnCalendar=daily
RandomizedDelaySec=6h
Persistent=true

[Install]
WantedBy=timers.target
EOF
    systemctl daemon-reload
    systemctl enable --now brickbreaker-lego-renew.timer
    echo "installed and enabled brickbreaker-lego-renew.timer"
  else
    echo "no systemd: renew from cron with: lego ${largs[*]} renew --days 30 --renew-hook $renew_hook"
  fi
  [ "$hook_only" -eq 1 ] && exit 0

  if [ -s "$crt" ]; then
    lego "${largs[@]}" renew --days 30 --renew-hook "$renew_hook"
  else
    lego "${largs[@]}" run
  fi
  "$installer" "$crt" "$key"
fi

cat <<MSG

Certificate for ${domains[*]} installed in $target.
In /etc/brickbreaker/config.yaml set:
  port: 443
  tls:
    cert: $target/fullchain.pem
    key: $target/privkey.pem
    redirectHttpPort: 80${webroot:+
    acmeWebroot: $webroot}
and allow binding ports below 1024 (CAP_NET_BIND_SERVICE, see docs/INSTALL.md),
or keep the server on 8443 / behind a reverse proxy.
MSG
