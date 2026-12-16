#!/bin/bash
# install.sh: set up (or update) a pim test server on Ubuntu 24.04 LTS, from a
# checkout of pim-server. Run it again after pulling to update; it keeps
# accounts, passwords, messages and the certificate.
#
#   sudo deploy/ubuntu/install.sh --domain chat.example.internal \
#        --listen 10.20.30.5 --subnet 10.20.30.0/24 --struggles-archive none
#
#   --domain   the server's internal DNS name; also the chat domain, so logins
#              are name@DOMAIN and the web page is https://DOMAIN:5281/chat/
#   --listen   this server's IPv4 address on the test network
#   --subnet   the test network (CIDR) allowed through ufw to ports 5222 and 5281
#   --struggles-archive none|sender
#              whether a student's own copy of a struggle-wall post is kept in
#              the safety archive ("sender") or not at all ("none"). For the
#              school server this is leadership's call (docs/plan.md); for a
#              fictional test server either works.
#
# Installs Prosody 13 from Prosody's own package source, the school modules and
# web client into /opt/pim-server, the fictional school into /etc/pim-server,
# and its outputs into /var/lib/pim-server. Every fictional account gets its own
# random password, listed in /root/pim-server-passwords.txt (root only).
# Fictional school only: no real student uses pim until leadership approves the
# policy (docs/policy.md).
set -euo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd)
app=/opt/pim-server
etc=/etc/pim-server
state=/var/lib/pim-server
passwords=/root/pim-server-passwords.txt
domain='' listen='' subnet='' struggles_archive=''

die() { echo "install: $*" >&2; exit 1; }
step() { echo "== $*"; }

usage() {
  sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case $1 in
      --domain) domain=${2:-}; shift 2 ;;
      --listen) listen=${2:-}; shift 2 ;;
      --subnet) subnet=${2:-}; shift 2 ;;
      --struggles-archive) struggles_archive=${2:-}; shift 2 ;;
      *) usage ;;
    esac
  done
  [[ -n $domain && -n $listen && -n $subnet && -n $struggles_archive ]] || usage
  [[ $struggles_archive == none || $struggles_archive == sender ]] ||
    die "--struggles-archive must be none or sender"
  [[ $domain =~ ^[a-z0-9]([a-z0-9-]{0,62}\.)+[a-z]{2,63}$ ]] ||
    die "--domain must be a lowercase DNS name such as chat.example.internal"
  python3 -I -c 'import ipaddress, sys
a = ipaddress.IPv4Address(sys.argv[1]); n = ipaddress.IPv4Network(sys.argv[2])
sys.exit(0 if a in n and not a.is_unspecified else 1)' "$listen" "$subnet" 2>/dev/null ||
    die "--listen must be this server's IPv4 address, inside --subnet (a CIDR such as 10.20.30.0/24)"
}

check_system() {
  [[ $(id -u) -eq 0 ]] || die "run with sudo"
  # shellcheck source=/dev/null
  . /etc/os-release
  [[ $ID == ubuntu ]] || die "this script is for Ubuntu (found $ID)"
  [[ $VERSION_CODENAME == noble ]] ||
    echo "install: tested on Ubuntu 24.04 (noble); this is $VERSION_CODENAME, continuing" >&2
}

install_packages() {
  step "Packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends ca-certificates curl openssl python3 >/dev/null
  local key=/usr/share/keyrings/prosody-debian-packages.key
  [[ -f $key ]] || curl -fsSL https://prosody.im/files/prosody-debian-packages.key -o "$key"
  echo "deb [signed-by=$key] https://packages.prosody.im/debian $VERSION_CODENAME main" \
    >/etc/apt/sources.list.d/prosody.list
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends prosody lua-unbound >/dev/null
  local version
  version=$(dpkg-query -W -f '${Version}' prosody)
  [[ $version == 13.* ]] || die "expected Prosody 13 from packages.prosody.im, got $version"
  echo "Prosody $version"
}

# The parts of the repo the server runs: modules, pim-seed, pim-web, the web page.
install_app() {
  step "pim-server files in $app"
  rm -rf "$app.new"
  install -d -m 755 "$app.new/bin" "$app.new/server"
  install -m 755 "$repo/bin/pim-seed" "$repo/bin/pim-web" "$app.new/bin/"
  cp -r "$repo/server/modules" "$repo/server/web" "$app.new/server/"
  chmod -R u=rwX,go=rX "$app.new"
  rm -rf "$app.old"
  [[ -d $app ]] && mv "$app" "$app.old"
  mv "$app.new" "$app"
  rm -rf "$app.old"
}

# The fictional school, copied once so a later edit on the server is kept.
seed_school() {
  step "School file and buddy lists"
  install -d -m 755 "$etc/school"
  for f in school.toml schedule.toml; do
    [[ -f $etc/school/$f ]] || install -m 644 "$repo/fixtures/school/$f" "$etc/school/$f"
  done
  install -d -m 750 -o prosody -g prosody "$state"
  rm -rf "$state/seed"
  python3 -I "$app/bin/pim-seed" build --school "$etc/school/school.toml" \
    --schedule "$etc/school/schedule.toml" --out "$state/seed" --domain "$domain"
  chown -R prosody:prosody "$state/seed"
}

fetch_web() {
  step "Web client"
  python3 -I "$app/bin/pim-web" fetch --out "$state/web" --domain "$domain"
  chown -R prosody:prosody "$state/web"
}

