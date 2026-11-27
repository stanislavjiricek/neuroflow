"""Tests for skills/neuroflow-core/scripts/recall.py (stdlib unittest, temporary folders, no network)."""

import importlib.util
import io
import json
import os
import sqlite3
import tempfile
import time
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("recall", ROOT / "skills" / "neuroflow-core" / "scripts" / "recall.py")
recall = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(recall)

HAS_FTS5 = recall.fts5_available()


def write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def run(*argv: str) -> tuple[int, dict]:
    out, err = io.StringIO(), io.StringIO()
    with redirect_stdout(out), redirect_stderr(err):
        code = recall.main([*argv, "--json"])
    text = out.getvalue()
    return code, (json.loads(text) if text.strip() else {"stderr": err.getvalue()})


class Fixture:
    """A home folder with a flowie and a hive, and a project, all in a temporary folder."""

    def __init__(self, tmp: str):
        base = Path(tmp)
        self.home = base / "home"
        self.project = base / "work" / "oddball"
        self.nf = self.project / ".neuroflow"
        self.flowie = self.home / ".neuroflow" / "flowie"
        self.hive = self.home / ".neuroflow" / "hives" / "example-lab-hive"
        write(self.nf / "project_config.md", "---\nnf_schema: 1\nproject_name: Oddball\nactive_phase: data-analyze\n---\n")
        (self.project / ".git").mkdir(parents=True)
        write(self.nf / "data-analyze" / "analysis-plan.md",
              "# Analysis plan\n\n## Multiple comparisons\n\nWe correct with FDR (Benjamini-Hochberg) across electrodes.\n\n"
              "## Referencing\n\nAverage reference after ICA.\n")
        write(self.nf / "reasoning" / "data-analyze.jsonl",
              json.dumps({"statement": "Use FDR across electrodes", "source": "command:data-analyze | 2026-10-07",
                          "reasoning": "Cluster tests would blur per-electrode effects", "at": "2026-10-07T12:00:00Z"}) + "\n"
              + json.dumps({"statement": "Epochs from -200 to 800 ms", "source": "command:data-analyze | 2026-10-08",
                            "reasoning": "The P300 window ends before 800 ms", "at": "2026-10-08T09:00:00Z"}) + "\n")
        write(self.nf / "sessions" / "2026-10-07.md", "## 10:00 — [data-analyze] baseline correction chosen\n")
        write(self.nf / "review" / "review-confidential.md", "# Referee report\n\nThe confidential manuscript on zebrafinch song.\n")
        write(self.nf / "paper" / "xray-2026-10-07.md", "# X-ray\n\nSentence critique of zebrafinch draft.\n")
        write(self.nf / "wiki" / ".pending" / "2026-10-07-card.md", "---\ntitle: zebrafinch card\n---\nPending zebrafinch card.\n")
        write(self.nf / "fails" / "core.md", "- 2026-10-07 — [paper] zebrafinch failure\n")
        write(self.nf / "data" / "raw" / "notes.md", "# raw\n\nzebrafinch raw data notes\n")
        write(self.nf / "wiki" / "pages" / "methods" / "ica.md", "---\ntitle: ICA blink removal\n---\nRemove blink components with ICA.\n")
        write(self.flowie / "wiki" / "pages" / "concepts" / "oscillations.md",
              "---\ntitle: Theta oscillations\n---\n# Theta oscillations\n\nTheta oscillations support memory encoding.\n")
        write(self.flowie / "ideas.md", "# Ideas\n\n## Closed-loop stimulation\n\nPhase-locked stimulation during theta oscillations.\n")
        write(self.flowie / "wellbeing" / "2026-10-07.md", "# Check-in\n\nzebrafinch tired\n")
        write(self.flowie / "profile.md", "# Profile\n\n## Stances\n\nzebrafinch stance\n")
        write(self.hive / "hive.md", "# Example lab\n\n## Active research directions\n\n- Theta oscillations in closed-loop paradigms\n")
        write(self.hive / "members.md", "| name | email |\n|---|---|\n| A. Person | zebrafinch@example.org |\n")
        write(self.hive / "tasks" / "active" / "rerun-ica.md", "---\ntitle: Rerun ICA\n---\nRerun ICA with the new montage.\n")

    def args(self) -> list[str]:
        return ["--project", str(self.project), "--home", str(self.home)]


