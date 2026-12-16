# pim plan

pim is an instant messenger for StudentOS in the spirit of AIM: a buddy list, away
messages, IM windows and chat rooms, built for a school. Two repos:

| Repo | What |
|---|---|
| [`seawolf-seno/pim`](https://github.com/seawolf-seno/pim) | The client. A fork of [timlittle/omamessenger](https://github.com/timlittle/omamessenger) (Omarchy plugin: QML UI + Go helper) with an XMPP connector, presence and buddy list, and a school build. |
| `seawolf-seno/pim-server` (this repo) | The school's XMPP server (Prosody): config, modules for class time and messaging rules, `pim-seed` for accounts and buddy lists, and the policy. |

## Decisions

- 2026-11-10 (seno): build on timlittle/omamessenger instead of from scratch; fork for the
  client, separate repo for the server.
- 2026-11-10 (seno): name **pim**, an homage to AIM.
- 2026-11-10 (seno): messaging rule is rooms plus logged 1:1 (`policy.md`).
- 2026-11-10 (seno): start with the AIM feel: buddy list, and away by default during
  class unless the teacher opens a class chat.
- 2026-11-10 (seno): student devices are the system of record through OmaLocker; pim is
  one more input to each student's Locker.
- 2026-11-10 (seno): the Locker gets messages with staff, teacher announcements and the
  student's own messages; never other students' words ("pim and OmaLocker").
- XMPP with Prosody: buddy lists (rosters), presence and away messages, rooms and a
  message archive are all standard, so the school owns an open protocol on its own server.
- Class time is enforced by the server (`mod_pim_classtime`), not the client.
- One schedule format for the school: OmaMastery's `schedule.toml`.

## Phases

1. **Server foundation** (this repo), in progress:
   - [x] Fictional school and schedule (`fixtures/school/`)
   - [x] `pim-seed`: checks the files; writes buddy-list groups, `school.json`, accounts
   - [x] `pim_schedule` (pure Lua, tested) and `mod_pim_classtime`: away during class,
         "Open class chat" / "Close class chat" for the teacher
   - [x] `pim-dev`: local Prosody as yourself, localhost only
   - [x] Run it against Prosody 13.0.7: buddy lists, away in class, class chat open and
         close, and status restored at the bell (`tests/live_classtime.py`)
   - [x] Class and activity rooms (`mod_pim_classroom`): made and kept in step with the
         school file, members-only, school names, no room PMs, "my rooms" list, students
         post during class only while class chat is open, open/close notices
         (`tests/live_rooms.py`, 11 checks)
2. **Client: XMPP connector** (pim fork, branch `xmpp-connector`): done 2026-11-10.
   `backend/internal/connector/xmpp`, passing the upstream conformance suite; roster,
   rooms (with the server-given school name), 1:1 messages with receipts, room echoes,
   refused posts marked failed. Live-tested against this repo's dev server.
3. **Client: the AIM feel** (pim branch `buddy-list`): buddy list done 2026-11-10: groups
   from the server, online first and Offline at the bottom, presence glyphs and away
   messages, Ctrl+B, Enter opens a chat; XMPP in the rail. Still to do: a command to set
   your own away message (the helper's `presence.set` exists); pim's own door
   sounds, not AOL's.
4. **Rules**: `mod_pim_policy` for 1:1 limits and hours, held notifications in class,
   test mode, the Report button, and an archive-reader access log.
5. **School build and pacos**: only the XMPP connector compiled in (no Telegram or
   WhatsApp, no GPL code), server address in `/etc/pim/`, packaged with no runtime
   download; pacos adds the package, its data folder to `student/writable`, and a key.
6. **pim and OmaLocker** (below).
7. **Pilot**: staff first; students after the policy is approved.

## pim and OmaLocker

The student's device is the system of record. pim writes a filtered export on the device;
OmaLocker turns it into notes, the way `omalocker import pacterminus` works:

1. pim writes `~/.local/share/pim/locker-export/` (format defined in the pim fork).
2. `omalocker import pim` (built in the omalocker repo; proposed there as
   `docs/pim.md`, not changed from here) writes notes inside its own block.
3. Notes are private by default: only the student and their own AI tools. They reach a
   parent, teacher or advisor view only if the student shares them.

What reaches the Locker (decided by seno, 2026-11-10):
- messages between the student and teachers or staff
- teacher announcements in class and activity rooms
- the student's own messages, in rooms and 1:1
- never other students' words, and never the other side of a student-to-student 1:1
  conversation, because they would become context for one student's AI about another

Open: Graphify over pim notes reverses OmaLocker's "Graphify only on curriculum files"
decision and needs seno's sign-off, plus the AI-on-student-data gate.

## Automatic sign-in on the school network

Decided with seno, 2026-11-19. Shared with IT as the doc "PacOS Chat and Network Sign-In
Plan" (https://claude.ai/artifact/UNo3wzZjhYHQS6f5VrNRKF). Each student has their own laptop,
so one certificate per laptop, made during PacTerminus onboarding, signs the student in to
the PacOS Wi-Fi (WPA-Enterprise, EAP-TLS) and to this server, with no chat password.

Onboarding, once per laptop: join a limited onboarding Wi-Fi that reaches only the signing
service; PacTerminus makes a key (kept in the TPM, as pacos already does for disk unlock);
the student signs in with their school Google account; a school signing service issues a
certificate for that login; pacos installs it. IT revokes a lost laptop's certificate, and
the Wi-Fi and this server both check the revocation list.

Phases (1 and 2 run side by side):

1. Teacher pilot. This server on a school machine on the PacOS network, with a DNS name.
   Accounts from the class list with random passwords; pacos installs pim, its helper, the
   school's certificate and each teacher's chat settings, and pim signs in without the
   form. Needs: pim reads a school settings file and adds the account itself; pacos keeps
   pim's data folder in student homes' writable list.
2. Prove certificate sign-in here: a test signing key, Prosody's community module
   `mod_auth_ccert` (untested on Prosody 13), and pim signing in by certificate (check that
   mellium supports SASL EXTERNAL). Done when two laptops message each other with no
   password.
3. Signing service (a new repo) with Google sign-in, the PacTerminus onboarding step, and
   RADIUS for the PacOS Wi-Fi.
4. Students: real class lists, `mod_pim_policy` (1:1 rules), the safety archive, after
   leadership approves the messaging policy.

Changes other repos need (to be made in their own sessions): pim (school settings file,
certificate sign-in), pacos (package pim and the helper, install the school certificate and
settings, writable data folder, Wi-Fi profile), PacTerminus (the key and certificate quest).

## Web client for computers without Omarchy

Decided with seno, 2026-12-07: students who don't have StudentOS yet (Macs first, and any
computer with a current browser) use pim from a web page this server serves. The pim
client stays the StudentOS app. Porting pim to macOS was set aside: its window runs inside
Omarchy's shell (Linux and Wayland only), so a Mac build would be a second app to package
and support.

**What it is.** [Converse.js](https://conversejs.org) (MPL-2.0), an XMPP web client,
served by Prosody's own `mod_http_files` with `mod_websocket` for the connection. Students
open the page, sign in with their login (no `@domain`) and password, and get the same
server: buddy lists by class, away during class, class and activity rooms. The rules are
already on the server, so the web page gets them with no extra work.

**Choices.**
- Our own page (`server/web/index.html`) rather than the community module
  `mod_conversejs`: that module loads Converse.js from its CDN by default, and a school page
  should load nothing from anywhere but the school server. Prosody's built-in modules do the
  rest.
- Converse.js is pinned: `server/web/converse.lock` names the release and its npm sha512.
  `bin/pim-web fetch` downloads it, refuses a mismatch, and unpacks only its `dist/` files.
  Nothing is committed from upstream, and nothing loads from a CDN.
- Settings, matching the server's rules: the school domain is locked (students type
  `rteague29`, not `rteague29@pim.test`) and so is the rooms domain; no account
  registration, contact requests or contact removal (buddy lists come from the school file);
  no room invitations (rooms are members-only from the school file); OMEMO off (1:1 chats
  are logged under the policy, so the client must not encrypt around the archive); the
  ad-hoc commands stay on, so a teacher can open and close class chat from the web.
- Shared Macs: chats are kept in the tab's session storage and cleared on sign-out, so
  nothing stays in the browser after the student signs out or closes the tab.
- HTTPS on port 5281 with the same certificate as XMPP. The dev page is
  `https://pim.test:5281/chat/`; the school server gets a real name and a public certificate
  (open decision 2).

**Steps.**
1. [x] `server/web/`: the page and the lock file; `bin/pim-web fetch` with tests.
2. [x] Dev server: `pim-dev up` fetches the client into `.dev/web` and turns on
       `http_files` and `websocket` on HTTPS, on the same addresses as XMPP.
3. [x] Check it here (2026-12-07, `make live-web`, 8 checks): two students sign in from
       headless Chromium, see their class groups and away in Biology, message each other,
       list only their own rooms, and sign-out clears the tab. Still to try by hand: a web
       student messaging a pim (Omarchy) student, and joining a room.
4. [ ] Check it from a Mac on the same network (`PIM_LISTEN`): the Mac trusts
       `.dev/certs/pim.test.crt` in Keychain Access and maps `pim.test` to the server's
       address in `/etc/hosts`. Fictional accounts only.
5. [ ] Test server on the school's internal network (decided with seno, 2026-12-07): an
       Ubuntu 24.04 server on a subnet only a few test devices reach, an internal DNS name,
       a self-signed certificate the devices trust, the fictional school with a random
       password per account. `deploy/ubuntu/install.sh`, checked in a container
       (`make ubuntu-check`); next, the real server.
6. [ ] School server: the page at the school's own address with a public certificate,
       once the server's home is decided (`docs/certificates.md`: what the self-signed
       test certificate means on each kind of device, and what the school server needs).
