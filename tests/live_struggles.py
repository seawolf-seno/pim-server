"""Live test of the struggle wall (mod_pim_struggles) on the dev server.

Fictional accounts only. Needs the dev server running, pinned to Monday 10:00
(Biology, block 2), and slixmpp:

    PIM_FAKE_NOW="2026-11-09 10:00" bin/pim-dev up
    python tests/live_struggles.py

Run it with each archive setting (leadership decides which the school uses):

    PIM_STRUGGLES_ARCHIVE=sender bin/pim-dev up ...   # then
    PIM_STRUGGLES_ARCHIVE=sender python tests/live_struggles.py

It reloads the module first (through the dev server's admin shell) so the
hourly limit starts from zero; a reload makes a fresh key and empty counters.
"""

import asyncio
import importlib.util
import logging
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import slixmpp

spec = importlib.util.spec_from_file_location("live_common", Path(__file__).with_name("live_common.py"))
common = importlib.util.module_from_spec(spec)
spec.loader.exec_module(common)
Client, DOMAIN, wait_for, connect_all = common.Client, common.DOMAIN, common.wait_for, common.connect_all

ROOT = Path(__file__).resolve().parent.parent
DEV = ROOT / ".dev"
STRUGGLES = slixmpp.JID(f"struggles.{DOMAIN}")
NS = "urn:pacos:pim:struggle"
MODE = os.environ.get("PIM_STRUGGLES_ARCHIVE", "none")
# Everything that would give a poster away, if it showed up where it shouldn't.
SCHOOL_LOGINS = ["rteague29", "jmarchetti29", "kosei30", "lvance29", "amensah28", "dpark28"]
SCHOOL_NAMES = ["Rowan", "Teague", "Jules", "Marchetti", "Kenji", "Osei"]


class Student(Client):
    """Also keeps every message from the struggle wall, as raw XML."""

    def __init__(self, login):
        super().__init__(login)
        self.register_plugin("xep_0313")
        self.from_wall = []  # raw XML of messages from struggles.<domain>
        # A filter, not the "message" event: slixmpp raises no event for a
        # message without a body, such as a receipt.
        self.add_filter("in", self.keep_from_wall)

    def keep_from_wall(self, stanza):
        if stanza.name == "message" and stanza["from"].bare == STRUGGLES.bare:
            self.from_wall.append(str(stanza))
        return stanza


def post(client, class_id, text, struggle=True, receipt=True):
    m = client.make_message(mto=STRUGGLES, mbody=text, mtype="chat")
    if struggle:
        m.xml.append(ET.Element(f"{{{NS}}}struggle", {"class": class_id}))
    if receipt:
        m.xml.append(ET.Element("{urn:xmpp:receipts}request"))
    m["id"] = f"post-{time.time_ns()}"
    m.send()
    return m["id"]


def struggles(xml_list):
    """(class, at, body) for each forwarded post in raw XML."""
    out = []
    for raw in xml_list:
        el = ET.fromstring(raw)
        tag = el.find(f"{{{NS}}}struggle")
        body = el.find("{jabber:client}body")
        if body is None:
            body = el.find("body")  # slixmpp's str() leaves out jabber:client
        if tag is not None and body is not None:
            out.append((tag.get("class"), tag.get("at"), body.text))
    return out


async def archive_with_wall(client):
    """The bodies in this account's own archive exchanged with the struggle wall."""
    found = []
    done = asyncio.get_running_loop().create_future()

    def collect(iq):
        for r in iq["mam"]["results"]:
            found.append(r["mam_result"]["forwarded"]["stanza"]["body"])
        done.set_result(True)

    client.plugin["xep_0313"].retrieve(with_jid=STRUGGLES, callback=collect, timeout=common.TIMEOUT)
    await asyncio.wait_for(done, common.TIMEOUT)
    return found


def reload_module():
    out = subprocess.run(
        ["prosodyctl", "--config", str(DEV / "prosody.cfg.lua"), "shell",
         f"module:reload('pim_struggles', 'struggles.{DOMAIN}')"],
        capture_output=True, text=True, timeout=30)
    if out.returncode != 0:
        raise AssertionError(f"couldn't reload mod_pim_struggles: {out.stdout} {out.stderr}")


