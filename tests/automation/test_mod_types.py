"""Tests for scripts/automation/mod_types.py: TS errors from `claude plugin validate .` become failures."""

from __future__ import annotations

import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path

from .helpers import load

mt = load("mod_types")

ROOT = str(mt.ROOT)

SAMPLE = f"""Validating plugin: {ROOT}\\.claude-plugin\\plugin.json

⚠ Found 1 warning:

  ❯ root: CLAUDE.md at the plugin root is not loaded as project context.

Validating hooks: {ROOT}\\hooks\\mod\\features\\capture.ts

⚠ Found 2 warnings:

  ❯ line 40, column 16: error TS2532: Object is possibly 'undefined'.
  ❯ line 277, column 25: error TS2322: Type '{{ kind: ("composer" | "bridge")[]; }}' is not assignable

Validating hooks: {ROOT}/hooks/mod/tests/tasks.test.ts

⚠ Found 1 warning:

  ❯ line 587, column 34: error TS2304: Cannot find name 'setTimeout'.
"""

CLEAN = f"""Validating plugin: {ROOT}\\.claude-plugin\\plugin.json

⚠ Found 1 warning:

  ❯ root: CLAUDE.md at the plugin root is not loaded as project context.

Validating hooks: {ROOT}\\hooks\\hooks.json

✔ Validation passed with warnings
"""


class ParseTests(unittest.TestCase):
    def test_errors_carry_their_file_line_and_code(self):
        errors = mt.parse(SAMPLE)
        self.assertEqual([(e["file"], e["line"], e["column"], e["code"]) for e in errors], [
            ("hooks/mod/features/capture.ts", 40, 16, "TS2532"),
            ("hooks/mod/features/capture.ts", 277, 25, "TS2322"),
            ("hooks/mod/tests/tasks.test.ts", 587, 34, "TS2304"),
        ])
        self.assertIn("possibly 'undefined'", errors[0]["message"])

    def test_other_warnings_are_not_type_errors(self):
        self.assertEqual(mt.parse(CLEAN), [])

    def test_a_path_outside_the_repository_keeps_its_hooks_part(self):
        self.assertEqual(mt.relative("/elsewhere/plugin/hooks/mod/lib/x.ts"), "hooks/mod/lib/x.ts")


class MainTests(unittest.TestCase):
    def run_main(self, text: str, *extra: str) -> tuple[int, str]:
        with tempfile.TemporaryDirectory() as tmp:
            report = Path(tmp) / "validate.txt"
            report.write_text(text, encoding="utf-8")
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = mt.main(["--report", str(report), *extra])
        return code, out.getvalue()

    def test_type_errors_fail_grouped_by_file(self):
        code, out = self.run_main(SAMPLE)
        self.assertEqual(code, 1)
        self.assertIn("3 type error(s) in 2 file(s)", out)
        self.assertIn("hooks/mod/features/capture.ts", out)
        self.assertIn("587:34 TS2304", out)

    def test_clean_output_passes(self):
        code, out = self.run_main(CLEAN)
        self.assertEqual(code, 0)
        self.assertIn("OK", out)

    def test_json_output(self):
        code, out = self.run_main(SAMPLE, "--json")
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(out)["count"], 3)

    def test_unreadable_report_is_a_usage_error(self):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            code = mt.main(["--report", str(Path(tempfile.gettempdir()) / "no-such-validate-report.txt")])
        self.assertEqual(code, 2)


if __name__ == "__main__":
    unittest.main()
