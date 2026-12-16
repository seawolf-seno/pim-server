"""Live test of bin/pim-struggles-bridge against the dev server and OmaMastery.

Fictional accounts only, and a throwaway OmaMastery folder (OMAMASTERY_HOME);
nothing in the teacher's real OmaMastery or systemd setup changes. Needs the dev
server running, slixmpp for the student's side (like the other live tests), and
omamastery installed:

    PIM_FAKE_NOW="2026-11-09 10:00" bin/pim-dev up
    python tests/live_bridge.py

The bridge itself runs with the system python3 -I, as its service does.
"""

import asyncio
import importlib.util
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

spec = importlib.util.spec_from_file_location("live_struggles", Path(__file__).with_name("live_struggles.py"))
wall = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wall)
common = wall.common

ROOT = Path(__file__).resolve().parent.parent
BRIDGE = ROOT / "bin" / "pim-struggles-bridge"
CERT = ROOT / ".dev" / "certs" / "pim.test.crt"
OMAMASTERY = shutil.which("omamastery")


class Bridge:
    """The bridge for Mr. Okafor, with its files in a temporary folder."""

    def __init__(self, tmp):
        self.dir = Path(tmp)
        self.home = self.dir / "omamastery"
        self.home.mkdir()
        self.config, self.state = self.dir / "bridge.toml", self.dir / "state.json"
        self.out = ""
        r = subprocess.run(
            ["/usr/bin/python3", "-I", BRIDGE, "setup", "--domain", "pim.test", "--login", "okafor",
             "--server", "127.0.0.1", "--ca", CERT, "--password-stdin", "--config", self.config,
             "--state", self.state, "--unit-dir", self.dir / "units"],
            input="pim-dev\n", capture_output=True, text=True)
        assert r.returncode == 0, r.stderr

    def add_class(self, folder, pim_id):
        (self.home / folder).mkdir()
        (self.home / folder / "class.toml").write_text(f'name = "Biology"\npim = "{pim_id}"\nsample = true\n')

    def set_omamastery(self, command):
        text = self.config.read_text().splitlines()
        text = [l for l in text if not l.startswith("omamastery =")] + [f"omamastery = {json.dumps(command)}"]
        self.config.write_text("\n".join(text) + "\n")

    def once(self):
        env = dict(os.environ, OMAMASTERY_HOME=str(self.home))
        r = subprocess.run(["/usr/bin/python3", "-I", BRIDGE, "once", "--config", self.config, "--state", self.state],
                           capture_output=True, text=True, env=env, timeout=120)
        self.out += r.stdout + r.stderr
        return r.returncode, r.stdout + r.stderr

    def posts(self, folder="bio-period-2"):
        path = self.home / folder / "struggles.md"
        return [l for l in path.read_text().splitlines() if l.startswith("- ")] if path.exists() else []


