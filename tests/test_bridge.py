"""Tests for bin/pim-struggles-bridge. Run: python3 -I -m unittest discover -s tests -p 'test_*.py'

Fictional data only. A fake omamastery records what it was given; a fake
client hands out archive pages, so nothing here needs a server.
"""

import importlib.machinery
import importlib.util
import io
import json
import os
import stat
import sys
import tempfile
import textwrap
import unittest
import xml.etree.ElementTree as ET
from contextlib import redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
loader = importlib.machinery.SourceFileLoader("bridge", str(ROOT / "bin" / "pim-struggles-bridge"))
spec = importlib.util.spec_from_loader("bridge", loader)
bridge = importlib.util.module_from_spec(spec)
loader.exec_module(bridge)

WALL = "struggles.pim.test"


def result(archive_id, cls="biology", text="what is osmosis", sender=WALL, at="2026-11-09T10:00:00-08:00",
           kind="chat", struggle=True):
    tag = f"<struggle xmlns='urn:pacos:pim:struggle' class='{cls}' at='{at}'/>" if struggle else ""
    return ET.fromstring(textwrap.dedent(f"""\
        <message xmlns='jabber:client' to='okafor@pim.test/b'>
          <result xmlns='urn:xmpp:mam:2' queryid='q' id='{archive_id}'>
            <forwarded xmlns='urn:xmpp:forward:0'>
              <delay xmlns='urn:xmpp:delay' stamp='2026-11-09T18:00:00Z'/>
              <message xmlns='jabber:client' from='{sender}' to='okafor@pim.test' type='{kind}'>
                {tag}<body>{text}</body>
              </message>
            </forwarded>
          </result>
        </message>"""))


class Scram(unittest.TestCase):
    def test_rfc5802_example(self):
        # RFC 5802 section 5: user "user", password "pencil".
        final, server_sig = bridge.scram_client_final(
            "pencil", "n=user,r=fyko+d2lbbFgONRv9qkxdawL",
            "r=fyko+d2lbbFgONRv9qkxdawL3rfcNHYJY1ZVvWVs7j,s=QSXCR+Q6sek8bf92,i=4096")
        self.assertEqual(final, "c=biws,r=fyko+d2lbbFgONRv9qkxdawL3rfcNHYJY1ZVvWVs7j,"
                                "p=v0X8v3Bz2T0CJGbJQyF0X+HI4Ts=")
        self.assertEqual(server_sig, "rmF9pqV8S7suAoZWja4dJRkFsKQ=")


class Parse(unittest.TestCase):
    def test_a_post_from_the_wall(self):
        archive_id, stamp, post = bridge.post_from_result(result("a1"), WALL)
        self.assertEqual(archive_id, "a1")
        self.assertEqual(post, {"class": "biology", "at": "2026-11-09T10:00:00-08:00", "text": "what is osmosis"})

    def test_anything_else_is_skipped_but_still_counted_as_seen(self):
        for message in (result("a2", sender="rteague29@pim.test"), result("a3", kind="error"),
                        result("a4", struggle=False), result("a5", cls="../etc"), result("a6", text="")):
            with self.subTest(message=ET.tostring(message)[:60]):
                archive_id, _, post = bridge.post_from_result(message, WALL)
                self.assertTrue(archive_id.startswith("a"))
                self.assertIsNone(post)

    def test_time_falls_back_to_the_archive_stamp(self):
        message = result("a7", at="")
        message.find(".//{urn:pacos:pim:struggle}struggle").attrib.pop("at")
        self.assertEqual(bridge.post_from_result(message, WALL)[2]["at"], "2026-11-09T18:00:00Z")


