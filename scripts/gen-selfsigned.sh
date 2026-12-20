#!/usr/bin/env bash
# Creates a local certificate authority and a TLS server certificate for
# BrickBreaker (ECDSA P-256), for development and LAN use.
#
# Usage: scripts/gen-selfsigned.sh [-o DIR] [-D DAYS] [NAME|IP]...
#   -o DIR   output directory                           (default: ./tls)
#   -D DAYS  validity of the server certificate         (default: 397, the
#            longest browsers accept; the CA is valid for 10 years)
#   NAME|IP  extra DNS names or IP addresses for the certificate. localhost,
#            127.0.0.1 and ::1 are always included.
#
# Example: scripts/gen-selfsigned.sh -o /etc/brickbreaker/tls game.lan 192.168.1.20
#
# An existing CA in DIR (ca.pem + ca.key) is reused, so browsers that trust it
# keep trusting renewed certificates. Output:
#   DIR/ca.pem         import into the browser/OS trust store
#   DIR/ca.key         CA private key (0600; keep it safe or offline)
#   DIR/fullchain.pem  server certificate + CA certificate (0644)
#   DIR/privkey.pem    server private key (0640, group brickbreaker if it exists)
set -euo pipefail

usage() { sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; }

dir=./tls
days=397
while getopts "o:D:h" o; do
  case "$o" in
    o) dir=$OPTARG ;;
    D) days=$OPTARG ;;
    h) usage; exit 0 ;;
    *) usage >&2; exit 1 ;;
  esac
done
shift $((OPTIND - 1))

command -v openssl >/dev/null || { echo "error: openssl is required" >&2; exit 1; }
[[ "$days" =~ ^[0-9]+$ ]] && [ "$days" -ge 1 ] || { echo "error: -D must be a positive number" >&2; exit 1; }

names=(localhost)
ips=(127.0.0.1 ::1)
dns_re='^(\*\.)?([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$'
ipv4_re='^([0-9]{1,3}\.){3}[0-9]{1,3}$'
ipv6_re='^[0-9A-Fa-f:]*:[0-9A-Fa-f:.]*$'
for a in "$@"; do
  if [[ "$a" =~ $ipv4_re || "$a" =~ $ipv6_re ]]; then
    ips+=("$a")
  elif [[ "$a" =~ $dns_re ]]; then
    names+=("$a")
  else
    echo "error: '$a' is neither a DNS name nor an IP address" >&2
    exit 1
  fi
done

umask 077
mkdir -p "$dir"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

genkey() { openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1" 2>/dev/null; }

# 1. local CA (reused when present)
if [ -s "$dir/ca.pem" ] && [ -s "$dir/ca.key" ]; then
  echo "reusing CA $dir/ca.pem"
else
  genkey "$dir/ca.key"
  openssl req -x509 -new -key "$dir/ca.key" -sha256 -days 3650 \
    -subj "/CN=BrickBreaker local CA $(hostname 2>/dev/null || echo host)" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -out "$dir/ca.pem"
  chmod 600 "$dir/ca.key"
  echo "created CA $dir/ca.pem"
fi

# 2. server certificate
san=""
for n in "${names[@]}"; do san+="DNS:$n,"; done
for i in "${ips[@]}"; do san+="IP:$i,"; done
san=${san%,}
genkey "$tmp/privkey.pem"
openssl req -new -key "$tmp/privkey.pem" -subj "/CN=${names[-1]}" -out "$tmp/server.csr"
cat > "$tmp/ext.cnf" <<EXT
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=$san
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EXT
openssl x509 -req -in "$tmp/server.csr" -CA "$dir/ca.pem" -CAkey "$dir/ca.key" \
  -set_serial "0x$(openssl rand -hex 16)" -days "$days" -sha256 -extfile "$tmp/ext.cnf" \
  -out "$tmp/cert.pem" 2>/dev/null
cat "$tmp/cert.pem" "$dir/ca.pem" > "$tmp/fullchain.pem"

# Atomic replacement: a running server never reads half a file.
install -m 0644 "$tmp/fullchain.pem" "$dir/fullchain.pem.new"
install -m 0640 "$tmp/privkey.pem" "$dir/privkey.pem.new"
if [ "$(id -u)" -eq 0 ] && getent group brickbreaker >/dev/null 2>&1; then
  chgrp brickbreaker "$dir/privkey.pem.new"
fi
mv -f "$dir/privkey.pem.new" "$dir/privkey.pem"
mv -f "$dir/fullchain.pem.new" "$dir/fullchain.pem"
chmod 644 "$dir/ca.pem"

abs=$(cd "$dir" && pwd)
cat <<MSG
Created in $abs:
  fullchain.pem  certificate chain    privkey.pem  private key
  ca.pem         trust this CA in your browser/OS to avoid certificate warnings
SANs: $san

Start the server with:
  brickbreaker -tls-cert $abs/fullchain.pem -tls-key $abs/privkey.pem -port 8443
or in the configuration file:
  tls:
    cert: $abs/fullchain.pem
    key: $abs/privkey.pem
A running server reloads the certificate on SIGHUP (systemctl reload brickbreaker).
MSG
