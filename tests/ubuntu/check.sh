#!/bin/bash
# Runs inside a throwaway ubuntu:24.04 container (make ubuntu-check starts it,
# with the checkout mounted read-only at /src). Fictional data only.
#
# 1. The dev workflow: make test and pim-dev up, as an ordinary user.
# 2. The production install: deploy/ubuntu/install.sh (which starts Prosody
#    itself where there is no systemd), a sign-in with a generated password over TLS, the
#    web page, and a second install run that must keep every account.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
fail() { echo "FAIL $*" >&2; exit 1; }
pass() { echo "ok - $*"; }

apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl lua5.4 make openssl \
  python3 python3-slixmpp hostname >/dev/null

# The production install goes first: its package step installs Prosody, which
# the dev check then uses too.
cp -r /src /root/pim-server
rm -rf /root/pim-server/.dev /root/pim-server/build

echo "== production install"
ip=$(hostname -I | awk '{print $1}')
domain=chat.pim.internal
/root/pim-server/deploy/ubuntu/install.sh --domain "$domain" --listen "$ip" --subnet "$ip/32" \
  --struggles-archive none
pass "install.sh runs on Ubuntu 24.04"

grep -E "Activated service '(c2s|https)'" /var/log/prosody/prosody.log | sed 's/^.*info\t//' || true
grep -qE "Activated service 'c2s' on .*$ip" /var/log/prosody/prosody.log || fail "c2s isn't on $ip"
pass "Prosody listens on the test address"
if [[ -s /var/log/prosody/prosody.err ]]; then
  cat /var/log/prosody/prosody.err
  fail "Prosody logged errors"
fi
pass "no errors in Prosody's log"

crt=/etc/prosody/certs/$domain.crt
login=$(awk -F'\t' '$1 ~ /^rteague29@/ {print $1}' /root/pim-server-passwords.txt)
password=$(awk -F'\t' '$1 ~ /^rteague29@/ {print $2}' /root/pim-server-passwords.txt)
[[ -n $password ]] || fail "no generated password for rteague29"
[[ $(stat -c %a /root/pim-server-passwords.txt) == 600 ]] || fail "password file isn't 0600"
pass "each account has its own password, in a root-only file"

python3 -I - "$login" "$password" "$ip" "$crt" <<'EOF' || fail "sign-in with the generated password, or the struggle wall"
import asyncio, ssl, sys
import slixmpp
jid, password, ip, cert = sys.argv[1:]
c = slixmpp.ClientXMPP(jid, password)
c.ssl_context = ssl.create_default_context(cafile=cert)
c.register_plugin("xep_0030")
done = asyncio.get_event_loop().create_future()
async def started(_):
    # Buddy lists name accounts on this server's domain, not the fixture's pim.test.
    roster = await c.get_roster()
    domain = jid.split("@")[1]
    if "jmarchetti29@" + domain not in [str(j) for j in c.client_roster]:
        done.set_result(False)
        return
    # The struggle wall lists the student's own classes (Biology, English 10).
    items = await c.plugin["xep_0030"].get_items(jid="struggles." + jid.split("@")[1])
    done.set_result(len(items["disco_items"]["items"]) == 2)
c.add_event_handler("session_start", started)
c.add_event_handler("failed_auth", lambda _: done.set_result(False))
c.connect((ip, 5222))
ok = asyncio.get_event_loop().run_until_complete(asyncio.wait_for(done, 15))
c.disconnect()
sys.exit(0 if ok else 1)
EOF
pass "a fictional student signs in over TLS with their generated password, sees classmates on this domain and the struggle wall"

code=$(curl -sS --resolve "$domain:5281:$ip" --cacert "$crt" -o /dev/null -w "%{http_code}" \
  "https://$domain:5281/chat/")
[[ $code == 200 ]] || fail "web page returned $code"
curl -sS --resolve "$domain:5281:$ip" --cacert "$crt" "https://$domain:5281/chat/" |
  grep -q "const domain = \"$domain\";" || fail "web page doesn't name $domain"
pass "web page is served over HTTPS with the server's certificate"

before=$(sha256sum /root/pim-server-passwords.txt)
/root/pim-server/deploy/ubuntu/install.sh --domain "$domain" --listen "$ip" --subnet "$ip/32" \
  --struggles-archive none >/dev/null
[[ $(sha256sum /root/pim-server-passwords.txt) == "$before" ]] || fail "a second install changed passwords"
pass "running the install again keeps accounts and passwords"
prosodyctl stop --force >/dev/null

echo "== dev workflow"
useradd -m dev
cp -r /src /home/dev/pim-server
rm -rf /home/dev/pim-server/.dev /home/dev/pim-server/build
chown -R dev: /home/dev/pim-server
cd /home/dev/pim-server
runuser -u dev -- make test >/tmp/make-test.out 2>&1 || { cat /tmp/make-test.out; fail "make test"; }
pass "make test"
runuser -u dev -- env PIM_FAKE_NOW="2026-11-09 10:00" bin/pim-dev up >/dev/null
crt=.dev/certs/pim.test.crt
[[ $(curl -sS --resolve pim.test:5281:127.0.0.1 --cacert $crt -o /dev/null -w "%{http_code}" \
  https://pim.test:5281/chat/) == 200 ]] || fail "dev web page"
pass "pim-dev up serves the dev server and web page"
runuser -u dev -- bin/pim-dev down >/dev/null

echo "all checks passed"