# A self-signed certificate for the domain and its rooms, made once. Devices on
# the test network trust this file.
make_certificate() {
  step "Certificate"
  local crt=/etc/prosody/certs/$domain.crt key=/etc/prosody/certs/$domain.key
  # iPads, iPhones and Macs refuse a TLS certificate without serverAuth in its
  # key usage, or valid for more than 825 days, even after it's trusted. One made
  # before serverAuth was added is made again (devices then trust the new file).
  if [[ ! -f $crt ]] || ! openssl x509 -in "$crt" -noout -ext extendedKeyUsage 2>/dev/null |
      grep -q "TLS Web Server Authentication"; then
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 825 \
      -subj "/CN=$domain" -addext "subjectAltName=DNS:$domain,DNS:rooms.$domain" \
      -addext "basicConstraints=critical,CA:TRUE" -addext "extendedKeyUsage=serverAuth" \
      -keyout "$key" -out "$crt" 2>/dev/null
  fi
  chown root:prosody "$crt" "$key"
  chmod 644 "$crt"
  chmod 640 "$key"
  echo "$crt"
}

write_config() {
  step "Prosody settings"
  local cfg=/etc/prosody/prosody.cfg.lua
  [[ -f $cfg.before-pim ]] || cp "$cfg" "$cfg.before-pim"
  sed -e "s|@DOMAIN@|$domain|g" -e "s|@LISTEN@|$listen|g" -e "s|@MODULES@|$app/server/modules|g" \
    -e "s|@WEB@|$state/web|g" -e "s|@SEED@|$state/seed|g" \
    -e "s|@STRUGGLES_ARCHIVE@|$struggles_archive|g" \
    "$repo/deploy/ubuntu/prosody.cfg.lua.in" >"$cfg.new"
  chown root:prosody "$cfg.new"
  chmod 640 "$cfg.new"
  mv "$cfg.new" "$cfg"
  prosodyctl check config >/dev/null || { prosodyctl check config; die "Prosody settings didn't pass its check"; }
}

# A random password that is easy to read out and type: three groups of four.
new_password() {
  python3 -I -c 'import secrets
a = "abcdefghjkmnpqrstuvwxyz23456789"
print("-".join("".join(secrets.choice(a) for _ in range(4)) for _ in range(3)))'
}

# Creates any fictional account that doesn't exist yet, with its own password.
# Passwords go to the root-only file, never to the screen or the command line.
create_accounts() {
  step "Accounts"
  local accounts=/var/lib/prosody/${domain//./%2e}/accounts made=0 login password
  (umask 077 && touch "$passwords")
  while read -r login; do
    [[ -n $login ]] || continue
    [[ -f $accounts/$login.dat ]] && continue
    password=$(new_password)
    printf '%s\n%s\n' "$password" "$password" | prosodyctl adduser "$login@$domain" >/dev/null ||
      die "couldn't create an account (is Prosody running? see /var/log/prosody/prosody.err)"
    printf '%s@%s\t%s\n' "$login" "$domain" "$password" >>"$passwords"
    made=$((made + 1))
  done <"$state/seed/accounts.txt"
  echo "$made new accounts; passwords in $passwords"
}

open_firewall() {
  step "Firewall"
  if ! command -v ufw >/dev/null || ! ufw status | grep -q "Status: active"; then
    echo "ufw isn't active: Prosody listens only on $listen and 127.0.0.1, but any network"
    echo "that reaches $listen can connect. Turn ufw on (allow SSH first) to limit it to $subnet."
    return
  fi
  for port in 5222 5281; do
    ufw allow from "$subnet" to any port "$port" proto tcp comment "pim" >/dev/null
  done
  echo "ports 5222 and 5281 open to $subnet"
}

# Accounts are created through the running server (Prosody 13's adduser), so
# this comes before create_accounts. Without systemd (a container) Prosody
# runs as its own daemon instead.
start_prosody() {
  step "Prosody service"
  local running=(prosodyctl status)
  if [[ -d /run/systemd/system ]]; then
    systemctl enable prosody >/dev/null 2>&1
    systemctl restart prosody
    running=(systemctl is-active --quiet prosody)
  else
    install -d -m 750 -o prosody -g prosody /run/prosody
    # A packaged Prosody refuses start and stop without --force, pointing at the
    # init system; there is none here, so prosodyctl is the service manager.
    prosodyctl stop --force >/dev/null 2>&1 || true
    prosodyctl start --force
  fi
  for _ in $(seq 50); do
    "${running[@]}" >/dev/null 2>&1 && break
    sleep 0.2
  done
  "${running[@]}" >/dev/null 2>&1 ||
    die "Prosody didn't start: see /var/log/prosody/prosody.err (or journalctl -u prosody)"
  # adduser talks to the server's admin socket, which opens just after start.
  for _ in $(seq 50); do
    prosodyctl shell 'server:version()' >/dev/null 2>&1 && break
    sleep 0.2
  done
  echo "running"
}

main() {
  parse_args "$@"
  check_system
  install_packages
  install_app
  seed_school
  fetch_web
  make_certificate
  write_config
  start_prosody
  create_accounts
  open_firewall
  echo
  echo "pim test server for $domain on $listen"
  echo "  pim (Omarchy): XMPP account, address login@$domain, certificate file: a copy of"
  echo "                 /etc/prosody/certs/$domain.crt"
  echo "  web:           https://$domain:5281/chat/ (the device trusts the same certificate)"
  echo "  struggle wall: struggles.$domain (students' copies archived: $struggles_archive)"
  echo "  passwords:     $passwords"
}

main "$@"