7. [x] Phones and tablets (2026-12-15): Converse already lays out for a phone (one column;
       a chat fills the screen, with a back arrow) and an iPad (list and chat side by
       side); text boxes are 16px, so iPhones don't zoom in. Added: the sign-in screen says
       pim (not Converse, no "XMPP Address"), and there's no "This is a trusted device"
       box: every device is treated as shared (`allow_user_trust_override: false`), so no
       login name or sign-in keys are kept after the tab, which matters for shared iPads
       and Chromebooks. Certificates now carry serverAuth, which Apple devices require.
       `make live-web` 20 checks, 4 of them at phone size (390 x 844, touch, an iPhone's
       user agent) in headless Chromium; screenshots at 360 x 740 and 820 x 1180 by hand.
       Not yet on a real phone, iPad or Chromebook: Safari's own engine isn't tested.

Status text (fixed 2026-12-15 in `server/web/pim.js`): Converse 14 shows a contact's away
icon but not their status text, and never learns its own rewritten presence (Prosody
doesn't send a presence back to the session that sent it, though RFC 6121 4.2.2 asks it
to). `mod_pim_classtime` now sends the rewritten presence back to the session, and the
plugin shows classmates' status text and "Others see you as away: In Biology · Block 2".
The page also sets `synchronize_availability: false`: otherwise a student signed in twice
would copy one device's "In Biology" into the other as their own status, and keep it after
the bell.

