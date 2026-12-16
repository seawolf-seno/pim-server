# What the pim desktop app should do for the struggle wall

Written in pim-server (2026-12-15) for `../pim` (the StudentOS and TeacherOS app, Go with
mellium). Build it in pim's own sessions; nothing here changes pim. The server side is
`mod_pim_struggles` (see its header), and OmaMastery's side is done
(`../omamastery/docs/struggle-wall-pim.md`). The web page (`server/web/pim.js`) and
`bin/pim-struggles-bridge` already do all of this, so they are working references.

## The protocol

- **The wall:** `struggles.<domain>`. `disco#items` on it returns the asking student's own
  classes as items: `node` = class id, `name` = class name. Teachers get none.
- **A post:** a `chat` message to `struggles.<domain>` with a body and
  `<struggle xmlns="urn:pacos:pim:struggle" class="CLASS-ID"/>`. Add
  `<request xmlns="urn:xmpp:receipts"/>` (with an `id`) and, so it is never copied to the
  student's other devices, `<private xmlns="urn:xmpp:carbons:2"/>` and
  `<no-copy xmlns="urn:xmpp:hints"/>`.
- **The answer:** a receipt (`<received id=.../>`, from the wall) means it went to the
  teacher. An error with the same `id` carries the reason in its `<text>`: `not-allowed`
  (every kind of refusal), `policy-violation` (over 5 an hour for that class: show the
  text, "That's 5 posts for this class in the last hour. Try again later."),
  `service-unavailable` (the wall isn't set up yet), `internal-server-error` (try later).
- **To the teacher:** a `chat` message **from** `struggles.<domain>` with
  `<struggle class="CLASS-ID" at="2026-12-14T09:41:00-08:00"/>` and the body. It carries
  nothing about the student. It is in the teacher's archive (MAM) whether or not they
  were online.

## Students

1. A **Stuck?** button (the web page puts it under the student's own status; in pim, the
   buddy list or a class room is fine). Show it only when `disco#items` lists a class.
2. It opens one text box per class (at most 500 characters; the server cuts longer text
   and joins lines) with exactly: "Your teacher won't see your name. For anything serious,
   message your teacher or counselor directly."
3. After the receipt: "Sent anonymously." On an error: the server's text. Show no posts,
   not even the student's own, and don't keep the text after the box closes. Never put a
   post in the chat history or in the Locker export.

## Teachers

1. When a message from `struggles.<domain>` with `<struggle>` arrives, run
   `omamastery struggles CLASS-ID --add - --at AT` with the body on **stdin** (never in
   the arguments). Don't show it as a chat message.
2. Catch up on start: query MAM `with` = `struggles.<domain>`, after the last archive id
   handed over (RSM `after`), and hand over each post in order. Remember that id on disk
   (owner-only). If the id has expired from the archive (`item-not-found`), carry on from
   its time (`start`).
3. If omamastery isn't installed, stop and try later (the posts wait in the archive). If it
   exits non-zero for a post (no class with that folder name or `pim = "CLASS-ID"`), hold
   that post owner-only on disk and retry it later; don't let it block the others.
4. Log counts and class ids only, never a post's text.
5. **One of the two, not both.** When pim does this, the teacher stops
   `pim-struggles-bridge` (`systemctl --user disable --now pim-struggles-bridge`), or
   both would add each post. Simplest: pim reads the bridge's state file
   (`~/.local/state/pim/struggles-bridge.json`: `after`, `after_time`, `held`) on first
   start, carries on from it, and turns the bridge off.

## Status text (both)

- Show a contact's status text under their name ("In Biology · Block 2").
- `mod_pim_classtime` sends a session its own rewritten presence back (from and to its
  own full JID). When that differs from what the user set, show "Others see you as away:
  In Biology · Block 2"; it goes back to the user's own when the period ends.
- Never copy another of the user's devices' presence into this one's own status (what
  Converse calls `synchronize_availability`): during class that copies the server's
  "In Biology" into the user's own status, and it outlasts the bell.
