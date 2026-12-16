"""Tests for bin/pim-web. Run: python3 -I -m unittest discover -s tests -p 'test_*.py'"""

import base64
import hashlib
import importlib.machinery
import importlib.util
import io
import tarfile
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

loader = importlib.machinery.SourceFileLoader("pim_web", str(ROOT / "bin" / "pim-web"))
spec = importlib.util.spec_from_loader("pim_web", loader)
web = importlib.util.module_from_spec(spec)
loader.exec_module(web)


def make_tgz(files, links=()):
    """A gzipped tar with the given {name: bytes} files and symlinks."""
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        for name, target in links:
            info = tarfile.TarInfo(name)
            info.type = tarfile.SYMTYPE
            info.linkname = target
            tar.addfile(info)
    return buf.getvalue()


def sha512(data):
    return base64.b64encode(hashlib.sha512(data).digest()).decode()


RELEASE = make_tgz({
    "package/package.json": b"{}",
    "package/dist/converse.min.js": b"// js",
    "package/dist/converse.min.css": b"/* css */",
    "package/dist/sounds/msg.mp3": b"mp3",
    "package/src/secret.js": b"not served",
})


class Fetch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.out = self.dir / "web"
        self.calls = 0

    def tearDown(self):
        self.tmp.cleanup()

    def lock(self, data=RELEASE, version="1.0.0", url="https://example.test/c.tgz"):
        path = self.dir / "converse.lock"
        path.write_text(f'version = "{version}"\nurl = "{url}"\nsha512 = "{sha512(data)}"\n')
        return path

    def get(self, data):
        def fake(url):
            self.calls += 1
            return data
        return fake

    def test_unpacks_only_dist_and_fills_in_the_domain(self):
        version = web.fetch(self.out, "pim.test", self.lock(), self.get(RELEASE))

        self.assertEqual(version, "1.0.0")
        self.assertEqual((self.out / "dist" / "converse.min.js").read_bytes(), b"// js")
        self.assertTrue((self.out / "dist" / "sounds" / "msg.mp3").is_file())
        self.assertFalse((self.out / "dist" / "package.json").exists())
        self.assertFalse(list(self.out.rglob("secret.js")))
        page = (self.out / "index.html").read_text()
        self.assertIn('const domain = "pim.test";', page)
        self.assertNotIn("@DOMAIN@", page)

    def test_second_run_skips_the_download(self):
        lock = self.lock()
        web.fetch(self.out, "pim.test", lock, self.get(RELEASE))
        web.fetch(self.out, "pim.test", lock, self.get(RELEASE))
        self.assertEqual(self.calls, 1)

    def test_new_version_replaces_the_old_files(self):
        web.fetch(self.out, "pim.test", self.lock(), self.get(RELEASE))
        newer = make_tgz({"package/dist/converse.min.js": b"// new"})
        web.fetch(self.out, "pim.test", self.lock(newer, "2.0.0"), self.get(newer))

        self.assertEqual((self.out / "dist" / "converse.min.js").read_bytes(), b"// new")
        self.assertFalse((self.out / "dist" / "converse.min.css").exists())
        self.assertEqual((self.out / "VERSION").read_text(), "2.0.0\n")

    def test_refuses_a_download_that_does_not_match(self):
        lock = self.lock()
        with self.assertRaisesRegex(web.WebError, "sha512"):
            web.fetch(self.out, "pim.test", lock, self.get(RELEASE + b"x"))
        self.assertFalse((self.out / "dist").exists())

    def test_refuses_links_in_the_archive(self):
        bad = make_tgz({"package/dist/converse.min.js": b"js"},
                       links=[("package/dist/evil", "/etc/passwd")])
        with self.assertRaisesRegex(web.WebError, "link"):
            web.fetch(self.out, "pim.test", self.lock(bad), self.get(bad))

    def test_refuses_paths_that_climb_out(self):
        bad = make_tgz({"package/dist/converse.min.js": b"js",
                        "package/dist/../../../escaped": b"x"})
        with self.assertRaises(tarfile.TarError):
            web.fetch(self.out, "pim.test", self.lock(bad), self.get(bad))
        self.assertFalse(list(self.dir.rglob("escaped")))

    def test_refuses_an_archive_without_converse(self):
        bad = make_tgz({"package/dist/other.js": b"js"})
        with self.assertRaisesRegex(web.WebError, "converse.min.js"):
            web.fetch(self.out, "pim.test", self.lock(bad), self.get(bad))

    def test_refuses_a_bad_domain(self):
        for domain in ("", "pim", "pim.test\"; alert(1); \"", "PIM.TEST", "-x.test"):
            with self.subTest(domain=domain):
                with self.assertRaisesRegex(web.WebError, "domain"):
                    web.fetch(self.out, domain, self.lock(), self.get(RELEASE))

    def test_refuses_a_lock_without_https(self):
        with self.assertRaisesRegex(web.WebError, "https"):
            web.fetch(self.out, "pim.test", self.lock(url="http://example.test/c.tgz"),
                      self.get(RELEASE))

    def test_refuses_a_lock_with_a_bad_hash(self):
        path = self.dir / "converse.lock"
        path.write_text('version = "1"\nurl = "https://x.test/c.tgz"\nsha512 = "abc"\n')
        with self.assertRaisesRegex(web.WebError, "sha512"):
            web.load_lock(path)


