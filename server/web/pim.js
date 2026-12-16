// pim's Converse.js plugin, served by the school server next to the page.
// index.html loads it with an integrity hash (bin/pim-web pin), so the browser
// refuses a changed copy. No AI, nothing from anywhere but the school server.
//
//   * Signing out reloads the page, so the next student gets a fresh form.
//   * The sign-in screen says pim, not Converse, and asks for the school login.
//   * Classmates' status text ("In Biology · Block 2") under their names: the
//     server sets it, and Converse 14 shows only the away icon.
//   * "Others see you as away: In Biology · Block 2" while the server shows
//     something other than what you set (mod_pim_classtime sends it back).
//   * Stuck? (under your own status): one box per class (the struggle wall lists the student's own
//     classes, so teachers get no button). Posts go to struggles.<domain>
//     (mod_pim_struggles), are never copied to the student's other devices,
//     and nothing posted is shown again, not even your own.

const NS = {
  struggle: "urn:pacos:pim:struggle",
  items: "http://jabber.org/protocol/disco#items",
  receipts: "urn:xmpp:receipts",
  carbons: "urn:xmpp:carbons:2",
  hints: "urn:xmpp:hints",
};
const MAX_LENGTH = 500; // the server keeps at most this many characters
const ANSWER_MS = 15000;
const NOTICE =
  "Your teacher won't see your name. For anything serious, message your teacher or counselor directly.";

const SHOW_WORDS = { away: "away", xa: "away", dnd: "busy", chat: "available", online: "available" };

const CSS = `
converse-brand-logo, label[for="converse-login-jid"] { display: none !important; }
#pim-brand { text-align: center; margin: 2rem 1rem 1.5rem; }
#pim-brand h1 { font-size: 2.5rem; margin: 0 0 0.25rem; }
#pim-brand p { margin: 0; }
.pim-status-msg { display: block; font-size: 0.8em; opacity: 0.75; margin: -0.3em 0 0 38px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#pim-bar { padding: 0.25rem 1rem 0.75rem; }
#pim-shown { font-size: 0.8em; opacity: 0.8; margin-bottom: 0.5rem; }
#pim-stuck { font: inherit; font-weight: 600; padding: 0.4rem 1rem; border-radius: 2rem;
  border: 0; cursor: pointer; background: #397491; color: #fff; }
#pim-stuck-dialog { width: min(32rem, calc(100vw - 2rem)); max-height: calc(100dvh - 2rem);
  border: 0; border-radius: 0.75rem; padding: 1.25rem; box-sizing: border-box; font: inherit; }
#pim-stuck-dialog::backdrop { background: rgba(0, 0, 0, 0.4); }
#pim-stuck-dialog h2 { margin: 0 0 0.5rem; font-size: 1.25rem; }
#pim-stuck-dialog .pim-notice { margin: 0 0 1rem; }
#pim-stuck-dialog section { margin: 0 0 1rem; }
#pim-stuck-dialog label { display: block; font-weight: 600; margin-bottom: 0.25rem; }
#pim-stuck-dialog textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 0.5rem;
  resize: vertical; }
#pim-stuck-dialog .pim-row { display: flex; align-items: center; gap: 0.75rem; margin-top: 0.4rem; }
#pim-stuck-dialog button { font: inherit; padding: 0.4rem 1rem; cursor: pointer; }
#pim-stuck-dialog .pim-result { font-size: 0.9em; }
#pim-stuck-dialog .pim-close { display: block; margin-left: auto; }
`;

