"""
Static security, privacy, CSP, manifest, service-worker, and JS syntax audit
for Family Shared Calendar PWA.
Runs with zero external dependencies via: python3 -m unittest tests/test_audit.py
"""

import json
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def strip_js_comments_and_strings(src: str) -> str:
    """Remove comments, string/template literals, and regex literals for delimiter checking."""
    out = []
    i = 0
    n = len(src)
    last_sig = ""
    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            i += 2
            while i < n and src[i] != "\n":
                i += 1
        elif ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (src[i] == "*" and src[i + 1] == "/"):
                i += 1
            i += 2
        elif ch == "/" and last_sig in ("", "=", "(", "[", ",", ":", ";", "!", "&", "|", "?", "{", "}", "\n"):
            i += 1
            in_class = False
            while i < n and src[i] != "\n":
                if src[i] == "\\":
                    i += 2
                    continue
                if src[i] == "[":
                    in_class = True
                elif src[i] == "]":
                    in_class = False
                elif src[i] == "/" and not in_class:
                    i += 1
                    while i < n and src[i].isalpha():
                        i += 1
                    break
                i += 1
            out.append(" ")
            last_sig = "r"
        elif ch in ("'", '"', "`"):
            quote = ch
            i += 1
            while i < n:
                if src[i] == "\\":
                    i += 2
                    continue
                if src[i] == quote:
                    i += 1
                    break
                i += 1
            out.append(" ")
            last_sig = "s"
        else:
            out.append(ch)
            if not ch.isspace():
                last_sig = ch
            i += 1
    return "".join(out)