async def main():
    results = []
    ok = lambda name: common.ok(name, results)
    if not OMAMASTERY:
        raise AssertionError("omamastery isn't installed")
    wall.reload_module()
    tag = f"{time.time_ns() % 100000}"

    rowan = wall.Student("rteague29")
    await common.connect_all(rowan)

    with tempfile.TemporaryDirectory(dir=ROOT / "build") as tmp:
        b = Bridge(tmp)
        # Start from now: hand over what's already in the dev archive first.
        b.add_class("bio-period-2", "biology")
        code, _ = b.once()
        assert code == 0, b.out
        before = len(b.posts())

        wall.post(rowan, "biology", f"why does the cell membrane let water through {tag}")
        await asyncio.sleep(1)
        code, out = b.once()
        new = b.posts()[before:]
        assert code == 0 and len(new) == 1, (code, out, new)
        assert new[0].startswith("- 2026-11-09 10:0") and new[0].endswith(f"through {tag}"), new
        ok("a post reaches OmaMastery's class (found by its pim id), with the class time")

        code, _ = b.once()
        assert code == 0 and len(b.posts()) == before + 1, "a second pass added it again"
        ok("a second pass adds nothing twice")

        # OmaMastery without the class: held, then handed over once the class is there.
        shutil.rmtree(b.home / "bio-period-2")
        wall.post(rowan, "biology", f"held until the class exists {tag}")
        await asyncio.sleep(1)
        code, out = b.once()
        assert code == 1 and "held" in out and "biology" in out, out
        assert json.loads(b.state.read_text())["held"], "nothing held"
        b.add_class("bio-period-2", "biology")
        code, out = b.once()
        assert code == 0 and any(l.endswith(f"exists {tag}") for l in b.posts()), (out, b.posts())
        assert not json.loads(b.state.read_text())["held"]
        ok("a post for a class OmaMastery lacks is held, then added when the class is there")

        # No omamastery at all: nothing moves, and the post waits on the server.
        b.set_omamastery(str(b.dir / "not-installed"))
        place = json.loads(b.state.read_text())["after"]
        wall.post(rowan, "biology", f"waits for OmaMastery {tag}")
        await asyncio.sleep(1)
        code, out = b.once()
        assert code == 1 and "isn't installed" in out, out
        assert json.loads(b.state.read_text())["after"] == place, "the bridge moved on without OmaMastery"
        b.set_omamastery(OMAMASTERY)
        code, _ = b.once()
        assert code == 0 and any(l.endswith(f"OmaMastery {tag}") for l in b.posts())
        ok("without omamastery the bridge keeps its place, and catches up once it's there")

        # Running as a service never makes the teacher look online.
        env = dict(os.environ, OMAMASTERY_HOME=str(b.home))
        service = subprocess.Popen(["/usr/bin/python3", "-I", BRIDGE, "run", "--config", b.config,
                                    "--state", b.state], env=env, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True)
        try:
            await asyncio.sleep(4)
            seen = rowan.seen.get(common.jid("okafor"), ("offline", ""))[0]
            assert seen == "offline", f"the bridge made Mr. Okafor look {seen}"
        finally:
            service.terminate()
            b.out += service.communicate(timeout=10)[0]
        ok("the bridge never shows the teacher as online")

        # Under systemd: the unit setup wrote is valid, and a transient user unit runs a pass.
        unit = b.dir / "units" / "pim-struggles-bridge.service"
        v = subprocess.run(["systemd-analyze", "--user", "verify", unit], capture_output=True, text=True)
        assert v.returncode == 0, v.stderr
        wall.post(rowan, "biology", f"through systemd {tag}")
        await asyncio.sleep(1)
        r = subprocess.run(["systemd-run", "--user", "--wait", "--collect", "--quiet",
                            f"--setenv=OMAMASTERY_HOME={b.home}", "--setenv=PATH=" + os.environ["PATH"],
                            "/usr/bin/python3", "-I", str(BRIDGE), "once", "--config", str(b.config),
                            "--state", str(b.state)], capture_output=True, text=True, timeout=120)
        assert r.returncode == 0, r.stdout + r.stderr
        assert any(l.endswith(f"systemd {tag}") for l in b.posts())
        ok("its systemd unit verifies, and it runs as a user service (transient unit)")

        logs = "".join((ROOT / ".dev" / f).read_text(errors="replace") for f in ("prosody.log", "prosody.err"))
        for where, text in (("the bridge's output", b.out), ("the server log", logs)):
            assert tag not in text, f"post text in {where}"
        assert not any(s in b.out for s in wall.SCHOOL_LOGINS + wall.SCHOOL_NAMES), "a student in the bridge's output"
        ok("no post text or student in the bridge's output or the server log")

    rowan.disconnect()
    await asyncio.sleep(0.5)
    print(f"{len(results)} live checks passed")


if __name__ == "__main__":
    logging.basicConfig(level=logging.CRITICAL)
    (ROOT / "build").mkdir(exist_ok=True)
    try:
        asyncio.run(main())
    except AssertionError as e:
        print(f"FAIL {e}")
        sys.exit(1)