async def main():
    results = []
    ok = lambda name: common.ok(name, results)
    reload_module()
    tag = f"{time.time_ns() % 100000}"  # makes this run's posts unique

    rowan, jules, kenji, okafor = (Student(x) for x in ("rteague29", "jmarchetti29", "kosei30", "okafor"))
    await connect_all(rowan, jules, kenji, okafor)

    items = await rowan.plugin["xep_0030"].get_items(jid=STRUGGLES)
    mine = sorted((node, name) for _, node, name in items["disco_items"]["items"])
    assert mine == [("biology", "Biology"), ("english-10", "English 10")], mine
    teacher = await okafor.plugin["xep_0030"].get_items(jid=STRUGGLES)
    assert not teacher["disco_items"]["items"], teacher
    ok("the wall lists a student's own classes, and none for a teacher")

    text = f"I don't get\n  how mitosis   ends {tag}"
    sent_id = post(rowan, "biology", text)
    await wait_for("Mr. Okafor gets the post", lambda: any(tag in r for r in okafor.from_wall),
                   lambda: f"{okafor.from_wall}")
    # This run's post (a session a failed run left parked can pass on older ones).
    raw = next(r for r in okafor.from_wall if f"mitosis ends {tag}" in r)
    cls, at, body = struggles([raw])[0]
    assert cls == "biology", cls
    assert body == f"I don't get how mitosis ends {tag}", body
    assert re.fullmatch(r"2026-11-09T10:\d\d:\d\d[+-]\d\d:\d\d", at or ""), at
    assert f'from="struggles.{DOMAIN}"' in raw, raw
    ok("the teacher gets it from the wall, cleaned to one line, with the class and time")

    leaks = [s for s in SCHOOL_LOGINS + SCHOOL_NAMES + [sent_id, rowan.boundjid.resource] if s in raw]
    assert not leaks, f"the forwarded post gives away: {leaks}"
    ok("the forwarded post holds no login, name, resource or message id of the student")

    await wait_for("Rowan gets a receipt", lambda: any(sent_id in r and "urn:xmpp:receipts" in r for r in rowan.from_wall), lambda: f"{sent_id} {rowan.from_wall}")
    ok("the student gets a delivery receipt")

    # Ms. Haddad (English 10) is offline: the post waits in her archive.
    english = f"what counts as a thesis {tag}"
    post(rowan, "english-10", english)
    await asyncio.sleep(1)
    haddad = Student("haddad")
    await connect_all(haddad)
    stored = await archive_with_wall(haddad)
    assert english in stored, stored
    ok("an offline teacher finds the post in their archive")

    def refusal(client, *args, **kw):
        client.errors.clear()
        post(client, *args, **kw)

    answers = []
    for who, args, kw in [
        (kenji, ("biology", f"not my class {tag}"), {}),
        (okafor, ("biology", f"the teacher {tag}"), {}),
        (rowan, ("chemistry", f"no such class {tag}"), {}),
        (rowan, ("biology", f"no struggle element {tag}"), {"struggle": False}),
        (rowan, ("biology", "   \n  "), {}),
    ]:
        refusal(who, *args, **kw)
        await wait_for("a refusal", lambda: who.errors, lambda: f"errors {who.errors}")
        answers.append(who.errors[-1][1:])
    assert len(set(answers)) == 1 and answers[0][0] == "not-allowed", answers
    ok("outsiders, the teacher, a wrong class, no <struggle> and empty text: all the same not-allowed")

    mine = lambda: [p for p in struggles(okafor.from_wall) if p[2].endswith(tag) and p[2].startswith("question")]
    jules.errors.clear()
    for i in range(5):
        post(jules, "biology", f"question {i} {tag}")
    await wait_for("5 posts arrive", lambda: len(mine()) == 5, lambda: f"{len(mine())} arrived")
    post(jules, "biology", f"question 6 {tag}")
    await wait_for("the 6th is refused", lambda: jules.errors, lambda: f"errors {jules.errors}")
    # policy-violation is RFC 6120; slixmpp only knows RFC 3920's list, so read the XML.
    assert any("<policy-violation" in r and "type=\"error\"" in r for r in jules.from_wall), jules.errors
    await asyncio.sleep(0.5)
    assert len(mine()) == 5, "the 6th post got through"
    haddad.from_wall.clear()
    post(jules, "english-10", f"other class still fine {tag}")
    await wait_for("another class still works", lambda: any(tag in r for r in haddad.from_wall))
    ok("the 6th post in an hour is refused; another class still works")

    # This run's only: an earlier run with "sender" leaves copies in the dev archive.
    kept = [b for b in await archive_with_wall(rowan) if tag in (b or "")]
    if MODE == "none":
        assert not kept, f"Rowan's archive holds {len(kept)} of this run's struggle-wall messages"
        ok("archive \"none\": nothing of the student's posts is in their own archive")
    else:
        assert any("mitosis" in b for b in kept), kept
        ok("archive \"sender\": the student's own copy is in their archive, for archive readers")

    for c in (rowan, jules, kenji, okafor, haddad):
        c.disconnect()
    await asyncio.sleep(1)

    logs = "".join((DEV / f).read_text(errors="replace") for f in ("prosody.log", "prosody.err"))
    assert tag not in logs, "a post's text is in the server log"
    wall_lines = [line for line in logs.splitlines() if "struggles." in line or "pim_struggles" in line]
    named = [line for line in wall_lines if any(s in line for s in SCHOOL_LOGINS + SCHOOL_NAMES)]
    assert not named, f"{len(named)} struggle-wall log lines name a student"
    ok("no post text in the server log, and no struggle-wall log line names anyone")

    print(f"{len(results)} live checks passed (archive: {MODE})")


if __name__ == "__main__":
    logging.basicConfig(level=logging.CRITICAL)
    try:
        asyncio.run(main())
    except AssertionError as e:
        print(f"FAIL {e}")
        sys.exit(1)
