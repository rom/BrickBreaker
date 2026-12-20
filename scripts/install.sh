#!/usr/bin/env bash
# Installs BrickBreaker as a hardened systemd service.
#
# Usage: sudo scripts/install.sh [options]
#        sudo scripts/install.sh --uninstall
# Options:
#   -b BINARY   server binary to install       (default: ./bin/brickbreaker, see `make build`)
#   -p PORT     game port written to a new config and to SocketBindAllow (default: 8080)
#   -a ADDR     listen address for a new config (default: 127.0.0.1; 0.0.0.0 for LAN/public)
#   -M MAC      selinux | apparmor | none | auto  (default: auto: SELinux module when SELinux
#               is enabled and selinux-policy-devel is installed, else the AppArmor profile
#               when AppArmor is enabled)
#   -n          install only, do not enable/start the service
#   -h          show this help
#
# What it does (idempotent; existing configuration and scores are kept):
#   * creates the system user and group "brickbreaker"
#   * installs the binary to /usr/local/bin/brickbreaker (root owned, 0755)
#   * creates /etc/brickbreaker/config.yaml from configs/brickbreaker.example.yaml
#     (dataDir /var/lib/brickbreaker) unless it exists, and /etc/brickbreaker/tls
#   * creates /var/lib/brickbreaker (0700, owned by brickbreaker)
#   * installs deploy/systemd/* (service + certificate reload path unit)
#   * loads the SELinux module or the AppArmor profile (see -M)
#   * validates the configuration as the service user, enables and starts the service
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)

usage() { sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'; }
die() { echo "error: $*" >&2; exit 1; }

[ "${1:-}" = "-h" ] && { usage; exit 0; }
[ "$(id -u)" -eq 0 ] || die "run as root (sudo)"

units=(brickbreaker.service brickbreaker-certs-reload.path brickbreaker-certs-reload.service)
have_systemd=0
command -v systemctl >/dev/null && [ -d /run/systemd/system ] && have_systemd=1

if [ "${1:-}" = "--uninstall" ]; then
  if [ "$have_systemd" -eq 1 ]; then
    systemctl disable --now brickbreaker.service brickbreaker-certs-reload.path 2>/dev/null || true
  fi
  for u in "${units[@]}"; do rm -f "/etc/systemd/system/$u"; done
  [ "$have_systemd" -eq 1 ] && systemctl daemon-reload
  rm -f /usr/local/bin/brickbreaker
  rm -rf /usr/local/share/doc/brickbreaker
  if command -v semodule >/dev/null && grep -qx 'brickbreaker.*' < <(semodule -l 2>/dev/null); then
    semodule -r brickbreaker || true
  fi
  if [ -f /etc/apparmor.d/usr.local.bin.brickbreaker ]; then
    apparmor_parser -R /etc/apparmor.d/usr.local.bin.brickbreaker 2>/dev/null || true
    rm -f /etc/apparmor.d/usr.local.bin.brickbreaker
  fi
  echo "Uninstalled. Configuration (/etc/brickbreaker), scores (/var/lib/brickbreaker) and the user were kept."
  exit 0
fi

bin=$root/bin/brickbreaker port=8080 addr=127.0.0.1 mac=auto start=1
while getopts "b:p:a:M:nh" o; do
  case "$o" in
    b) bin=$OPTARG ;;
    p) port=$OPTARG ;;
    a) addr=$OPTARG ;;
    M) mac=$OPTARG ;;
    n) start=0 ;;
    h) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done
[ -x "$bin" ] || die "$bin not found; run 'make build' first (or pass -b)"
[[ "$port" =~ ^[0-9]{1,5}$ ]] && [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || die "invalid port $port"
[[ "$addr" =~ ^[0-9A-Fa-f:.]+$|^localhost$ ]] || die "invalid address $addr"
case "$mac" in selinux|apparmor|none|auto) ;; *) die "-M must be selinux, apparmor, none or auto" ;; esac
"$bin" -version >/dev/null || die "$bin does not run on this machine"

# --- user and directories --------------------------------------------------------
if ! getent passwd brickbreaker >/dev/null; then
  useradd --system --user-group --no-create-home --home-dir /var/lib/brickbreaker \
    --shell "$(command -v nologin || echo /bin/false)" --comment "BrickBreaker game server" brickbreaker
  echo "created system user brickbreaker"
fi

install -o root -g root -m 0755 "$bin" /usr/local/bin/brickbreaker.new
mv -f /usr/local/bin/brickbreaker.new /usr/local/bin/brickbreaker
echo "installed /usr/local/bin/brickbreaker ($(/usr/local/bin/brickbreaker -version))"

