# pim test server on Ubuntu

For a test on an internal network: an Ubuntu 24.04 LTS server, a few test devices on a
subnet only they can reach, the **fictional school** (no real student uses pim until
leadership approves the policy), a self-signed certificate the test devices trust, and an
internal DNS name for the server.

## Before you start

- Ubuntu 24.04 LTS with sudo, `git`, and internet access for packages (Prosody's package
  source and Converse.js from npm).
- An internal DNS name for the server, such as `chat.example.internal`. It is also the chat
  domain: logins look like `rteague29@chat.example.internal`.
- The server's IPv4 address on the test subnet, and the subnet itself (such as
  `10.20.30.5` in `10.20.30.0/24`).
- ufw on, with SSH allowed, if you want ports 5222 and 5281 limited to the subnet
  (`sudo ufw allow OpenSSH && sudo ufw enable`). The install adds its rules only when ufw
  is on; it never turns ufw on itself.

## Install

```sh
git clone https://github.com/seawolf-seno/pim-server.git
cd pim-server
sudo deploy/ubuntu/install.sh --domain chat.example.internal \
     --listen 10.20.30.5 --subnet 10.20.30.0/24 --struggles-archive none
```

It installs Prosody 13 from Prosody's own packages (Ubuntu's own is the older 0.12) and
then:

| What | Where |
|---|---|
| School modules, `pim-seed`, `pim-web`, the web page | `/opt/pim-server` |
| The fictional school and schedule (copied once; edits kept) | `/etc/pim-server/school/` |
| Buddy-list groups, `school.json`, the web client | `/var/lib/pim-server/` |
| Prosody settings (the original kept as `prosody.cfg.lua.before-pim`) | `/etc/prosody/prosody.cfg.lua` |
| Self-signed certificate for the domain and `rooms.` the domain | `/etc/prosody/certs/<domain>.crt` |
| One random password per fictional account | `/root/pim-server-passwords.txt` (root only) |

Prosody listens on the given address and 127.0.0.1 only. To update after `git pull`, run
the same command again: accounts, passwords, messages and the certificate are kept.

## Test devices

Copy `/etc/prosody/certs/<domain>.crt` to each device (it's public; the key stays on the
server), and give each tester a login and its password from
`/root/pim-server-passwords.txt`.

- **Omarchy, pim app:** Add an account → XMPP. Address `login@<domain>`, the password,
  and **Certificate file** the full path to the copied `.crt`. Leave Server empty: the
  internal DNS name finds it.
- **Mac, web page:** open the `.crt` in Keychain Access (System keychain), open it, and
  under Trust set "When using this certificate" to Always Trust. Then open
  `https://<domain>:5281/chat/` and sign in with the login only (no `@domain`).
- **Other browsers:** trust the `.crt` the way the system or browser does, then the same
  page.

## Check it

```sh
sudo systemctl status prosody
sudo tail -f /var/log/prosody/prosody.log    # IDs and states only, never message text
sudo prosodyctl check                         # settings, certificates, DNS
```

Everything here was checked in an Ubuntu 24.04 container (`make ubuntu-check`), which has
no systemd, no ufw and no real network; the first run on a real server is the test of
those parts.

## Remove it

```sh
sudo systemctl stop prosody
sudo apt purge prosody                 # add --autoremove if nothing else needs its libraries
sudo rm -rf /opt/pim-server /etc/pim-server /var/lib/pim-server /var/lib/prosody \
            /etc/prosody /root/pim-server-passwords.txt
sudo ufw status numbered               # then: sudo ufw delete <n> for the two "pim" rules
```
