# pim-server

The school server for [pim](https://github.com/seawolf-seno/pim), an instant messenger
for StudentOS in the spirit of AIM: buddy lists by class, away messages, IM and chat
rooms. It's [Prosody](https://prosody.im) (XMPP) plus a few school modules.

- **Buddy lists from the school:** every class, activity and the staff are a group on
  everyone's list (`pim-seed` writes Prosody's `groups.txt`).
- **Away during class:** while a class is in session, its students and teacher show
  away with "In Biology · Block 2". The teacher can open a class chat for the period.
  Enforced by the server (`server/modules/mod_pim_classtime.lua`).
- **Class and activity rooms:** one per class and activity, kept in step with the school
  file. During class only the teacher posts until they open class chat
  (`server/modules/mod_pim_classroom.lua`).
- **Struggle wall:** a student posts what they're stuck on to `struggles.<domain>`; the
  class's teacher gets it with no sender (for OmaMastery's Struggles tab). Students of
  the class only, 5 posts per class per hour (`server/modules/mod_pim_struggles.lua`).
- **Into OmaMastery:** `bin/pim-struggles-bridge` runs on the teacher's computer as a
  systemd user service and adds each post to OmaMastery's Struggles tab (see below).
- **Policy:** rooms plus logged 1:1, see [docs/policy.md](docs/policy.md) (draft).
- **Plan:** [docs/plan.md](docs/plan.md).

Fictional data only in this repo. No real student uses pim until leadership approves
the policy.

## Try it locally

Needs `prosody` (Arch: `sudo pacman -S prosody`; Ubuntu: Prosody 13 from Prosody's own packages, see [deploy/ubuntu/README.md](deploy/ubuntu/README.md)). It runs as you, on 127.0.0.1 only, with its
data in `.dev/`; the system service isn't used.

```sh
bin/pim-dev up      # seed the fictional school, create accounts, start Prosody
bin/pim-dev log     # follow the log
bin/pim-dev down
bin/pim-dev reset   # delete .dev/
```

Class time follows the server's clock. To try it outside school hours, pin the clock
(dev only; it keeps running from there, so periods still end):

```sh
PIM_FAKE_NOW="2026-11-09 10:00" bin/pim-dev up   # Monday, Biology in session
```

To let a second computer on the network connect, listen on this computer's address too
(`ip -4 addr` shows it), and open the port in the firewall (Omarchy turns ufw on):

```sh
PIM_LISTEN=192.168.1.20 bin/pim-dev up     # or 0.0.0.0 for every address
sudo ufw allow from 192.168.0.0/16 to any port 5222 proto tcp
```

The other computer sets the server to that address and trusts a copy of
`.dev/certs/pim.test.crt`. Anyone who can reach the port can sign in with the dev password,
so do this on a network you trust, not school or public Wi-Fi.

Sign in from any XMPP client as, for example, `rteague29@pim.test` (password `pim-dev`,
server `127.0.0.1`, port 5222). The dev server requires TLS, like the school server,
with a self-signed certificate `pim-dev` makes: trust `.dev/certs/pim.test.crt`. People and classes are in
`fixtures/school/school.toml`; times in `fixtures/school/schedule.toml` (OmaMastery's format).

## Web client (for computers without StudentOS)

Students on a Mac, or any computer with a current browser, use pim from a web page the
server serves: [Converse.js](https://conversejs.org) with the school's rules (login only,
no contact requests or registration, no OMEMO, chats cleared on sign-out). Why and what's
next: "Web client" in [docs/plan.md](docs/plan.md).

`bin/pim-dev up` fetches it (`bin/pim-web fetch`: the release pinned in
`server/web/converse.lock`, refused unless its sha512 matches) and serves it at
**https://pim.test:5281/chat/**. Sign in as `rteague29`, password `pim-dev`.

pim's own plugin, `server/web/pim.js`, adds: classmates' status text ("In Biology ·
Block 2"), "Others see you as away: ..." under your own status, and **Stuck?** for the
struggle wall (one box per class; students only). The page loads it with an integrity
hash, so the browser refuses any other copy: after changing `pim.js`, run
`bin/pim-web pin` (`pim-web fetch` refuses an unpinned plugin).

A browser on another computer needs two things, both for the dev server only:

1. `pim.test` pointing at the server: add `192.168.1.20 pim.test rooms.pim.test` to
   `/etc/hosts` (on a Mac: `sudo nano /etc/hosts`).
2. The dev certificate trusted: copy `.dev/certs/pim.test.crt` over, then on a Mac open it
   in Keychain Access and set it to Always Trust; in Chromium on Linux, import it under
   Settings → Privacy and security → Security → Manage certificates.

Start the server with `PIM_LISTEN` as above and open port 5281 as well as 5222:

```sh
sudo ufw allow from 192.168.0.0/16 to any port 5281 proto tcp
```

The school server will have a real name and a public certificate, so students won't need
either step. What a self-signed certificate means on iPads, phones and Chromebooks, and
how to trust it on a test device: [docs/certificates.md](docs/certificates.md).

The page works at phone and tablet sizes (Converse's own layout, checked in headless
Chromium at 390 x 844 in `make live-web`). Every device is treated as shared: no
"trusted device" box, and nothing is kept after the tab.

## Struggle wall into OmaMastery (teacher's computer)

Until the pim app does it (`docs/pim-client-struggles.md`), a small service on the
teacher's computer hands each post to OmaMastery. Standard library Python only:

```sh
bin/pim-struggles-bridge setup --domain chat.example.internal --login okafor \
    --ca /path/to/server.crt          # asks for the teacher's pim password
systemctl --user daemon-reload && systemctl --user enable --now pim-struggles-bridge
journalctl --user -u pim-struggles-bridge   # counts and class ids only
```

OmaMastery finds the class by folder name or by `pim = "CLASS-ID"` in its `class.toml`
(the class ids are in the school file). A post for a class it doesn't have yet is held
and added once it does.

## The school file and schedule

```sh
bin/pim-seed build --school school.toml --schedule schedule.toml --out DIR
```

Checks both files (logins follow pacos: ending in a graduation year means student;
teachers must be staff) and writes `groups.txt`, `school.json` and `accounts.txt` to
`DIR`, readable only by you. It refuses a school file not marked `fictional = true`
unless `--real`, and refuses `--real` inside a git repository. It prints counts, never names.

## Tests

```sh
make test   # pim-seed (Python), class schedule, room and struggle-wall rules (Lua 5.4)
```

`tests/live_classtime.py`, `tests/live_rooms.py`, `tests/live_struggles.py` and
`tests/live_bridge.py` (needs `omamastery`; uses a throwaway OMAMASTERY_HOME) sign in
fictional students and teachers against the dev server (pinned as above, freshly started)
and check buddy-list groups, away in class, class chat, the rooms' rules and the struggle
wall (run `live_struggles.py` once per `PIM_STRUGGLES_ARCHIVE` setting). They need `slixmpp` (see the
files' docstrings). `make live-web` (`tests/live_web.mjs`) signs two students in to the
web client in headless Chromium and checks buddy lists, away in class, a message each way,
the room list and sign-out; it needs `chromium` and Node 22 or later, and changes nothing
on the computer (Chromium trusts only the dev certificate, and only for that run).