class TestFullStaticAudit(unittest.TestCase):
    def _all_js_files(self):
        files = list((ROOT / "js").rglob("*.js")) + [
            ROOT / "sw.js",
            ROOT / "tests/unit-tests.js",
        ]
        return [p for p in files if p.is_file()]

    def test_required_core_ui_and_pwa_files_exist(self):
        required = [
            "index.html",
            "manifest.webmanifest",
            "sw.js",
            "css/styles.css",
            "icons/icon-192.svg",
            "icons/icon-512.svg",
            "js/app.js",
            "js/holidays.js",
            "js/dateUtils.js",
            "js/recurrence.js",
            "js/conflicts.js",
            "js/storage.js",
            "js/providers/demoSeedData.js",
            "js/providers/localDemoProvider.js",
            "js/providers/googleCalendarProvider.js",
            "js/ui/dom.js",
            "js/ui/icons.js",
            "js/ui/monthView.js",
            "js/ui/timelineView.js",
            "js/ui/familyView.js",
            "js/ui/eventSheet.js",
            "js/ui/settingsSheet.js",
            "tests/unit-tests.js",
            "tests/test-runner.html",
            "README.md",
        ]
        for rel in required:
            self.assertTrue((ROOT / rel).is_file(), f"Missing required file: {rel}")

    def test_all_js_and_sw_files_have_balanced_delimiters(self):
        pairs = {"(": ")", "[": "]", "{": "}"}
        closing = set(pairs.values())
        for path in self._all_js_files():
            src = path.read_text(encoding="utf-8")
            cleaned = strip_js_comments_and_strings(src)
            stack = []
            for ch in cleaned:
                if ch in pairs:
                    stack.append(pairs[ch])
                elif ch in closing:
                    self.assertTrue(stack, f"Unmatched closing {ch!r} in {path.relative_to(ROOT)}")
                    expected = stack.pop()
                    self.assertEqual(ch, expected, f"Mismatched delimiter in {path.relative_to(ROOT)}")
            self.assertEqual(stack, [], f"Unclosed delimiters {stack} in {path.relative_to(ROOT)}")

    def test_no_dangerous_xss_or_eval_sinks(self):
        forbidden_patterns = [
            (r"\binnerHTML\s*=", "innerHTML assignment"),
            (r"\bouterHTML\s*=", "outerHTML assignment"),
            (r"\binsertAdjacentHTML\s*\(", "insertAdjacentHTML"),
            (r"\bdocument\.write\s*\(", "document.write"),
            (r"\beval\s*\(", "eval()"),
            (r"\bnew\s+Function\s*\(", "new Function()"),
        ]
        for path in self._all_js_files():
            src = path.read_text(encoding="utf-8")
            for pattern, label in forbidden_patterns:
                self.assertIsNone(
                    re.search(pattern, src),
                    f"Forbidden {label} found in {path.relative_to(ROOT)}",
                )

    def test_no_persisted_oauth_tokens_or_secrets(self):
        secret_patterns = [
            (r"GOCSPX-[A-Za-z0-9_-]+", "Google OAuth client secret"),
            (r"localStorage\.setItem\([^)]*token", "OAuth token in localStorage"),
            (r"sessionStorage\.setItem\([^)]*token", "OAuth token in sessionStorage"),
        ]
        for path in self._all_js_files():
            src = path.read_text(encoding="utf-8")
            for pattern, label in secret_patterns:
                self.assertIsNone(
                    re.search(pattern, src, re.IGNORECASE),
                    f"Security violation ({label}) in {path.relative_to(ROOT)}",
                )

    def test_google_provider_security_and_api_rules(self):
        src = (ROOT / "js/providers/googleCalendarProvider.js").read_text(encoding="utf-8")
        self.assertIn("encodeURIComponent(", src)
        self.assertIn("If-Match", src)
        self.assertIn("410", src)
        self.assertIn("412", src)
        self.assertIn("401", src)
        self.assertIn("calendar.events", src)
        self.assertIn("calendar.calendarlist.readonly", src)
        self.assertIn("dateTime: null", src)
        self.assertIn("date: null", src)
        self.assertIsNone(re.search(r"setMeta\([^)]*accessToken", src, re.IGNORECASE))

    def test_holidays_2025_to_2028_plus_2029_boundary_coverage(self):
        src = (ROOT / "js/holidays.js").read_text(encoding="utf-8")
        dates = re.findall(r"'(\d{4}-\d{2}-\d{2})':", src)
        for year in ("2025", "2026", "2027", "2028"):
            yr_dates = [d for d in dates if d.startswith(year)]
            self.assertGreaterEqual(len(yr_dates), 16, f"Expected >=16 holidays for {year}")
        self.assertIn("'2026-09-22': '国民の休日'", src)
        self.assertIn("'2027-03-22': '振替休日'", src)
        self.assertIn("'2029-01-01': '元日'", src)

    def test_pwa_manifest_csp_and_service_worker_assets(self):
        # Manifest validation
        manifest = json.loads((ROOT / "manifest.webmanifest").read_text(encoding="utf-8"))
        self.assertIn("name", manifest)
        self.assertEqual(manifest.get("display"), "standalone")
        for icon in manifest.get("icons", []):
            icon_rel = icon["src"].lstrip("./")
            self.assertTrue((ROOT / icon_rel).is_file(), f"Missing manifest icon: {icon_rel}")

        # Strict CSP in index.html & test-runner.html
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        self.assertIn("Content-Security-Policy", html)
        self.assertIn("form-action 'none'", html)
        self.assertIn("worker-src 'self'", html)
        self.assertIn("manifest.webmanifest", html)

        runner_html = (ROOT / "tests/test-runner.html").read_text(encoding="utf-8")
        self.assertIn("Content-Security-Policy", runner_html)

        # Service Worker Google bypass + all APP_SHELL_ASSETS exist on disk
        sw = (ROOT / "sw.js").read_text(encoding="utf-8")
        self.assertIn("googleapis.com", sw)
        self.assertIn("accounts.google.com", sw)
        m = re.search(r"APP_SHELL_ASSETS\s*=\s*\[([\s\S]*?)\]", sw)
        self.assertIsNotNone(m, "APP_SHELL_ASSETS array not found in sw.js")
        assets = re.findall(r"['\"]([^'\"]+)['\"]", m.group(1))
        self.assertGreater(len(assets), 5)
        for asset in assets:
            if asset in ("./", "/"):
                continue
            rel = asset.lstrip("./")
            self.assertTrue((ROOT / rel).is_file(), f"Missing SW precache asset: {asset}")


if __name__ == "__main__":
    unittest.main()