Not yet: rooms joined automatically (today a student opens them from "Query server" in
the group chats menu; the server could publish each student's rooms as bookmarks), the AIM look (Converse.js has its own themes; a pim theme can come later), sounds,
and sign-in by certificate (a browser can't use the laptop's TPM key the same way; students
on the web page use a password).

## Struggle wall

Started 2026-12-14 from OmaMastery's `docs/struggle-wall-pim.md` (its side is done).
No Prosody or community module does this (mod_firewall's FORWARD re-sends from the
server's address but can't check class membership or keep the limiter key in memory), so
it's our own component.

1. [x] `mod_pim_struggles` at `struggles.<domain>` (pure logic in
       `pim_struggles.lib.lua`, 9 tests): students of the class only, one line of at most
       500 characters, 5 per student per class per hour, forwarded to the teacher from the
       wall with `<struggle class at>`, a receipt to the student, disco#items lists the
       student's own classes. Dev config and the Ubuntu install (`--struggles-archive`).
       `tests/live_struggles.py`: 9 checks, with each archive setting.
2. [x] "Stuck?" in the web client (`server/web/pim.js`, loaded with an integrity hash;
       `bin/pim-web pin`): under the student's own status, students only (from the wall's
       class list), one box per class with "Your teacher won't see your name. For anything
       serious, message your teacher or counselor directly.", "Sent anonymously." on the
       server's receipt or the server's refusal text, nothing posted shown again, posts not
       copied to the student's other devices (carbons), the dialog removed on close.
       `make live-web` 16 checks (8 new), including the teacher's browser receiving the
       post with no login in the raw websocket frames. A teacher on the web page reads
       posts under Announcements ("struggles.pim.test", read-only: Converse treats a
       server address as headlines); OmaMastery gets them through step 3.