converse.plugins.add("pim", {
  initialize() {
    const _converse = this._converse;
    const { api } = _converse;
    const { $iq, $msg } = converse.env;

    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.append(style);

    // After signing out Converse leaves a blank page. Start over instead, so the
    // next student gets a fresh sign-in form and nothing is left in memory.
    api.listen.on("logout", () => location.reload());

    const wall = () => `struggles.${api.settings.get("locked_domain")}`;
    const pending = new Map(); // post id -> { resolve, reject }
    let handlers = [];
    let classes = [];
    let shown = null; // { show, status } the server shows others, when not what you set

    async function onConnected() {
      const conn = api.connection.get();
      for (const h of handlers) conn.deleteHandler(h);
      handlers = [
        conn.addHandler(onOwnPresence, null, "presence", null, null, conn.jid),
        conn.addHandler(onWallMessage, null, "message", null, null, wall()),
      ];
      classes = await loadClasses();
      scheduleDecorate();
    }
    api.listen.on("connected", onConnected);
    api.listen.on("reconnected", onConnected);

    // --- Status text -------------------------------------------------------

    function onOwnPresence(stanza) {
      if (stanza.getAttribute("type")) return true; // unavailable, probes, errors
      const show = stanza.querySelector("show")?.textContent || "online";
      const status = stanza.querySelector("status")?.textContent || "";
      const own = _converse.state.profile?.get("status_message") || "";
      shown = status && status !== own ? { show, status } : null;
      scheduleDecorate();
      return true;
    }

    function decorate() {
      const login = document.querySelector("converse-login-form");
      if (login && login.previousElementSibling?.id !== "pim-brand") {
        document.getElementById("pim-brand")?.remove();
        login.before(el("div", { id: "pim-brand" }, el("h1", { textContent: "pim" }),
          el("p", { textContent: "Sign in with your school login and password." })));
      }

      const roster = _converse.state.roster;
      for (const link of document.querySelectorAll("converse-roster-contact a[data-jid]")) {
        const text = roster?.get(link.dataset.jid)?.get("status") || "";
        let span = link.querySelector(".pim-status-msg");
        if (!text) {
          span?.remove();
          continue;
        }
        if (!span) {
          span = document.createElement("span");
          span.className = "pim-status-msg";
          link.append(span);
        }
        if (span.textContent !== text) span.textContent = text;
      }

      // Under the student's own status: what others see, and Stuck?.
      const profile = document.querySelector("converse-user-profile");
      let bar = document.getElementById("pim-bar");
      if (!profile || (!shown && !classes.length)) {
        bar?.remove();
        return;
      }
      if (!bar || bar.previousElementSibling !== profile) {
        bar?.remove();
        bar = el("div", { id: "pim-bar" });
        profile.after(bar);
      }
      let line = document.getElementById("pim-shown");
      if (!shown) {
        line?.remove();
      } else {
        if (!line) bar.prepend((line = el("div", { id: "pim-shown" })));
        const text = `Others see you as ${SHOW_WORDS[shown.show] || shown.show}: ${shown.status}`;
        if (line.textContent !== text) line.textContent = text;
      }
      let button = document.getElementById("pim-stuck");
      if (!classes.length) {
        button?.remove();
      } else if (!button) {
        button = el("button", { id: "pim-stuck", type: "button", textContent: "Stuck?" });
        button.addEventListener("click", openDialog);
        bar.append(button);
      }
    }

    // Converse re-renders the roster often; put the text back after it does.
    // decorate() changes nothing once things are right, so this settles.
    let queued = false;
    function scheduleDecorate() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        decorate();
      });
    }
    new MutationObserver(scheduleDecorate).observe(document.body, { childList: true, subtree: true });
    api.listen.on("rosterContactsFetched", () => {
      _converse.state.roster?.on("change:status", scheduleDecorate);
      scheduleDecorate();
    });

    // --- Stuck? ------------------------------------------------------------

    async function loadClasses() {
      try {
        const reply = await api.sendIQ($iq({ type: "get", to: wall() }).c("query", { xmlns: NS.items }));
        return [...reply.getElementsByTagNameNS(NS.items, "item")]
          .map((i) => ({ id: i.getAttribute("node"), name: i.getAttribute("name") }))
          .filter((c) => c.id && c.name);
      } catch {
        return []; // no wall, or not set up yet: no button
      }
    }

    function el(tag, props = {}, ...children) {
      const node = Object.assign(document.createElement(tag), props);
      node.append(...children);
      return node;
    }

    function openDialog() {
      document.getElementById("pim-stuck-dialog")?.remove();
      const dialog = el("dialog", { id: "pim-stuck-dialog" });
      // The page's own font (Converse sets it on its root, not on body).
      dialog.style.fontFamily = getComputedStyle(document.getElementById("conversejs") || document.body).fontFamily;
      dialog.setAttribute("aria-labelledby", "pim-stuck-title");
      dialog.append(
        el("h2", { id: "pim-stuck-title", textContent: "Stuck?" }),
        el("p", { className: "pim-notice", textContent: NOTICE }),
      );
      for (const cls of classes) dialog.append(classBox(cls));
      const close = el("button", { type: "button", className: "pim-close", textContent: "Close" });
      close.addEventListener("click", () => dialog.close());
      dialog.append(close);
      // Nothing typed stays in the page once the dialog is closed.
      dialog.addEventListener("close", () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
    }

    function classBox(cls) {
      const id = `pim-stuck-${cls.id}`;
      const box = el("textarea", { id, rows: 3, maxLength: MAX_LENGTH, placeholder: "What are you stuck on?" });
      const send = el("button", { type: "button", textContent: "Send" });
      const result = el("span", { className: "pim-result" });
      result.setAttribute("role", "status");
      const section = el("section", {}, el("label", { htmlFor: id, textContent: cls.name }), box,
        el("div", { className: "pim-row" }, send, result));
      section.dataset.class = cls.id;
      send.addEventListener("click", async () => {
        const text = box.value.trim();
        if (!text) {
          result.textContent = "Write what you're stuck on first.";
          return;
        }
        send.disabled = true;
        result.textContent = "Sending…";
        try {
          await post(cls.id, text);
          box.value = "";
          result.textContent = "Sent anonymously.";
        } catch (why) {
          result.textContent = why || "That didn't send. Try again.";
        } finally {
          send.disabled = false;
        }
      });
      return section;
    }

    function post(classId, text) {
      const id = `stuck-${crypto.randomUUID()}`;
      const msg = $msg({ to: wall(), type: "chat", id })
        .c("struggle", { xmlns: NS.struggle, class: classId }).up()
        .c("body").t(text).up()
        .c("request", { xmlns: NS.receipts }).up()
        // Not to the student's other devices (carbons), so it shows nowhere.
        .c("private", { xmlns: NS.carbons }).up()
        .c("no-copy", { xmlns: NS.hints });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject("No answer from the server. Try again.");
        }, ANSWER_MS);
        pending.set(id, {
          resolve: () => (clearTimeout(timer), resolve()),
          reject: (why) => (clearTimeout(timer), reject(why)),
        });
        api.send(msg);
      });
    }

    // Receipts and refusals from the wall. The wall sends students nothing else.
    function onWallMessage(stanza) {
      if (stanza.getAttribute("type") === "error") {
        const waiting = pending.get(stanza.getAttribute("id"));
        if (waiting) {
          pending.delete(stanza.getAttribute("id"));
          const text = stanza.querySelector("error > text")?.textContent;
          waiting.reject(text || "The struggle wall couldn't take that.");
        }
        return true;
      }
      const received = stanza.getElementsByTagNameNS(NS.receipts, "received")[0];
      const waiting = received && pending.get(received.getAttribute("id"));
      if (waiting) {
        pending.delete(received.getAttribute("id"));
        waiting.resolve();
      }
      return true;
    }
  },
});