class Fixture(unittest.TestCase):
    """A temporary home with a fake omamastery that records each call."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.calls = self.dir / "calls.jsonl"
        self.fake = self.dir / "omamastery"
        self.fake.write_text(textwrap.dedent(f"""\
            #!{sys.executable}
            import json, sys
            if sys.argv[2] == "nosuch":
                print("No class nosuch", file=sys.stderr); sys.exit(1)
            with open({str(self.calls)!r}, "a") as f:
                f.write(json.dumps({{"argv": sys.argv[1:], "stdin": sys.stdin.read()}}) + "\\n")
            """))
        self.fake.chmod(0o755)
        self.state_path = self.dir / "state.json"
        self.cfg = {"domain": "pim.test", "omamastery": str(self.fake)}

    def tearDown(self):
        self.tmp.cleanup()

    def recorded(self):
        if not self.calls.exists():
            return []
        return [json.loads(line) for line in self.calls.read_text().splitlines()]


class Deliver(Fixture):
    def test_text_goes_on_stdin_not_in_the_arguments(self):
        post = {"class": "biology", "at": "2026-11-09T10:00:00-08:00", "text": "secret words"}
        self.assertTrue(bridge.deliver(post, str(self.fake)))
        call = self.recorded()[0]
        self.assertEqual(call["argv"], ["struggles", "biology", "--add", "-", "--at", "2026-11-09T10:00:00-08:00"])
        self.assertEqual(call["stdin"], "secret words")
        self.assertNotIn("secret", " ".join(call["argv"]))

    def test_refused_and_missing(self):
        self.assertFalse(bridge.deliver({"class": "nosuch", "at": "", "text": "x"}, str(self.fake)))
        self.assertIsNone(bridge.deliver({"class": "biology", "at": "", "text": "x"}, str(self.dir / "none")))


class FakeClient:
    def __init__(self, pages, expired=False):
        self.pages, self.expired, self.queries = pages, expired, []

    def iq(self, kind, payload, to=None, on_message=None):
        query = ET.fromstring(payload)
        after = query.findtext(".//{http://jabber.org/protocol/rsm}after")
        start = query.find(".//{jabber:x:data}field[@var='start']")
        self.queries.append((after, start.findtext("{jabber:x:data}value") if start is not None else None))
        if self.expired and after:
            raise bridge.IqError("item-not-found")
        page = self.pages.pop(0) if self.pages else []
        for m in page:
            on_message(m)
        complete = "true" if not self.pages else "false"
        return ET.fromstring(f"<iq xmlns='jabber:client' type='result'><fin xmlns='urn:xmpp:mam:2' "
                             f"complete='{complete}'/></iq>")


class Sync(Fixture):
    def sync(self, client, state):
        return bridge.sync(client, self.cfg, state, self.state_path)

    def test_pages_in_order_and_remembers_the_last(self):
        state = bridge.load_state(self.state_path)
        client = FakeClient([[result("a1", text="one"), result("a2", text="two")], [result("a3", text="three")]])
        counts = self.sync(client, state)
        self.assertEqual(counts["added"], 3)
        self.assertEqual([c["stdin"] for c in self.recorded()], ["one", "two", "three"])
        saved = json.loads(self.state_path.read_text())
        self.assertEqual(saved["after"], "a3")
        self.assertEqual(stat.S_IMODE(self.state_path.stat().st_mode), 0o600)
        self.assertEqual(client.queries, [(None, None), ("a2", None)])

    def test_a_class_omamastery_lacks_is_held_then_retried(self):
        state = bridge.load_state(self.state_path)
        counts = self.sync(FakeClient([[result("a1", cls="nosuch"), result("a2")]]), state)
        self.assertEqual((counts["added"], counts["held"]), (1, 1))
        self.assertEqual(state["after"], "a2")
        self.assertEqual(state["held"][0]["class"], "nosuch")
        # OmaMastery gets the class: the held post goes in on the next pass.
        state["held"][0]["class"] = "biology"
        counts = self.sync(FakeClient([[]]), state)
        self.assertEqual((counts["added"], counts["held"]), (1, 0))

    def test_no_omamastery_keeps_our_place(self):
        self.cfg["omamastery"] = str(self.dir / "not-installed")
        state = bridge.load_state(self.state_path)
        counts = self.sync(FakeClient([[result("a1"), result("a2")]]), state)
        self.assertTrue(counts["waiting"])
        self.assertIsNone(state["after"])
        self.assertEqual(state["held"], [])

    def test_an_expired_place_carries_on_from_its_time(self):
        state = {"after": "gone", "after_time": "2026-11-01T00:00:00Z", "held": []}
        client = FakeClient([[result("a9")]], expired=True)
        self.assertEqual(self.sync(client, state)["added"], 1)
        self.assertEqual(client.queries, [("gone", None), (None, "2026-11-01T00:00:00Z")])

    def test_report_says_counts_and_classes_never_text(self):
        state = {"held": [{"class": "biology", "at": "", "text": "secret words"}]}
        out = io.StringIO()
        with redirect_stdout(out):
            bridge.report({"added": 2, "held": 1, "waiting": False}, state)
        self.assertIn("2 post(s) added", out.getvalue())
        self.assertIn("biology", out.getvalue())
        self.assertNotIn("secret", out.getvalue())


class Files(Fixture):
    def test_config_needs_its_keys_and_checks_them(self):
        path = self.dir / "c.toml"
        path.write_text('domain = "pim.test"\nlogin = "okafor"\npassword_file = "p"\n')
        cfg = bridge.load_config(path)
        self.assertEqual((cfg["server"], cfg["port"], cfg["interval"]), ("pim.test", 5222, 60))
        for bad in ('domain = "x"\nlogin = "okafor"\npassword_file = "p"\n',
                    'domain = "pim.test"\nlogin = "Bad Login"\npassword_file = "p"\n',
                    'domain = "pim.test"\nlogin = "okafor"\n',
                    'domain = "pim.test"\nlogin = "okafor"\npassword_file = "p"\ninterval = 1\n'):
            path.write_text(bad)
            with self.subTest(bad=bad), self.assertRaises(bridge.BridgeError):
                bridge.load_config(path)

    def test_password_file_must_be_private(self):
        path = self.dir / "pw"
        path.write_text("pim-dev\n")
        path.chmod(0o644)
        with self.assertRaisesRegex(bridge.BridgeError, "chmod 600"):
            bridge.read_password(path)
        path.chmod(0o600)
        self.assertEqual(bridge.read_password(path), "pim-dev")

    def test_setup_writes_private_files_and_a_unit(self):
        config, units = self.dir / "cfg" / "struggles-bridge.toml", self.dir / "units"
        stdin = sys.stdin
        sys.stdin = io.StringIO("pim-dev\n")
        try:
            with redirect_stdout(io.StringIO()):
                code = bridge.main(["setup", "--domain", "pim.test", "--login", "okafor", "--password-stdin",
                                    "--server", "127.0.0.1", "--config", str(config),
                                    "--state", str(self.state_path), "--unit-dir", str(units)])
        finally:
            sys.stdin = stdin
        self.assertEqual(code, 0)
        password = config.with_name("struggles-bridge.password")
        for path in (config, password):
            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o600, path)
        self.assertNotIn("pim-dev", config.read_text())
        unit = (units / "pim-struggles-bridge.service").read_text()
        self.assertIn(" -I ", unit)
        self.assertIn(" run --config ", unit)
        self.assertIn("NoNewPrivileges=yes", unit)
        self.assertEqual(bridge.load_config(config)["server"], "127.0.0.1")


if __name__ == "__main__":
    unittest.main()
