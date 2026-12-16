# pim-server

The XMPP (Prosody) server for pim, the school messenger. Part of the school dev platform
initiative (see `~/.claude/CLAUDE.md`). Fizzy: PacOS board, card #51. Client: `../pim` (fork of
timlittle/omamessenger).
Siblings: `../pacos`, `../omalocker`, `../omamastery`, `../omaclass`.

- **Rules live on the server.** Anything a student must not get around (class time,
  who can message whom, test mode) is a Prosody module here, never client-only.
- **Fictional data only** in this repo, fixtures and tests. Real school files stay on the
  server; `pim-seed --real` refuses to write inside a git repo.
- **No names or message text in logs or command output.** Counts only.
- Pure logic goes in `server/modules/*.lib.lua` with no Prosody dependencies, tested with
  plain `lua5.4` (`tests/`). Modules (`mod_*.lua`) are thin glue.
- One schedule format: OmaMastery's `schedule.toml`.
- Scope: work only in this repo. Changes pim, pacos or omalocker need go in a doc here
  (or in that repo's own session), not edits to those repos.
- `make test` before work is done.

## Status
- 2026-11-10: repo created. `pim-seed` (13 tests), `pim_schedule` (8 tests),
  `mod_pim_classtime` (away during class; Open/Close class chat ad-hoc commands),
  `pim-dev` and the dev Prosody config. Policy and plan drafted (`docs/`).
  `mod_pim_classtime` and `pim-dev` are **not yet run against a real Prosody**: prosody
  isn't installed on seno's machine yet.
- 2026-11-10: Locker scope decided (messages with staff, teacher announcements, own messages; never other students' words): docs/plan.md.
- 2026-11-10: verified live on Prosody 13.0.7 (seno's machine): `tests/live_classtime.py`
  7 checks pass (groups, away in class, teacher teaching, others untouched, open/close
  class chat, students can't open it); status restored at the bell (pinned 10:59, back to
  the student's own status at 11:00). `PIM_FAKE_NOW` pins the clock for tests and demos.
  Gotchas: Prosody 13 has no `prosodyctl user list` (pim-dev checks account files);
  `prosody --version` starts a server with the system config; the lua-unbound warning is
  harmless (no s2s); slixmpp needs `unencrypted_scram` on localhost and reports away as
  `presence_away`, not `presence_available`.
- 2026-11-10: class and activity rooms: `mod_pim_classroom` (MUC component) makes one room
  per class/activity, syncs owners/members with school.json on start and config reload
  (verified: a dropped student loses the affiliation), members-only, unlisted, school-name
  nicks, no room PMs, users can't create rooms, disco#items on the service = "my rooms".
  During class students post only while class chat is open; open/close notices via the
  `pim-class-chat` global event from mod_pim_classtime. Shared libs: `pim_school`,
  `pim_clock`, `pim_rooms` (6 tests). `tests/live_rooms.py` 11 checks pass;
  `tests/live_common.py` holds the shared test client.
  Gotchas: Prosody's own MUC join errors don't echo `<x xmlns=muc/>`, so slixmpp's
  join_muc_wait times out on them (our refusals echo it; the test watches presence
  instead). Use `module:on_ready()` for work that needs the server up.
- 2026-11-10: dev server requires TLS (self-signed cert for pim.test and rooms.pim.test made
  by pim-dev in .dev/certs; clients trust that file). Needed because mellium (pim's XMPP
  library) won't do SASL on an insecure stream, and the dev server should match the school
  one. Gotcha: Prosody doesn't autoload `tls`; without it in modules_enabled it offers no
  STARTTLS and closes with "No stream features to offer on insecure session".
- 2026-11-10: rooms now rename a joining occupant to their school name (status 210) instead
  of refusing other nicknames, so clients need not know the name.
- 2026-11-10: `../pim` XMPP connector done (branch xmpp-connector, commit 20439c7), live-tested
  against this dev server: `PIM_CA=$PWD/.dev/certs/pim.test.crt go test -tags xmpplive -run Live
  ./backend/internal/connector/xmpp/` from `../pim`, with the server pinned to Monday 10:00.
- 2026-11-10: `../pim` buddy list done (branch buddy-list, commit 7253b2e, stacked on
  xmpp-connector): roster groups + presence from this server shown AIM style; Ctrl+B.
- 2026-11-19: `PIM_LISTEN=<IPv4>` (or `0.0.0.0`) makes the dev server listen beyond
  127.0.0.1, so a second computer can connect. Verified on seno's machine: TLS from the LAN
  address checks out against pim.test.crt, and `../pim`'s live XMPP test passes with the
  server set to the LAN address. Not yet tried from a second computer (ufw needs port 5222
  open). pim's sign-in form is on its branch `xmpp-sign-in`.
- 2026-11-19: first message between two computers: seno's laptop ran `PIM_LISTEN` dev server
  (clock pinned Monday 10:00) and pim as rteague29; a second Omarchy computer on the same
  Wi-Fi ran pim (branch `xmpp-sign-in`) as jmarchetti29 and sent a message that arrived.
  Fictional accounts only. Gotchas: ufw needs port 5222 open on the server computer; no sshd
  there, so the certificate was copied with LocalSend.
- 2026-12-07: web client for computers without StudentOS (branch `web-client`; plan in
  docs/plan.md "Web client"): Converse.js 14.0.1, pinned by sha512 in
  `server/web/converse.lock` and fetched by `bin/pim-web` (13 unit tests), served by
  Prosody's `http_files` + `websocket` at https://pim.test:5281/chat/. `make live-web`:
  8 checks pass in headless Chromium on the dev server (fictional accounts). **Not yet tried
  from a Mac**, nor web-to-pim messaging by hand. Gotchas: Converse 14 is an ES module
  (`type="module"`); after sign-out it leaves a blank page, so the page reloads on `logout`;
  with `locked_muc_domain` the room list loads itself; `localStorage` keeps only the last
  login name.
- 2026-12-07: Ubuntu 24.04 test-server install (`deploy/ubuntu/install.sh`, README there):
  Prosody 13 from packages.prosody.im, `--domain` (internal DNS name), `--listen`,
  `--subnet` (ufw rules only if ufw is on), self-signed cert, fictional school with one
  random password per account in `/root/pim-server-passwords.txt`. `make ubuntu-check`
  (Docker; `DOCKER="sudo docker"` on seno's laptop) passes in an ubuntu:24.04 container on
  Prosody 13.0.8: install, sign-in with a generated password, web page, re-run keeps
  accounts, and the dev workflow. **Not yet run on a real server**: systemd and ufw are
  untested. Gotchas: Prosody 13's `adduser` needs the server running (admin socket);
  packaged `prosodyctl start` refuses without `--force` when there's no systemd.
- 2026-12-14: before merging `web-client`: `make test` (26 + 14) and the live tests pass on
  the dev server (fictional accounts): classtime 7, rooms 11, `make live-web` 8, including the
  first run after a fresh start (6 of 6). Fixed: `pim-dev down` now waits for Prosody to exit
  (an `up` straight after used to say "Already running" and quit); live-web check 3 now
  checks a classmate shows away instead of the student's own status line, which raced on a
  fresh server. Found: Converse 14 shows contacts' away icon but **not their status text**
  ("In Biology · Block 2"), and a student's own line can say "I am online" while others see
  them away. To fix in the pim plugin (step 3).
- 2026-12-14: `make ubuntu-check` passes again (seno ran it); `web-client` merged into main
  (fast-forward) and both pushed. Still only on the dev server and in a container.
- 2026-12-14: struggle wall on the server (branch `struggle-wall`): `mod_pim_struggles` at
  `struggles.<domain>`, `pim_struggles.lib.lua` (9 tests), dev config, Ubuntu install
  (`--struggles-archive none|sender`, required). `tests/live_struggles.py` 9 checks pass on
  the dev server with fictional accounts, once per archive setting. "Decisions for
  leadership" list started in docs/plan.md. No client posts yet (step 3). Gotchas: mod_mam never archives messages sent to a
  bare host JID (`pre-message/host`), so "sender" stores the student's copy itself; slixmpp
  raises no `message` event for a bodyless message (use an `in` filter) and doesn't know
  RFC 6120's `policy-violation`; a test run that dies leaves a smacks-hibernated session
  that later passes stanzas on to the next session.
- 2026-12-15: `make ubuntu-check` passes (seno ran it) with the struggle wall, after fixing an
  older install bug it exposed: install.sh seeded the fixture's `pim.test` into school.json
  and groups.txt, so on an installed server buddy lists and rooms named the wrong domain.
  `pim-seed build --domain` now overrides it; the check now looks for a classmate on the
  server's domain. `struggle-wall` merged into main. Still dev server and container only,
  fictional accounts.
- 2026-12-15: "Stuck?" and status text in the web client (branch `web-stuck`):
  `server/web/pim.js`, a Converse plugin loaded with an integrity hash (`bin/pim-web pin`;
  fetch refuses a mismatch). `mod_pim_classtime` now sends a rewritten presence back to the
  session that sent it (RFC 6121 4.2.2; Prosody skips it), so the page shows "Others see
  you as away: In Biology · Block 2"; classmates' status text shows too. The page sets
  `synchronize_availability: false`. `make live-web` 16 checks pass in headless Chromium on
  the dev server, fictional accounts only; seen by hand: the limit message on the 6th post
  and the status lines clearing at the bell. Not yet on a phone, Mac or the test server.
  Gotchas: Converse's root has z-index 1031, so a fixed button outside it is hidden (ours
  sits under the profile instead); Converse's `synchronize_availability` defaults to true
  and would have copied the server's class status into a second device's own status;
  Converse lists messages from a server address (the wall) under Announcements, read-only,
  so a teacher on the web can read posts there; websocket frames use single-quoted
  attributes.
- 2026-12-15: `make ubuntu-check` passes with the web plugin (seno ran it as
  `sudo make ubuntu-check`: one fingerprint prompt; `sudo -v && make ... DOCKER="sudo docker"`
  fails because the inner sudo has no terminal). `web-stuck` merged into main.
- 2026-12-15: struggle wall into OmaMastery (branch `struggles-bridge`):
  `bin/pim-struggles-bridge` (setup/run/once), standard library only (STARTTLS,
  SCRAM-SHA-1, bind, MAM), a systemd user service; never sends presence, polls the
  teacher's archive each minute, `omamastery struggles ... --add -` with text on stdin.
  `tests/test_bridge.py` 14 tests; `tests/live_bridge.py` 7 checks pass on the dev server
  with fictional accounts and a throwaway OMAMASTERY_HOME (the real omamastery 0.3.2), in a
  transient `systemd-run --user` unit; seen by hand: 75 s idle and a server restart, then
  posts still arrive. Not installed as a real service on seno's machine. pim's later job:
  docs/pim-client-struggles.md. Gotchas: slixmpp isn't packaged for Arch (AUR only); no
  presence means no live messages, so the bridge polls MAM; OmaMastery's `add` doesn't
  dedupe; the wall's 5-an-hour limit makes back-to-back live runs fail unless the module is
  reloaded first.
- 2026-12-15: `make ubuntu-check` passes with the bridge's unit tests in `make test` (seno
  ran it); `struggles-bridge` merged into main.
- 2026-12-15: phones and tablets (branch `web-phones`): sign-in says pim, no
  trusted-device box (`allow_user_trust_override: false`: nothing kept after the tab,
  for shared iPads and Chromebooks); certificates (pim-dev and install.sh) now carry
  serverAuth, which Apple requires even for a trusted certificate, and an older one is
  made again. `make live-web` 20 checks (4 at phone size, 390 x 844 with touch) pass in
  headless Chromium on the dev server, fictional accounts; 7 fresh-start runs in a row
  passed after one unexplained failure whose output wasn't kept. Screenshots at 360 x 740
  and 820 x 1180 by hand. docs/certificates.md: self-signed on each kind of device, and
  what the school server needs. **Not yet on a real phone, iPad or Chromebook** (Safari's
  engine untested). Gotchas: Converse's "trusted" is set from the login form's checkbox,
  so hiding it makes every device untrusted; Converse already sets 16px text boxes.
- 2026-12-15: `make ubuntu-check` passes with the serverAuth certificate (seno ran it);
  `web-phones` merged into main.
- Next: run the install on seno's Ubuntu test server (test subnet); try the web client from a Mac; set-your-away-message command in pim; then
  `mod_pim_policy` (1:1 rules).
