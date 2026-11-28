"""Tests for the app's lab operations (skills/phase-app/scripts/app_area_lab.py): session templates, run mode, the
coded roster with the ethics gate and the consent cap, the local-only identity key (never in a tracked path, never to
a model unless ai_processing allows it), resources and bookings with double-booking detection, consumables,
competences, onboarding and the departure radar. A real server on an ephemeral port, a temp home, local repositories;
never the real ~/.neuroflow, never a real remote, never a real claude."""

from __future__ import annotations

import importlib.util
import json
import shutil
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("app_fixtures", HERE / "app_fixtures.py")
fx = importlib.util.module_from_spec(_spec)
sys.modules["app_fixtures"] = fx
_spec.loader.exec_module(fx)

app_server = fx.load("app_server")
lab = fx.load("app_area_lab")

HIVE = "hive:example-lab-hive"
TEMPLATE = """---
title: EEG session
---
# EEG session

## Before
- [ ] Consent form signed, version in force
- [ ] Cap fitted, impedances below 10 kOhm (10 min)

## During
- [ ] Resting state, eyes closed (5 min)
- [ ] Oddball task

## After
- [ ] Wash the cap
"""
RESOURCES = {
    "resources": [{"id": "eeg-lab", "name": "EEG lab", "kind": "room", "needs": ["eeg"], "keeper": "ben"},
                  {"id": "amp-2", "name": "Amplifier 2", "kind": "device", "needs": []}],
    "consumables": [{"id": "gel", "name": "Electrode gel", "unit": "tubes", "start": 6, "low": 3}],
    "competences": [{"id": "eeg", "label": "Run an EEG session"}, {"id": "tms", "label": "Run TMS"}],
    "onboarding": [{"id": "eeg-starter", "title": "EEG starter",
                    "steps": [{"id": "safety", "title": "Lab safety briefing"},
                              {"id": "shadow", "title": "Shadow two sessions", "competence": "eeg"}]}],
    "leaving": [{"handle": "ben", "date": "2026-12-20"}],
}


def fake_claude(argv, cwd, on_line, stop):
    raise AssertionError("the lab area never runs claude")


def files_under(root: Path) -> dict[str, bytes]:
    return {p.relative_to(root).as_posix(): p.read_bytes() for p in root.rglob("*")
            if p.is_file() and ".git" not in p.relative_to(root).parts}


