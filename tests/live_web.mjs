// Live test of the web client against the dev server, in headless Chromium.
// Fictional accounts only. Needs chromium and Node 22 or later (built-in WebSocket).
//
//   PIM_FAKE_NOW="2026-11-09 10:00" bin/pim-dev up
//   node tests/live_web.mjs
//
// Two students sign in from their own browser profiles, see their buddy lists
// (with a classmate away during Biology), and send each other a message. Chromium
// trusts only the dev certificate (by its public key) and maps pim.test to
// 127.0.0.1, so nothing on this computer changes.

import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cert = join(root, ".dev", "certs", "pim.test.crt");
const page = "https://pim.test:5281/chat/";
const password = "pim-dev";
const timeoutMs = 20000;

// Base64 SHA-256 of the certificate's public key, as Chromium's
// --ignore-certificate-errors-spki-list wants it.
function spkiHash(path) {
  const pub = execFileSync("openssl", ["x509", "-in", path, "-noout", "-pubkey"]);
  const der = execFileSync("openssl", ["pkey", "-pubin", "-outform", "der"], { input: pub });
  return execFileSync("openssl", ["dgst", "-sha256", "-binary"], { input: der }).toString("base64");
}

// Start Chromium and resolve with its DevTools websocket address.
function launch(profile) {
  const chrome = spawn("chromium", [
    "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--host-resolver-rules=MAP pim.test 127.0.0.1",
    `--ignore-certificate-errors-spki-list=${spkiHash(cert)}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  return new Promise((resolve, reject) => {
    let err = "";
    chrome.stderr.on("data", (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\S+)/);
      if (m) resolve({ chrome, url: m[1] });
    });
    chrome.on("exit", (code) => reject(new Error(`chromium exited (${code})`)));
  });
}

// A minimal DevTools Protocol client with flattened sessions.
class CDP {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
    };
    this.ready = new Promise((r) => (this.ws.onopen = r));
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

// A browser tab in its own profile, so two students don't share storage.
async function openTab(cdp) {
  const { browserContextId } = await cdp.send("Target.createBrowserContext");
  const { targetId } = await cdp.send("Target.createTarget", { url: page, browserContextId });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const evaluate = async (expression) => {
    const r = await cdp.send("Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };
  return { evaluate };
}

// Poll an expression in the page until it is truthy.
async function waitFor(tab, expression, what) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await tab.evaluate(expression).catch(() => null);
    if (v) return v;
    if (Date.now() > end) {
      const text = await tab.evaluate("document.body.innerText").catch(() => "");
      throw new Error(`timed out waiting for ${what}; page text:\n${text.slice(0, 1500)}`);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

const text = "document.body.innerText";
const has = (s) => `${text}.includes(${JSON.stringify(s)})`;

// Sign in with the login form, as a student would: login only, no domain.
async function signIn(tab, login) {
  await waitFor(tab, "document.querySelector('input[name=password]')", "the sign-in form");
  await tab.evaluate(`(() => {
    const set = (el, v) => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set(document.querySelector('input[name=jid]'), ${JSON.stringify(login)});
    set(document.querySelector('input[name=password]'), ${JSON.stringify(password)});
    document.querySelector('form.converse-form [type=submit], form [type=submit]').click();
  })()`);
}

const checks = [];
function pass(name) {
  checks.push(name);
  console.log(`ok ${checks.length} ${name}`);
}

async function main() {
  mkdirSync(join(root, "build"), { recursive: true });
  const profile = mkdtempSync(join(root, "build", "oma-web-chrome-"));
  let chrome;
  try {
    const launched = await launch(profile);
    chrome = launched.chrome;
    const cdp = new CDP(launched.url);
    await cdp.ready;
    await run(cdp);
    console.log(`${checks.length} checks passed`);
  } finally {
    chrome?.kill();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(profile, { recursive: true, force: true });
  }
}

async function run(cdp) {
  const riley = await openTab(cdp);
  const jordan = await openTab(cdp);

  await waitFor(riley, "document.title === 'pim'", "the page");
  pass("page loads over HTTPS with the dev certificate");

  await signIn(riley, "rteague29");
  await signIn(jordan, "jmarchetti29");
  await waitFor(riley, has("Biology") + " && " + has("Robotics Club"), "the buddy list");
  pass("a student signs in with their login only and sees their class groups");

  // What classmates see: Jules (also in Biology) is away in Rowan's list. Not
  // Rowan's own status line: Converse sets that from its own presence and races
  // the server's reflection, and Converse 14 shows no contact's status text.
  await waitFor(riley, `document.querySelector('li.current-xmpp-contact[data-status=away] a[data-jid="jmarchetti29@pim.test"]')`, "Jules away in Rowan's list");
  pass("class time shows a classmate away");

  await waitFor(jordan, has("Rowan Teague"), "Jules's buddy list");
  await openChat(riley, "Jules Marchetti");
  const note = `Lab notes are on page ${Date.now() % 1000}`;
  await say(riley, note);
  await waitFor(jordan, has("New messages"), "the unread message");
  await openChat(jordan, "Rowan Teague");
  await waitFor(jordan, has(note), "the message to arrive");
  pass("a 1:1 message from one browser arrives in the other");

  await say(jordan, "Thanks, got them");
  await waitFor(riley, has("Thanks, got them"), "the reply");
  pass("the reply comes back");

  const rooms = await listRooms(riley);
  if (rooms.join() !== "Biology,English 10,Robotics Club") fail(`expected Rowan's own rooms, got ${rooms}`);
  pass("the room list shows the student's own class and activity rooms only");

  const hidden = await riley.evaluate(`!document.querySelector('.toggle-omemo, converse-add-contact-modal, a.add-contact, .register-link')`);
  if (!hidden) throw new Error("OMEMO, add-contact or registration controls are showing");
  pass("no encryption toggle, contact requests or registration");

  const holds = () => riley.evaluate(`(${stored})(${JSON.stringify(note)})`);
  if (!(await holds())) fail("the chat isn't in the tab's storage, so the sign-out check would prove nothing");
  if (await riley.evaluate("indexedDB.databases().then((d) => d.length)")) fail("chats went to IndexedDB, not the tab's session storage");
  await signOut(riley);
  await waitFor(riley, "document.querySelector('input[name=password]')", "the sign-in form after signing out");
  await waitFor(riley, `(async () => !(await (${stored})(${JSON.stringify(note)})))()`, "the chat to be cleared");
  pass("chats stay in the tab only, and signing out clears them");
}

// Open "Query server" in the group chats menu and return the room names it lists.
// With the rooms domain locked, the list loads as soon as the dialog opens.
async function listRooms(tab) {
  await tab.evaluate("document.querySelector('.show-list-muc-modal').click()");
  const names = `[...document.querySelectorAll('converse-muc-list-modal .available-chatroom a.open-room')].map((a) => a.innerText.trim())`;
  await waitFor(tab, `${names}.length`, "the room list");
  const rooms = await tab.evaluate(`${names}.sort()`);
  await tab.evaluate("document.querySelector('converse-muc-list-modal [data-bs-dismiss=modal]').click()");
  return rooms;
}

// Whether any value in the tab's web storage contains the given text.
const stored = `async (needle) => [...Object.values(sessionStorage), ...Object.values(localStorage)].some((v) => v.includes(needle))`;

// Sign out the way a student does: profile, Log out, Confirm.
async function signOut(tab) {
  const button = (selector, label) => `[...document.querySelectorAll(${JSON.stringify(selector)})]
    .find((b) => b.innerText.includes(${JSON.stringify(label)}) && b.offsetParent)`;
  await tab.evaluate("document.querySelector('a.show-profile').click()");
  await waitFor(tab, button("button", "Log out"), "the Log out button");
  await tab.evaluate(`${button("button", "Log out")}.click()`);
  await waitFor(tab, button("button[type=submit]", "Confirm"), "the Confirm button");
  await tab.evaluate(`${button("button[type=submit]", "Confirm")}.click()`);
}

function fail(why) {
  throw new Error(why);
}

// Type into the open chat and press the send button.
async function say(tab, message) {
  await waitFor(tab, "document.querySelector('converse-chat textarea.chat-textarea')", "the chat box");
  await tab.evaluate(`(() => {
    const box = document.querySelector('converse-chat textarea.chat-textarea');
    box.value = ${JSON.stringify(message)};
    box.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('converse-chat .send-button').click();
  })()`);
}

// Click a buddy in the list to open a chat with them.
async function openChat(tab, name) {
  await tab.evaluate(`(() => {
    const a = [...document.querySelectorAll('converse-roster-contact a, .roster-contacts a')]
      .find((el) => el.innerText.includes(${JSON.stringify(name)}));
    a.click();
  })()`);
}

main().catch((e) => {
  console.error(`FAIL ${e.message}`);
  process.exit(1);
});