@unittest.skipUnless(HAS_FTS5, "this Python's SQLite has no FTS5")
class RecallTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.fx = Fixture(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def query(self, text: str, *extra: str) -> tuple[int, dict]:
        return run("query", text, *self.fx.args(), *extra)

    def test_build_indexes_every_level_with_its_tier(self):
        code, result = run("build", *self.fx.args())
        self.assertEqual(code, 0)
        self.assertEqual(set(result["by_level"]), {"project", "flowie", "hive"})
        self.assertTrue((self.fx.home / ".neuroflow" / "index" / "recall.sqlite").is_file())
        con = sqlite3.connect(str(self.fx.home / ".neuroflow" / "index" / "recall.sqlite"))
        rows = con.execute("SELECT level, tier, path, heading, line, hash FROM chunks").fetchall()
        con.close()
        paths = {row[2] for row in rows}
        self.assertIn(".neuroflow/data-analyze/analysis-plan.md", paths)
        self.assertIn("~/.neuroflow/flowie/ideas.md", paths)
        self.assertIn("~/.neuroflow/hives/example-lab-hive/hive.md", paths)
        tiers = {row[2]: row[1] for row in rows}
        self.assertEqual(tiers[".neuroflow/sessions/2026-10-07.md"], "local")
        self.assertEqual(tiers[".neuroflow/data-analyze/analysis-plan.md"], "team")
        self.assertEqual(tiers["~/.neuroflow/flowie/ideas.md"], "flowie")
        headings = {row[3] for row in rows if row[2] == ".neuroflow/data-analyze/analysis-plan.md"}
        self.assertEqual(headings, {"Multiple comparisons", "Referencing"})
        self.assertTrue(all(len(row[5]) == 16 for row in rows))

    def test_every_reasoning_line_is_its_own_record(self):
        run("build", *self.fx.args())
        code, result = self.query("epochs window")
        self.assertEqual(code, 0)
        top = result["hits"][0]
        self.assertEqual((top["path"], top["line"], top["heading"]), (".neuroflow/reasoning/data-analyze.jsonl", 2, "Epochs from -200 to 800 ms"))

    def test_never_indexed_paths_stay_out(self):
        run("build", *self.fx.args())
        code, result = self.query("zebrafinch")
        self.assertEqual(code, 1, result)
        self.assertEqual(result["hits"], [])

    def test_the_allowlist(self):
        never = {
            "project": ["review/r.md", "paper/xray-2026-10-07.md", "wiki/.pending/card.md", "fails/core.md",
                        "data/raw/x.md", "sourcedata/x.md", "flowie/x.md", "reasoning/old.json"],
            "flowie": ["wellbeing/2026-10-07.md", "profile.md", "projects/p.md", "meetings/m.md", "wiki/raw/paper.md",
                       "wiki/.pending/c.md", "sync.json"],
            "hive": ["members.md", "projects/p.md", "errata/d.md", "wiki/.pending/c.md", "wiki/raw/x.md"],
        }
        indexed = {
            "project": ["data-analyze/analysis-plan.md", "reasoning/general.jsonl", "wiki/pages/methods/ica.md", "sessions/2026-10-07.md",
                        "tasks/active/t.md", "paper/paper-ledger.md"],
            "flowie": ["wiki/index.md", "ideas.md", "ideas-inbox.md", "tasks/inbox/t.md", "notes/n.md"],
            "hive": ["wiki/pages/x.md", "tasks/done/t.md", "meetings/2026-10-07-lab.md", "hive.md", "ideas.md"],
        }
        for level, paths in never.items():
            for rel in paths:
                self.assertFalse(recall.is_indexed(level, rel), f"{level}: {rel}")
        for level, paths in indexed.items():
            for rel in paths:
                self.assertTrue(recall.is_indexed(level, rel), f"{level}: {rel}")
        # review/ and wellbeing/ never reach the index, also through a full build.
        run("build", *self.fx.args())
        con = sqlite3.connect(str(self.fx.home / ".neuroflow" / "index" / "recall.sqlite"))
        paths = [row[0] for row in con.execute("SELECT path FROM chunks")]
        con.close()
        self.assertFalse([path for path in paths if "/review/" in path or "/wellbeing/" in path or path.endswith("profile.md")])

    def test_incremental_update_and_deletion(self):
        run("build", *self.fx.args())
        code, result = run("update", *self.fx.args())
        self.assertEqual((code, result["added"], result["changed"], result["removed"]), (0, 0, 0, 0))
        plan = self.fx.nf / "data-analyze" / "analysis-plan.md"
        plan.write_text("# Analysis plan\n\n## Multiple comparisons\n\nPermutation cluster test across sensors.\n", encoding="utf-8")
        os.utime(plan, ns=(time.time_ns(), time.time_ns() + 5_000_000_000))
        write(self.fx.nf / "notes" / "lab-talk.md", "# Lab talk\n\nSpindle density in sleep recordings.\n")
        (self.fx.flowie / "ideas.md").unlink()
        code, result = run("update", *self.fx.args())
        self.assertEqual((result["added"], result["changed"], result["removed"]), (1, 1, 1))
        self.assertEqual(self.query("spindle density")[1]["hits"][0]["path"], ".neuroflow/notes/lab-talk.md")
        self.assertEqual(self.query("permutation cluster")[1]["hits"][0]["path"], ".neuroflow/data-analyze/analysis-plan.md")
        self.assertEqual(self.query("Benjamini Hochberg", "--scope", "project")[0], 1)  # the old text is gone
        self.assertEqual(self.query("stimulation phase-locked", "--scope", "flowie")[0], 1)

    def test_a_touched_file_with_the_same_content_is_not_reindexed(self):
        run("build", *self.fx.args())
        plan = self.fx.nf / "data-analyze" / "analysis-plan.md"
        os.utime(plan, ns=(time.time_ns(), time.time_ns() + 5_000_000_000))
        code, result = run("update", *self.fx.args())
        self.assertEqual((result["changed"], result["unchanged"] > 0), (0, True))

    def test_every_query_updates_first_unless_told_not_to(self):
        run("build", *self.fx.args())
        write(self.fx.nf / "notes" / "new.md", "# New\n\nGamma bursts in hippocampus.\n")
        self.assertEqual(self.query("gamma bursts", "--no-update")[0], 1)
        code, result = self.query("gamma bursts")
        self.assertEqual(code, 0)
        self.assertEqual(result["updated"]["added"], 1)

    def test_a_removed_project_drops_out(self):
        run("build", *self.fx.args())
        (self.fx.nf / "project_config.md").unlink()
        code, result = run("update", "--project", str(self.fx.home), "--home", str(self.fx.home))
        self.assertNotIn("project", result["by_level"])

    def test_scope_keeps_the_flowie_out(self):
        run("build", *self.fx.args())
        levels = lambda scope: {hit["level"] for hit in self.query("theta oscillations", "--scope", scope)[1]["hits"]}
        self.assertEqual(levels("all"), {"flowie", "hive"})
        self.assertEqual(levels("hive"), {"hive"})
        self.assertEqual(levels("flowie"), {"flowie"})
        self.assertEqual(levels("project"), set())
        self.assertEqual({hit["level"] for hit in self.query("ICA", "--scope", "project")[1]["hits"]}, {"project"})

    def test_another_projects_memory_is_never_returned(self):
        other = Path(self._tmp.name) / "work" / "other"
        write(other / ".neuroflow" / "project_config.md", "---\nnf_schema: 1\nproject_name: Other\n---\n")
        write(other / ".neuroflow" / "ideation" / "idea.md", "# Idea\n\nMicrosaccade rates in reading.\n")
        run("build", "--project", str(other), "--home", str(self.fx.home))
        self.assertEqual(run("query", "microsaccade rates", "--project", str(other), "--home", str(self.fx.home))[0], 0)
        self.assertEqual(self.query("microsaccade rates", "--no-update")[0], 1)

    def test_inflected_czech_word_with_diacritics_through_the_trigram_table(self):
        write(self.fx.nf / "data-preprocess" / "rozhodnuti.md",
              "# Rozhodnutí\n\n## Reference\n\nPoužili jsme průměrnou referenci přes všechny elektrody.\n")
        code, result = self.query("elektrodách")
        self.assertEqual(code, 0, result)
        top = result["hits"][0]
        self.assertEqual(top["path"], ".neuroflow/data-preprocess/rozhodnuti.md")
        self.assertEqual(top["via"], ["trigram"])  # the word table knows no Czech inflection
        self.assertEqual(self.query("průměrné elektrodách")[1]["hits"][0]["path"], ".neuroflow/data-preprocess/rozhodnuti.md")
        # Without diacritics the same.
        self.assertEqual(self.query("elektrodach")[1]["hits"][0]["path"], ".neuroflow/data-preprocess/rozhodnuti.md")

    def test_english_stemming_through_the_words_table(self):
        write(self.fx.nf / "experiment" / "design.md", "# Design\n\n## Stimuli\n\nThe participant was stimulated with flashing checkerboards.\n")
        code, result = self.query("stimulating flashes")
        self.assertEqual(code, 0)
        top = result["hits"][0]
        self.assertEqual(top["path"], ".neuroflow/experiment/design.md")
        self.assertIn("words", top["via"])

    def test_threshold_snippet_budget_and_stats(self):
        run("build", *self.fx.args())
        code, result = self.query("theta oscillations memory encoding", "--k", "3", "--max-chars", "120", "--min-score", "0.5", "--min-terms", "2")
        self.assertEqual(code, 0)
        self.assertLessEqual(len(result["hits"]), 3)
        self.assertTrue(all(hit["score"] >= 0.5 and hit["matched"] >= 2 for hit in result["hits"]))
        self.assertLessEqual(sum(len(hit["snippet"]) for hit in result["hits"]), 120 + 3 * 80)
        self.assertEqual(self.query("theta", "--min-terms", "2", "--min-score", "0.99")[0], 0)  # one word: one is enough
        code, stats = run("stats", *self.fx.args())
        self.assertEqual(code, 0)
        self.assertTrue(stats["fts5"])
        self.assertGreater(stats["bytes"], 0)
        self.assertIsNotNone(stats["updated_at"])

    def test_an_update_past_its_budget_stops_and_goes_on_next_time(self):
        code, result = self.query("theta", "--update-ms", "0")
        self.assertTrue(result["updated"]["partial"])
        code, result = run("update", *self.fx.args())
        self.assertFalse(result["partial"])
        self.assertGreater(result["added"], 0)

    def test_unknown_backend_is_a_usage_error(self):
        code, result = run("stats", *self.fx.args(), "--backend", "embeddings")
        self.assertEqual(code, 2)
        self.assertIn("only fts", result["stderr"])

    def test_no_project_searches_flowie_and_hive(self):
        run("build", "--project", str(self.fx.home), "--home", str(self.fx.home))
        code, result = run("query", "theta oscillations", "--project", str(self.fx.home), "--home", str(self.fx.home))
        self.assertEqual(code, 0)
        self.assertIsNone(result["project"])


class Fts5CheckTest(unittest.TestCase):
    def test_fts5_is_probed(self):
        self.assertIsInstance(recall.fts5_available(), bool)

    def test_missing_fts5_is_a_clear_error(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(recall, "fts5_available", return_value=False):
            code, result = run("query", "theta", "--home", tmp, "--project", tmp)
        self.assertEqual(code, 2)
        self.assertEqual(result["error"], "fts5-missing")
        self.assertIn("FTS5", result["message"])
        self.assertFalse((Path(tmp) / ".neuroflow" / "index").exists())


class TextTest(unittest.TestCase):
    def test_fold_and_stem(self):
        self.assertEqual(recall.fold("Průměrné Elektrody"), "prumerne elektrody")
        self.assertEqual(recall.stem("elektrodach"), "elektrod")
        self.assertEqual(recall.stem("ica"), "ica")

    def test_chunking_by_heading_ignores_fenced_hashes(self):
        chunks = recall.chunk_markdown("---\ntitle: Plan\n---\nIntro.\n\n# A\n\n```\n# not a heading\n```\n\n## B\n\ntext\n", "file")
        self.assertEqual([heading for heading, _, _ in chunks], ["Plan", "A", "B"])
        self.assertIn("# not a heading", chunks[1][2])

    def test_long_sections_are_split(self):
        chunks = recall.chunk_markdown("# Long\n\n" + "\n\n".join("word " * 200 for _ in range(10)), "file")
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(body) <= recall.MAX_CHUNK for _, _, body in chunks))
        self.assertEqual(chunks[1][0], "Long (2)")


if __name__ == "__main__":
    unittest.main()