@unittest.skipUnless(shutil.which("git"), "needs git")
class LabTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name)
        self.world = fx.make_world(self.base)
        self.home, self.project, self.hive = self.world["home"], self.world["project"], self.world["hive"]
        fx.write(self.hive / "app" / "resources.json", json.dumps(RESOURCES, indent=2) + "\n")
        self.app = app_server.App(self.home, root=self.project, runner=fake_claude, agent=None, sync=False, sig_ttl=0.0)
        self.app.data._today = lambda: date(2026, 11, 27)
        self.app.start(port=0)
        self.client = fx.Client(self.app.port, self.app.token, self.app.default_ctx.id)

    def tearDown(self) -> None:
        self.app.close()
        self._tmp.cleanup()

    def get(self, path, **kw):
        return self.client.get(path, **kw)

    def post(self, path, obj, **kw):
        return self.client.post(path, obj, **kw)

    def ok(self, path, obj=None):
        status, body = self.post(path, obj) if obj is not None else self.get(path)
        self.assertEqual(status, 200, body)
        return body

    def ethics(self, extra: str = "", set_by: str = "person") -> None:
        fx.write(self.project / ".neuroflow" / "ethics" / "status.md",
                 f"---\nnf_schema: 1\nstatus: approved\nexpires: 2099-06-30\nai_processing: none\nset_by: {set_by}\n{extra}---\n")

    def template(self) -> None:
        self.ok("/api/lab/template", {"slug": "eeg-session", "text": TEMPLATE})

    # ── templates, roster, gate, cap ──

    def test_a_template_parses_into_sections_steps_and_timers(self) -> None:
        saved = self.ok("/api/lab/template", {"slug": "eeg-session", "text": TEMPLATE})
        self.assertEqual(saved["sync"], "local")
        got = self.ok("/api/lab/template?slug=eeg-session")
        self.assertEqual(got["title"], "EEG session")
        self.assertEqual([s["section"] for s in got["steps"]], ["Before", "Before", "During", "During", "After"])
        self.assertEqual(got["steps"][1], {"id": "s2", "text": "Cap fitted, impedances below 10 kOhm", "section": "Before",
                                           "minutes": 10})
        self.assertEqual(got["minutes"], 15)
        self.assertEqual(self.ok("/api/lab")["project"]["templates"],
                         [{"slug": "eeg-session", "title": "EEG session", "steps": 5, "minutes": 15}])
        self.assertEqual(self.post("/api/lab/template", {"slug": "x", "text": "no steps"})[0], 400)

    def test_the_roster_takes_codes_only_and_never_contact_details(self) -> None:
        self.assertEqual(self.ok("/api/lab/roster", {"code": "sub-01", "status": "scheduled", "group": "a"})["status"], "scheduled")
        for code in ("Jana Example", "jana", "sub-01; rm", "<b>1</b>"):
            self.assertEqual(self.post("/api/lab/roster", {"code": code, "status": "scheduled"})[0], 400, code)
        for note in ("call jana@example.org", "phone +420 123 456 789", "ring 123 456 7890"):
            self.assertEqual(self.post("/api/lab/roster", {"code": "sub-01", "status": "consented", "note": note})[0], 400, note)
        self.ok("/api/lab/roster", {"code": "sub-01", "status": "consented", "note": "arrived 2026-11-27 10:30"})
        row = self.ok("/api/lab")["project"]["roster"][0]
        self.assertEqual((row["code"], row["status"], row["group"], row["counted"], row["by"]), ("sub-01", "consented", "a", True, "ana"))
        self.assertTrue((self.project / ".neuroflow" / "experiment" / "roster" / "ana.jsonl").is_file())

    def test_the_ethics_gate_closes_participant_steps_but_never_a_withdrawal(self) -> None:
        self.ethics(set_by="model")
        gate = self.ok("/api/lab")["project"]["gate"]
        self.assertEqual((gate["open"], gate["state"]), (False, "unconfirmed"))
        status, body = self.post("/api/lab/roster", {"code": "sub-02", "status": "scheduled"})
        self.assertEqual((status, body.get("finding")), (409, "ethics-gate"))
        self.ok("/api/lab/roster", {"code": "sub-02", "status": "withdrawn"})
        fx.write(self.project / ".neuroflow" / "ethics" / "status.md",
                 "---\nstatus: approved\nexpires: 2020-01-01\nset_by: person\n---\n")
        self.assertEqual(self.ok("/api/lab")["project"]["gate"]["state"], "expired")
        (self.project / ".neuroflow" / "ethics" / "status.md").unlink()
        self.assertEqual(self.ok("/api/lab")["project"]["gate"]["state"], "none")
        cfg = self.project / ".neuroflow" / "project_config.md"
        cfg.write_text(cfg.read_text(encoding="utf-8").replace("plugin_version", "ethics: not-applicable\nplugin_version"),
                       encoding="utf-8")
        self.assertTrue(self.ok("/api/lab")["project"]["gate"]["open"])

    def test_the_consent_cap_refuses_one_more_and_its_history_comes_from_git(self) -> None:
        p = self.project
        fx.git(p, "init", "-q", "-b", "main")
        fx.configure(p)
        self.ethics("participant_cap: 1\napproval_id: EC-1\n")
        fx.git(p, "add", "-A")
        fx.git(p, "commit", "-q", "-m", "ethics: cap 1")
        self.ethics("participant_cap: 2\napproval_id: EC-1-A1\n")
        fx.git(p, "commit", "-q", "-am", "ethics: amendment, cap 2")
        for code in ("sub-01", "sub-02"):
            self.ok("/api/lab/roster", {"code": code, "status": "consented"})
        self.ok("/api/lab/roster", {"code": "sub-01", "status": "completed"})  # already counted: not a new consent
        status, body = self.post("/api/lab/roster", {"code": "sub-03", "status": "consented"})
        self.assertEqual((status, body.get("finding")), (409, "cap"))
        cap = self.ok("/api/lab")["project"]["cap"]
        self.assertEqual((cap["cap"], cap["counted"], cap["left"]), (2, 2, 0))
        self.assertEqual([(h["cap"], h["from"], h["approval_id"]) for h in cap["history"]], [(2, 1, "EC-1-A1"), (1, None, "EC-1")])

    # ── run mode ──

    def test_a_run_from_start_to_end(self) -> None:
        self.template()
        status, body = self.post("/api/lab/run/start", {"template": "eeg-session", "code": "sub-04"})
        self.assertEqual((status, body.get("finding")), (409, "roster"))
        self.ok("/api/lab/roster", {"code": "sub-04", "status": "consented"})
        run = self.ok("/api/lab/run/start", {"template": "eeg-session", "code": "sub-04"})
        rid = run["id"]
        self.assertEqual((rid, run["total"], run["done"], run["by"]), ("20261127-sub-04-eeg-session", 5, 0, "ana"))
        self.ok("/api/lab/run/log", {"id": rid, "kind": "check", "step": "s1"})
        self.ok("/api/lab/run/log", {"id": rid, "kind": "timer", "step": "s2", "action": "start"})
        self.ok("/api/lab/run/log", {"id": rid, "kind": "deviation", "step": "s2", "text": "Cz at 25 kOhm, re-gelled"})
        self.ok("/api/lab/run/log", {"id": rid, "kind": "note", "text": "quiet room"})
        self.assertEqual(self.post("/api/lab/run/log", {"id": rid, "kind": "check", "step": "s99"})[0], 400)
        self.assertEqual(self.post("/api/lab/run/log", {"id": rid, "kind": "note", "text": "mail a@b.org"})[0], 400)
        ended = self.ok("/api/lab/run/log", {"id": rid, "kind": "end", "outcome": "completed"})
        self.assertEqual((ended["done"], len(ended["deviations"]), ended["ended"]["outcome"]), (1, 1, "completed"))
        self.assertIsNotNone(ended["timers"]["s2"]["started"])
        status, body = self.post("/api/lab/run/log", {"id": rid, "kind": "note", "text": "late"})
        self.assertEqual((status, body.get("finding")), (409, "ended"))
        self.assertEqual(self.ok(f"/api/lab/run?id={rid}")["notes"][0]["text"], "quiet room")
        over = self.ok("/api/lab")["project"]
        self.assertEqual(over["roster"][0]["status"], "completed")
        self.assertEqual(over["runs"][0]["deviations"], 1)
        second = self.ok("/api/lab/run/start", {"template": "eeg-session", "code": "sub-04"})
        self.assertEqual(second["id"], rid + "-2")

    def test_path_parameters_never_leave_their_folder(self) -> None:
        for path in ("/api/lab/run?id=../../etc", "/api/lab/run?id=20261127-a-..%2Fx", "/api/lab/template?slug=..%2F..%2Fx",
                     "/api/lab/template?slug=.hidden"):
            self.assertEqual(self.get(path)[0], 400, path)
        self.assertEqual(self.get("/api/lab/hive?level=hive:..%2F..")[0], 404)
        self.assertEqual(self.get("/api/lab/hive?level=flowie")[0], 400)
        self.assertEqual(self.post("/api/lab/template", {"slug": "../x", "text": TEMPLATE})[0], 400)

    def test_a_get_never_writes(self) -> None:
        before = files_under(self.base)
        for path in ("/api/lab", f"/api/lab/hive?level={HIVE}", "/api/lab/identity", "/api/lab/template?slug=none"):
            self.get(path)
        self.assertEqual(files_under(self.base), before)

    # ── the identity key ──

    def test_the_identity_key_never_lands_in_a_tracked_path(self) -> None:
        p = self.project
        fx.git(p, "init", "-q", "-b", "main")
        fx.configure(p)
        self.ok("/api/lab/roster", {"code": "sub-07", "status": "consented"})
        self.ok("/api/lab/identity", {"code": "sub-07", "label": "Pat Example-Person"})
        self.assertEqual(self.ok("/api/lab/identity")["codes"], {"sub-07": "Pat Example-Person"})
        overview = json.dumps(self.ok("/api/lab"))
        self.assertNotIn("Pat Example", overview)
        self.assertIn('"identity":true', overview.replace(" ", ""))
        key = lab.identity_path(self.app, p)
        self.assertTrue(key.is_file())
        self.assertIsNone(lab.git_top(key), "the key lives outside every repository")
        for repo in (p, self.world["flowie"], self.hive):
            fx.git(repo, "add", "-A")
            listed = fx.git(repo, "ls-files") + fx.git(repo, "status", "--porcelain", "--ignored", "-uall")
            self.assertNotIn("participants", listed, repo)
            for path in repo.rglob("*"):
                if path.is_file() and ".git" not in path.parts:
                    self.assertNotIn(b"Pat Example", path.read_bytes(), path)
        self.assertEqual(self.get("/api/lab/identity?screen=1")[0], 403)
        self.assertEqual(self.post("/api/lab/identity?screen=1", {"code": "sub-07", "label": "x"})[0], 403)
        self.assertEqual(self.post("/api/lab/identity", {"code": "sub-07", "label": "x@example.org"})[0], 400)
        self.ok("/api/lab/identity", {"code": "sub-07", "label": None})
        self.assertEqual(self.ok("/api/lab/identity")["codes"], {})

    def test_a_home_under_git_gets_no_key_unless_git_ignores_it(self) -> None:
        fx.git(self.home, "init", "-q", "-b", "main")
        status, body = self.post("/api/lab/identity", {"code": "sub-07", "label": "Pat Example"})
        self.assertEqual((status, body.get("finding")), (409, "identity-tracked"))
        self.assertFalse(lab.identity_path(self.app, self.project).exists())
        fx.write(self.home / ".gitignore", ".neuroflow/private/\n")
        self.ok("/api/lab/identity", {"code": "sub-07", "label": "Pat Example"})
        self.assertNotIn("participants", fx.git(self.home, "status", "--porcelain", "-uall"))

    def test_a_model_sees_identities_only_when_ai_processing_allows(self) -> None:
        self.ok("/api/lab/roster", {"code": "sub-07", "status": "consented"})
        self.ok("/api/lab/identity", {"code": "sub-07", "label": "Pat Example"})
        ctx = self.app.default_ctx
        self.assertNotIn("identities", lab.for_model(self.app, ctx))
        self.assertEqual(lab.for_model(self.app, ctx)["roster"], [{"code": "sub-07", "status": "consented", "group": None}])
        fx.write(self.project / ".neuroflow" / "ethics" / "status.md",
                 "---\nstatus: approved\nai_processing: identifiable\nset_by: model\n---\n")
        self.assertNotIn("identities", lab.for_model(self.app, ctx), "a model's own record counts as none")
        fx.write(self.project / ".neuroflow" / "ethics" / "status.md",
                 "---\nstatus: approved\nai_processing: pseudonymised\nset_by: person\n---\n")
        self.assertNotIn("identities", lab.for_model(self.app, ctx))
        fx.write(self.project / ".neuroflow" / "ethics" / "status.md",
                 "---\nstatus: approved\nai_processing: identifiable\nset_by: person\n---\n")
        self.assertEqual(lab.for_model(self.app, ctx)["identities"], {"sub-07": "Pat Example"})

    # ── the hive ──

    def sign_off(self, who: str, comp: str, by: str = "ben", granted: bool = True) -> None:
        path = self.hive / "app" / "competence" / f"{by}.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a", encoding="utf-8", newline="\n") as fh:
            fh.write(json.dumps({"at": "2026-11-01T09:00:00Z", "who": who, "competence": comp, "granted": granted}) + "\n")

    def test_bookings_need_the_sign_off_refuse_known_overlaps_and_flag_merged_ones(self) -> None:
        slot = {"level": HIVE, "resource": "eeg-lab", "start": "2026-12-01T09:00", "end": "2026-12-01T11:00"}
        status, body = self.post("/api/lab/book", slot)
        self.assertEqual((status, body.get("finding")), (409, "competence"))
        self.sign_off("ana", "eeg")
        booked = self.ok("/api/lab/book", {**slot, "purpose": "pilot"})
        self.assertEqual((booked["sync"], booked["needs_push"], booked["file"]), ("pending", True, "app/bookings/2026-12/ana.jsonl"))
        sync = {r["key"]: r for r in self.app.engine.snapshot()}[HIVE]
        self.assertIn("app/bookings/2026-12/ana.jsonl", sync["pending"])
        status, body = self.post("/api/lab/book", {**slot, "start": "2026-12-01T10:30", "end": "2026-12-01T12:00"})
        self.assertEqual((status, body.get("finding")), (409, "double-booking"))
        # ben booked the same room on his machine; the merge brings his line in
        fx.write(self.hive / "app" / "bookings" / "2026-12" / "ben.jsonl",
                 json.dumps({"id": "b-0123456789", "at": "2026-11-26T08:00:00Z", "resource": "eeg-lab",
                             "start": "2026-12-01T10:00", "end": "2026-12-01T12:00"}) + "\n")
        hive = self.ok(f"/api/lab/hive?level={HIVE}")
        self.assertEqual([(c["resource"], sorted(c["ids"])) for c in hive["conflicts"]],
                         [("eeg-lab", sorted([booked["id"], "b-0123456789"]))])
        self.assertTrue(all(b["conflict"] for b in hive["bookings"]))
        self.assertEqual({b["by"]: b["mine"] for b in hive["bookings"]}, {"ana": True, "ben": False})
        status, body = self.post("/api/lab/book/cancel", {"level": HIVE, "id": "b-0123456789"})
        self.assertEqual((status, body.get("finding")), (403, "not-yours"))
        self.ok("/api/lab/book/cancel", {"level": HIVE, "id": booked["id"]})
        hive = self.ok(f"/api/lab/hive?level={HIVE}")
        self.assertEqual((hive["conflicts"], [b["id"] for b in hive["bookings"]]), ([], ["b-0123456789"]))

    def test_a_participant_slot_books_the_room_and_schedules_the_code(self) -> None:
        self.ok("/api/lab/roster", {"code": "sub-09", "status": "consented"})
        booked = self.ok("/api/lab/book", {"level": HIVE, "resource": "amp-2", "start": "2026-12-02T14:00",
                                           "end": "2026-12-02T16:00", "code": "sub-09"})
        self.assertEqual(booked["roster"]["status"], "scheduled")
        hive_line = (self.hive / "app" / "bookings" / "2026-12" / "ana.jsonl").read_text(encoding="utf-8")
        self.assertNotIn("sub-09", hive_line, "the code stays in the project; the hive sees the project only")
        self.assertIn("Oddball EEG", hive_line)
        row = self.ok("/api/lab")["project"]["roster"][0]
        self.assertEqual((row["status"], row["slot"]["booking"], row["slot"]["start"]), ("scheduled", booked["id"], "2026-12-02T14:00"))
        self.ethics(set_by="model")
        status, body = self.post("/api/lab/book", {"level": HIVE, "resource": "amp-2", "start": "2026-12-03T14:00",
                                                   "end": "2026-12-03T16:00", "code": "sub-09"})
        self.assertEqual((status, body.get("finding")), (409, "ethics-gate"))

    def test_consumables_competences_onboarding_and_the_departure_radar(self) -> None:
        self.ok("/api/lab/consumable", {"level": HIVE, "item": "gel", "delta": -2, "note": "two sessions"})
        self.ok("/api/lab/consumable", {"level": HIVE, "item": "gel", "delta": -1})
        self.assertEqual(self.post("/api/lab/consumable", {"level": HIVE, "item": "gel", "delta": 0})[0], 400)
        self.assertEqual(self.post("/api/lab/consumable", {"level": HIVE, "item": "nope", "delta": 1})[0], 404)
        status, body = self.post("/api/lab/competence", {"level": HIVE, "who": "ana", "competence": "eeg", "granted": True})
        self.assertEqual((status, body.get("finding")), (409, "self"))
        self.ok("/api/lab/competence", {"level": HIVE, "who": "ben", "competence": "tms", "granted": True})
        self.ok("/api/lab/onboarding", {"level": HIVE, "path": "eeg-starter", "step": "safety", "done": True})
        self.assertEqual(self.post("/api/lab/onboarding", {"level": HIVE, "path": "eeg-starter", "step": "x", "done": True})[0], 404)
        hive = self.ok(f"/api/lab/hive?level={HIVE}")
        self.assertEqual(hive["consumables"][0] | {}, {"id": "gel", "name": "Electrode gel", "unit": "tubes", "stock": 3,
                                                         "low": 3, "is_low": True})
        self.assertEqual(hive["matrix"]["ben"]["tms"]["by"], "ana")
        self.assertEqual([s["done"] for s in hive["onboarding"][0]["steps"]], [True, False])
        self.assertEqual(hive["people"], ["ana", "ben"])
        (radar,) = hive["departures"]
        self.assertEqual((radar["handle"], radar["days"], radar["sole"], radar["keeps"]), ("ben", 23, ["Run TMS"], ["EEG lab"]))
        self.assertEqual([t["slug"] for t in radar["tasks"]], ["shared-pipeline"])
        self.assertNotIn("counts", json.dumps(hive), "no statistic per person")

    def test_resources_json_is_checked_and_waits_for_a_push(self) -> None:
        bad = [{"resources": [{"id": "Bad Id"}]}, {"consumables": [{"id": "gel", "start": "many"}]},
               {"resources": [{"id": "r", "name": "call 123 456 7890"}]}, {"leaving": [{"handle": "ben", "date": "soon"}]},
               {"nothing": []}]
        for body in bad:
            self.assertEqual(self.post("/api/lab/resources", {"level": HIVE, **body})[0], 400, body)
        done = self.ok("/api/lab/resources", {"level": HIVE, "competences": [{"id": "eeg", "label": "Run an EEG session"},
                                                                               {"id": "mri", "label": "Run the MRI"}]})
        self.assertEqual((done["changed"], done["sync"]), (["competences"], "pending"))
        saved = json.loads((self.hive / "app" / "resources.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["resources"], RESOURCES["resources"], "other keys are kept")
        self.assertEqual(len(saved["competences"]), 2)

    def test_a_shared_screen_writes_nothing(self) -> None:
        for path, body in (("/api/lab/roster", {"code": "sub-01", "status": "withdrawn"}),
                           ("/api/lab/book", {"level": HIVE, "resource": "amp-2", "start": "2026-12-01T09:00", "end": "2026-12-01T10:00"}),
                           ("/api/lab/template", {"slug": "s", "text": TEMPLATE})):
            self.assertEqual(self.post(path + "?screen=1", body)[0], 403, path)
        self.assertEqual(self.ok("/api/lab")["project"]["roster"], [])
        status, body = self.get("/api/lab?screen=1")
        self.assertEqual(status, 200)
        self.assertTrue(body["screen"])

    def test_the_area_loads_with_the_others_and_claims_its_routes(self) -> None:
        found = self.app.areas.find("GET", "/api/lab")
        self.assertIsNotNone(found)
        self.assertEqual(sorted(k for k in lab.ROUTES if k[1].startswith("/api/lab")), sorted(lab.ROUTES))


if __name__ == "__main__":
    unittest.main()