class Pin(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.web = Path(self.tmp.name) / "web"
        self.out = Path(self.tmp.name) / "out"
        self.web.mkdir()
        self.out.mkdir()
        (self.web / "index.html").write_text(
            '<script type="module" src="pim.js" integrity="sha384-old"></script> "@DOMAIN@"')
        (self.web / "pim.js").write_text("// plugin v1")

    def tearDown(self):
        self.tmp.cleanup()

    def test_pin_then_the_page_and_plugin_are_written(self):
        value = web.pin(self.web)
        self.assertEqual(value, web.integrity(b"// plugin v1"))
        web.write_page(self.out, "pim.test", self.web)
        self.assertEqual((self.out / "pim.js").read_text(), "// plugin v1")
        self.assertIn(value, (self.out / "index.html").read_text())

    def test_a_changed_plugin_is_refused_until_pinned_again(self):
        web.pin(self.web)
        (self.web / "pim.js").write_text("// plugin v2")
        with self.assertRaisesRegex(web.WebError, "pim-web pin"):
            web.write_page(self.out, "pim.test", self.web)
        self.assertFalse((self.out / "pim.js").exists())

    def test_committed_page_matches_the_committed_plugin(self):
        page = (web.WEB / "index.html").read_text()
        m = web.PIN_RE.search(page)
        self.assertIsNotNone(m)
        self.assertEqual(m.group(2), web.integrity((web.WEB / "pim.js").read_bytes()),
                         "run bin/pim-web pin")


class Lock(unittest.TestCase):
    def test_committed_lock_is_valid(self):
        lock = web.load_lock(web.WEB / "converse.lock")
        self.assertIn(lock["version"], lock["url"])


class Page(unittest.TestCase):
    def test_page_loads_nothing_from_elsewhere(self):
        page = (web.WEB / "index.html").read_text()
        self.assertNotRegex(page, r'(src|href)="(https?:)?//')

    def test_page_keeps_the_rules(self):
        page = (web.WEB / "index.html").read_text()
        for setting in ('allow_registration: false', 'allow_contact_requests: false',
                        'allow_contact_removal: false', 'allow_muc_invitations: false',
                        '"converse-omemo"', 'persistent_store: "sessionStorage"',
                        'clear_cache_on_logout: true', 'locked_domain: domain',
                        'synchronize_availability: false', 'whitelisted_plugins: ["pim"]',
                        'allow_user_trust_override: false'):
            with self.subTest(setting=setting):
                self.assertIn(setting, page)


    def test_plugin_loads_nothing_and_says_the_notice(self):
        plugin = (web.WEB / "pim.js").read_text()
        # XMPP namespaces are http:// names, not addresses; look for ways of loading.
        for loader in ("https://", "import(", "import ", "fetch(", "XMLHttpRequest", "WebSocket",
                       ".src", "src=", "href"):
            with self.subTest(loader=loader):
                self.assertNotIn(loader, plugin)
        self.assertIn("Your teacher won't see your name. For anything serious, message your "
                      "teacher or counselor directly.", plugin)


if __name__ == "__main__":
    unittest.main()