install -d -o root -g brickbreaker -m 0750 /etc/brickbreaker /etc/brickbreaker/tls
install -d -o brickbreaker -g brickbreaker -m 0700 /var/lib/brickbreaker
for f in /etc/brickbreaker/tls/*.pem; do
  [ -e "$f" ] || continue
  chown root:brickbreaker "$f"
  case "$f" in *privkey*|*key.pem) chmod 0640 "$f" ;; *) chmod 0644 "$f" ;; esac
done

cfg=/etc/brickbreaker/config.yaml
if [ ! -f "$cfg" ]; then
  sed -e "s#^addr: 127.0.0.1 #addr: $addr #" \
      -e "s#^port: 8080 #port: $port #" \
      -e "s#^dataDir: data #dataDir: /var/lib/brickbreaker #" \
      "$root/configs/brickbreaker.example.yaml" > "$cfg.new"
  chown root:brickbreaker "$cfg.new"
  chmod 0640 "$cfg.new"
  mv "$cfg.new" "$cfg"
  echo "created $cfg (port $port, address $addr)"
else
  echo "keeping existing $cfg"
fi

install -d -o root -g root -m 0755 /usr/local/share/doc/brickbreaker
for d in INSTALL.md CONFIGURATION.md SECURITY.md; do
  [ -f "$root/docs/$d" ] && install -m 0644 "$root/docs/$d" /usr/local/share/doc/brickbreaker/
done
install -m 0644 "$root/configs/brickbreaker.example.yaml" /usr/local/share/doc/brickbreaker/

# --- configuration check as the service user -----------------------------------------
setpriv=()
if command -v setpriv >/dev/null; then
  setpriv=(setpriv --reuid=brickbreaker --regid=brickbreaker --init-groups --)
fi
"${setpriv[@]}" /usr/local/bin/brickbreaker -config "$cfg" -check-config

# --- systemd -----------------------------------------------------------------------------
for u in "${units[@]}"; do
  install -m 0644 "$root/deploy/systemd/$u" "/etc/systemd/system/$u.new"
  mv -f "/etc/systemd/system/$u.new" "/etc/systemd/system/$u"
done
# the unit allows binding only the configured port(s)
cfg_port=$("${setpriv[@]}" /usr/local/bin/brickbreaker -config "$cfg" -print-config | sed -n 's/^port: \([0-9]*\)$/\1/p')
redir=$("${setpriv[@]}" /usr/local/bin/brickbreaker -config "$cfg" -print-config | sed -n 's/^  redirectHttpPort: \([0-9]*\)$/\1/p')
allow="SocketBindAllow=tcp:${cfg_port:-$port}"
[ -n "$redir" ] && [ "$redir" != 0 ] && allow+="\nSocketBindAllow=tcp:$redir"
sed -i "s#^SocketBindAllow=tcp:8080\$#$allow#" /etc/systemd/system/brickbreaker.service
if [ "${cfg_port:-$port}" -lt 1024 ] || { [ -n "$redir" ] && [ "$redir" != 0 ] && [ "$redir" -lt 1024 ]; }; then
  sed -i -e 's/^CapabilityBoundingSet=$//' -e 's/^AmbientCapabilities=$//' \
         -e 's/^#CapabilityBoundingSet=CAP_NET_BIND_SERVICE/CapabilityBoundingSet=CAP_NET_BIND_SERVICE/' \
         -e 's/^#AmbientCapabilities=CAP_NET_BIND_SERVICE/AmbientCapabilities=CAP_NET_BIND_SERVICE/' \
         -e 's/^#SystemCallFilter=capset/SystemCallFilter=capset/' \
         -e 's/^PrivateUsers=yes/PrivateUsers=no/' /etc/systemd/system/brickbreaker.service
  echo "port below 1024: granted CAP_NET_BIND_SERVICE (dropped by the server after binding)"
fi

# --- mandatory access control ----------------------------------------------------------
if [ "$mac" = auto ]; then
  mac=none
  if command -v selinuxenabled >/dev/null && selinuxenabled; then
    if [ -f /usr/share/selinux/devel/Makefile ]; then mac=selinux
    else echo "SELinux is enabled but selinux-policy-devel is missing: the server runs without its own SELinux domain" >&2; fi
  elif [ -d /sys/kernel/security/apparmor ] && command -v apparmor_parser >/dev/null; then
    mac=apparmor
  fi
fi
case "$mac" in
  selinux)
    ports=("${cfg_port:-$port}")
    [ -n "$redir" ] && [ "$redir" != 0 ] && ports+=("$redir")
    "$root/deploy/selinux/build.sh" "${ports[@]}" ;;
  apparmor)
    install -m 0644 "$root/deploy/apparmor/usr.local.bin.brickbreaker" /etc/apparmor.d/usr.local.bin.brickbreaker
    apparmor_parser -r /etc/apparmor.d/usr.local.bin.brickbreaker
    echo "AppArmor profile loaded (brickbreaker)" ;;
  none) ;;
esac

if [ "$have_systemd" -eq 0 ]; then
  echo "systemd is not running: start the server yourself, e.g."
  echo "  ${setpriv[*]} /usr/local/bin/brickbreaker -config $cfg"
  exit 0
fi
systemctl daemon-reload
if [ "$start" -eq 1 ]; then
  systemctl enable brickbreaker.service
  systemctl restart brickbreaker.service
  if [ -f /etc/brickbreaker/tls/fullchain.pem ]; then systemctl enable --now brickbreaker-certs-reload.path; fi
  systemctl --no-pager --lines=5 status brickbreaker.service || true
fi

cat <<MSG

Installed. Next steps:
  * edit $cfg and run: systemctl restart brickbreaker
  * TLS: scripts/letsencrypt.sh -d your.domain -m you@example.com   (or scripts/gen-selfsigned.sh -o /etc/brickbreaker/tls)
  * security report: systemd-analyze security brickbreaker.service
  * logs: journalctl -u brickbreaker -f
MSG