3. [x] Into OmaMastery on the teacher's computer: `bin/pim-struggles-bridge` (standard
       library Python, since Arch packages no slixmpp), a systemd user service signed in
       as the teacher. It never sends presence; once a minute it asks the teacher's
       archive for new posts from the wall and runs `omamastery struggles CLASS-ID
       --add - --at TIME` with the text on stdin. It remembers its place (no duplicates),
       holds posts for a class OmaMastery lacks and retries them, and waits when
       omamastery isn't installed. `tests/test_bridge.py` (14) and `tests/live_bridge.py`
       (7 checks, dev server, a throwaway OMAMASTERY_HOME, a transient systemd user
       unit). What the pim app should do later: `docs/pim-client-struggles.md`.

Posts reach OmaMastery only while they are in the teacher's archive: if the bridge is
off longer than the archive keeps messages (dev and test: 1 week), older posts are lost.
Retention is leadership's (below).

An offline teacher finds posts in their archive (MAM): there is no offline queue here
(mod_offline is off), so whatever takes posts into OmaMastery must read the archive.

## Decisions for leadership

Not ours to pick. The server is built so any answer works; each changes only what's said.

1. **Struggle posts and the safety archive.** (a) The student's own copy is archived with
   their account: the teacher still can't see who wrote a post, but an archive reader can
   find a student whose post raised a safety concern. (b) Nothing of the student's side is
   archived: anonymous to everyone, and a worrying post can only be answered in class or
   school-wide. Changes: `pim_struggles_archive = "sender"` or `"none"`
   (`install.sh --struggles-archive`), and what students and families are told. Until it
   is set the wall refuses posts.
2. **Where the school server runs and its address.** A school machine on the PacOS
   network, a school data center or a hosted server; its DNS name; and whether it's
   reachable from home (students' own phones) or only on school Wi-Fi. Changes: the
   `--domain`, the certificate (a public one for the real name, so phones and iPads trust
   it with no setup: `docs/certificates.md`), the web address students open, what must be
   open to the internet, and the time zone (the server's is the school's).
3. **How families are told.** Handbook, a letter, the consent form, or all three: that
   messages are archived, who can read them, and how the struggle wall works. No code
   changes; students wait for it.
4. **The safety archive's rules** (`policy.md`): retention (`archive_expires_after`;
   dev and test: 1 week), whether parents may request their child's messages, rights at
   18, and how a report reaches a mandated reporter.
5. **Class rooms outside class time**: open to students (today's default) or teacher-only
   (`pim_classroom_outside_class`), and quiet hours.
6. **Approving the policy and consent**, the gate for any real student.
7. **AI on real classes' struggle posts.** OmaMastery's morning summary uses an AI agent
   only for sample classes until `struggles_ai_real_classes = true` in the school-wide
   `/etc/omamastery/connect.toml` (posts that may be about safety never go to AI). Changes:
   whether students' words, without names, reach an AI agent; what students and families
   are told. pim and the bridge use no AI either way.

## Open decisions (seno and IT)

1. Chat sign-in: decided 2026-11-19 (see "Automatic sign-in on the school network"):
   pacos-installed passwords for the teacher pilot, then a certificate per laptop.
2. Where class lists come from for real: Blackbaud on the server, or OmaMastery.
3. Prosody itself logs "Authenticated as login@domain" when someone signs in (its own
   info-level line, not ours), which breaks "no names in logs". Options: log only warnings
   and errors to file on the school server, or filter that line. Struggle-wall lines never
   name anyone.
