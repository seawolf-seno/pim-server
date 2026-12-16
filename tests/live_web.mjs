// Live test of the web client against the dev server, in headless Chromium.
// Fictional accounts only. Needs chromium and Node 22 or later (built-in WebSocket).
//
//   PIM_FAKE_NOW="2026-11-09 10:00" bin/pim-dev up
//   node tests/live_web.mjs
//
// Two students sign in from their own browser profiles, see their buddy lists
// (with a classmate away during Biology), and send each other a message. A student
// posts to the struggle wall with "Stuck?", and the teacher's browser receives it
// with no login in it (checked in the raw websocket frames). Then a third student
// uses the page at phone size (390 x 844, touch, an iPhone's user agent). Chromium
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
    this.listeners = [];
    this.ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.method) for (const l of this.listeners) l(msg);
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

const PHONE = { width: 390, height: 844 };
const PHONE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 " +
  "(KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

// A browser tab in its own profile, so two students don't share storage.
// { phone: true } makes it phone-sized, with touch, before the page loads.
async function openTab(cdp, { phone = false } = {}) {
  const { browserContextId } = await cdp.send("Target.createBrowserContext");
  const { targetId } = await cdp.send("Target.createTarget", { url: phone ? "about:blank" : page, browserContextId });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  if (phone) {
    await cdp.send("Emulation.setDeviceMetricsOverride", { ...PHONE, deviceScaleFactor: 3, mobile: true }, sessionId);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, sessionId);
    await cdp.send("Emulation.setUserAgentOverride", { userAgent: PHONE_UA }, sessionId);
    await cdp.send("Page.navigate", { url: page }, sessionId);
  }
  const evaluate = async (expression) => {
    const r = await cdp.send("Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result.value;
  };
  // The raw XMPP this tab receives over its websocket.
  const frames = [];
  const recordFrames = async () => {
    cdp.listeners.push((m) => {
      if (m.sessionId === sessionId && m.method === "Network.webSocketFrameReceived") {
        frames.push(m.params.response.payloadData);
      }
    });
    await cdp.send("Network.enable", {}, sessionId);
  };
  return { evaluate, frames, recordFrames };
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

// Reload the struggle wall so its hourly limit starts from zero (as
// tests/live_struggles.py does); each run posts once.
function reloadWall() {
  execFileSync("prosodyctl", ["--config", join(root, ".dev", "prosody.cfg.lua"), "shell",
    "module:reload('pim_struggles', 'struggles.pim.test')"], { stdio: "ignore" });
}

async function main() {
  reloadWall();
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
  const okafor = await openTab(cdp);
  await okafor.recordFrames();

  await waitFor(riley, "document.title === 'pim'", "the page");
  pass("page loads over HTTPS with the dev certificate");

  await signIn(riley, "rteague29");
  await signIn(jordan, "jmarchetti29");
  await waitFor(okafor, "document.querySelector('input[name=password]')", "the teacher's sign-in form");
  await signIn(okafor, "okafor");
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

  await waitFor(riley, `document.querySelector('a[data-jid="jmarchetti29@pim.test"] .pim-status-msg')?.textContent === "In Biology · Block 2"`, "Jules's status text");
  pass("a classmate's status text shows under their name: In Biology · Block 2");

  await waitFor(riley, `document.getElementById('pim-shown')?.textContent === "Others see you as away: In Biology · Block 2"`, "Rowan's own line");
  pass("the student sees what others see: away, In Biology · Block 2");

  await stuck(riley, okafor);

  await phone(cdp, jordan);

  const holds = () => riley.evaluate(`(${stored})(${JSON.stringify(note)})`);
  if (!(await holds())) fail("the chat isn't in the tab's storage, so the sign-out check would prove nothing");
  if (await riley.evaluate("indexedDB.databases().then((d) => d.length)")) fail("chats went to IndexedDB, not the tab's session storage");
  await signOut(riley);
  await waitFor(riley, "document.querySelector('input[name=password]')", "the sign-in form after signing out");
  await waitFor(riley, `(async () => !(await (${stored})(${JSON.stringify(note)})))()`, "the chat to be cleared");
  pass("chats stay in the tab only, and signing out clears them");
}

// Kenji on a phone: the sign-in screen, the buddy list, a chat and back, and
// Stuck?, all inside a phone's width, with text boxes an iPhone won't zoom into.
async function phone(cdp, jordan) {
  const kenji = await openTab(cdp, { phone: true });
  const fits = `(() => {
    const d = document.documentElement;
    if (d.scrollWidth > ${PHONE.width}) return false;
    const boxes = [...document.querySelectorAll('input:not([type=checkbox]):not([type=hidden]), textarea')].filter((e) => e.offsetParent);
    return boxes.every((e) => parseFloat(getComputedStyle(e).fontSize) >= 16);
  })()`;
  const onScreen = (selector) => `(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false;
    const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.top >= 0 && r.right <= ${PHONE.width} + 2 && r.bottom <= ${PHONE.height} + 2; })()`; // 2px: a border

  await waitFor(kenji, "document.querySelector('input[name=password]')", "the phone's sign-in form");
  await waitFor(kenji, `document.querySelector('#pim-brand h1')?.textContent === 'pim'`, "pim's heading");
  const signin = await kenji.evaluate(`({ fits: ${fits}, brand: !!document.querySelector('converse-brand-logo')?.offsetParent,
    trust: !!document.querySelector('input[name=trusted]'), heading: ${onScreen("#pim-brand")}, button: ${onScreen("converse-login-form [type=submit]")} })`);
  if (!signin.fits || signin.brand || signin.trust || !signin.heading || !signin.button) fail(`phone sign-in: ${JSON.stringify(signin)}`);
  pass("phone: the sign-in screen says pim, fits, and has no trusted-device box");

  await signIn(kenji, "kosei30");
  await waitFor(kenji, has("Jules Marchetti") + " && document.getElementById('pim-stuck')", "the phone's buddy list");
  await new Promise((r) => setTimeout(r, 500));
  const list = await kenji.evaluate(`({ fits: ${fits}, stuck: ${onScreen("#pim-stuck")},
    kept: [...Object.entries(localStorage)].filter(([k, v]) => (k + v).includes('kosei30')).length })`);
  if (!list.fits || !list.stuck) fail(`phone buddy list: ${JSON.stringify(list)}`);
  if (list.kept) fail("the phone kept the login name in localStorage");
  pass("phone: the buddy list and Stuck? fit the screen, and no login name is kept");

  await openChat(kenji, "Jules Marchetti");
  await waitFor(kenji, `document.querySelector('converse-chat textarea.chat-textarea')?.offsetParent`, "the chat");
  const chat = await kenji.evaluate(`({ fits: ${fits}, box: ${onScreen("converse-chat textarea.chat-textarea")},
    width: document.querySelector('converse-chat').getBoundingClientRect().width })`);
  if (!chat.fits || !chat.box || chat.width < PHONE.width - 60) fail(`phone chat: ${JSON.stringify(chat)}`);
  const hello = `From my phone ${Date.now() % 1000}`;
  await say(kenji, hello);
  await waitFor(jordan, has(hello) + " || " + has("New messages"), "the phone's message");
  await kenji.evaluate("document.querySelector('converse-chat converse-icon.fa-arrow-left').dispatchEvent(new MouseEvent('click', { bubbles: true }))");
  await waitFor(kenji, `${onScreen("#pim-stuck")}`, "back to the buddy list");
  pass("phone: a chat fills the screen, a message goes out, and the back arrow returns to the list");

  await kenji.evaluate("document.getElementById('pim-stuck').click()");
  await waitFor(kenji, "document.getElementById('pim-stuck-dialog')?.open", "the phone's Stuck? dialog");
  const dialog = await kenji.evaluate(`({ fits: ${fits}, dialog: ${onScreen("#pim-stuck-dialog")} })`);
  if (!dialog.fits || !dialog.dialog) fail(`phone Stuck?: ${JSON.stringify(dialog)}`);
  await kenji.evaluate(`(() => {
    const s = document.querySelector('#pim-stuck-dialog section[data-class="english-10"]');
    s.querySelector('textarea').value = 'what counts as evidence';
    s.querySelector('button').click();
  })()`);
  await waitFor(kenji, `document.querySelector('#pim-stuck-dialog section[data-class="english-10"] .pim-result').textContent === 'Sent anonymously.'`, "the phone's post");
  pass("phone: Stuck? fits the screen and a post goes through");
}

// The struggle wall from the web page: Rowan posts, Mr. Okafor receives it with
// no login, and nothing of it stays on Rowan's page.
async function stuck(riley, okafor) {
  await waitFor(riley, "document.getElementById('pim-stuck')", "the Stuck? button");
  await waitFor(okafor, has("Rowan Teague"), "the teacher's buddy list");
  await new Promise((r) => setTimeout(r, 2000)); // time for a button that shouldn't come
  if (await okafor.evaluate("!!document.getElementById('pim-stuck')")) fail("the teacher has a Stuck? button");
  pass("students get a Stuck? button; the teacher doesn't");

  await riley.evaluate("document.getElementById('pim-stuck').click()");
  const dialog = "document.getElementById('pim-stuck-dialog')";
  await waitFor(riley, `${dialog}?.open`, "the Stuck? dialog");
  const shown = await riley.evaluate(`(() => {
    const d = ${dialog};
    return { classes: [...d.querySelectorAll('section')].map((s) => s.dataset.class + '=' + s.querySelector('label').textContent),
             notice: d.querySelector('.pim-notice').textContent, text: d.innerText };
  })()`);
  if (shown.classes.join() !== "biology=Biology,english-10=English 10") fail(`dialog classes: ${shown.classes}`);
  if (shown.notice !== "Your teacher won't see your name. For anything serious, message your teacher or counselor directly.") {
    fail(`notice: ${shown.notice}`);
  }
  const expected = ["Stuck?", shown.notice, "Biology", "Send", "English 10", "Send", "Close"].join("|");
  const lines = shown.text.split("\n").map((l) => l.trim()).filter(Boolean).join("|");
  if (lines !== expected) fail(`the dialog shows more than its boxes: ${lines}`);
  pass("Stuck? opens one box per class with the notice, and nothing else");

  const post = `Stuck on osmosis ${Date.now() % 100000}`;
  await riley.evaluate(`(() => {
    const box = document.querySelector('#pim-stuck-dialog section[data-class=biology] textarea');
    box.value = ${JSON.stringify(post)};
    document.querySelector('#pim-stuck-dialog section[data-class=biology] button').click();
  })()`);
  await waitFor(riley, `document.querySelector('#pim-stuck-dialog section[data-class=biology] .pim-result').textContent === 'Sent anonymously.'`, "Sent anonymously");
  if (await riley.evaluate(`document.querySelector('#pim-stuck-dialog section[data-class=biology] textarea').value`)) fail("the box kept the post");
  pass("the student sends a post and sees \"Sent anonymously.\"");

  const frame = () => okafor.frames.find((f) => f.includes(post));
  const end = Date.now() + timeoutMs;
  while (!frame() && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  const raw = frame();
  if (!raw) fail("the teacher's browser never received the post");
  if (!/from=["']struggles\.pim\.test["']/.test(raw) || !/class=["']biology["']/.test(raw)) fail(`unexpected stanza: ${raw}`);
  const leaks = ["rteague29", "Rowan", "Teague"].filter((s) => raw.includes(s));
  if (leaks.length) fail(`the teacher's copy gives away: ${leaks}`);
  pass("the teacher's browser receives it from the wall, with no login or name in it");

  // Converse lists messages from a server address under Announcements, read-only.
  const wallItem = `[...document.querySelectorAll('a')].find((a) => a.innerText.trim() === 'struggles.pim.test')`;
  await waitFor(okafor, wallItem, "the wall under Announcements");
  await okafor.evaluate(`${wallItem}.click()`);
  await waitFor(okafor, has(post), "the post on the teacher's page");
  if (await okafor.evaluate("!!document.querySelector('converse-headlines-chatbox textarea')")) fail("the teacher can reply to the wall");
  pass("the teacher reads it on the web page under Announcements, with no reply box");

  await riley.evaluate(`${dialog}.querySelector('.pim-close').click()`);
  await waitFor(riley, `!${dialog}`, "the dialog to go");
  await new Promise((r) => setTimeout(r, 1000));
  if (await riley.evaluate(has(post))) fail("the post shows on the student's page after closing");
  if (await riley.evaluate(`!!document.querySelector('[data-jid="struggles.pim.test"]')`)) fail("a chat with the wall opened");
  pass("closing leaves nothing of the post on the student's page");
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
