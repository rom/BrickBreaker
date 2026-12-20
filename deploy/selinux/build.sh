#!/usr/bin/env bash
# Builds and installs the BrickBreaker SELinux policy module, labels the game
# port(s) and relabels the installed files.
# Requires selinux-policy-devel (Fedora/RHEL) or selinux-policy-dev (Debian).
#
# Usage: sudo deploy/selinux/build.sh [PORT|RANGE]...     (default: 8080)
#   Ports 80 and 443 are http_port_t already and need no labelling.
#   sudo deploy/selinux/build.sh --remove                 removes the module
set -euo pipefail
cd "$(dirname "$0")"

[ "$(id -u)" -eq 0 ] || { echo "error: run as root" >&2; exit 1; }

if [ "${1:-}" = "--remove" ]; then
  semodule -r brickbreaker
  echo "module removed (port labels stay; list them with: semanage port -l | grep brickbreaker)"
  exit 0
fi

if [ ! -f /usr/share/selinux/devel/Makefile ]; then
  echo "error: SELinux policy development files not found (install selinux-policy-devel)" >&2
  exit 1
fi
[ $# -eq 0 ] && set -- 8080

make -f /usr/share/selinux/devel/Makefile brickbreaker.pp
semodule -i brickbreaker.pp

for p in "$@"; do
  [[ "$p" =~ ^[0-9]{1,5}(-[0-9]{1,5})?$ ]] || { echo "error: invalid port '$p'" >&2; exit 1; }
  case "$p" in 80|443) continue ;; esac
  semanage port -a -t brickbreaker_port_t -p tcp "$p" 2>/dev/null \
    || semanage port -m -t brickbreaker_port_t -p tcp "$p"
done

for path in /usr/local/bin/brickbreaker /usr/bin/brickbreaker /etc/brickbreaker /var/lib/brickbreaker \
            /var/lib/private/brickbreaker /var/www/brickbreaker-acme; do
  if [ -e "$path" ]; then restorecon -RF "$path"; fi
done

cat <<MSG
SELinux module installed. Check with:
  semodule -l | grep brickbreaker
  ps -eZ | grep brickbreaker_t          (after: systemctl restart brickbreaker)
  ausearch -m AVC -ts recent -c brickbreaker
MSG
