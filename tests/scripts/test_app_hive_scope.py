"""Which hives the app shows inside a project (issues #275, #276): the project's own by default, every joined hive
after the person's `app_hives: all`, never more than the project's on a shared screen; `hive_repo` may name several."""

from __future__ import annotations

import json
import re
import tempfile
import unittest
from pathlib import Path

import app_fixtures as fx

app_data = fx.load("app_data")
app_server = fx.load("app_server")


def no_claude(*_args, **_kwargs):
    raise AssertionError("no claude run in these tests")


class HiveScopeTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.base = Path(self._tmp.name).resolve()
        self.world = fx.make_world(self.base)
        self.home = self.world["home"]
        club = self.home / ".neuroflow" / "hives" / "example-lab-club"
        fx.bare_with_clone(self.base, "club", club, {"hive.md": "---\nname: Methods Club\n---\n# Methods Club\n"},
                           url="https://example.org/example-lab/club")
        self.data = app_data.AppData(self.home, sig_ttl=0.0)
        self.project = self.world["project"]

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def ctx(self, screen: bool = False):
        return app_data.Context("c1", self.project, screen)

    def hives(self, screen: bool = False) -> list[str]:
        return [k for k in self.data.levels(self.ctx(screen)) if k.startswith("hive:")]

    def set_user(self, line: str) -> None:
        user = self.home / ".neuroflow" / "user.yaml"
        user.write_text(user.read_text(encoding="utf-8") + line + "\n", encoding="utf-8")

    def drop_card(self) -> None:
        """The project keeps no card in a hive (a personal workspace): only hive_repo links one."""
        fx.write(self.world["hive"] / "projects" / "projects.json", json.dumps({"projects": []}) + "\n")

    def set_hive_repo(self, value: str) -> None:
        config = self.project / ".neuroflow" / "project_config.md"
        text = re.sub(r"^hive_repo: .*$", f"hive_repo: {value}", config.read_text(encoding="utf-8"), flags=re.M)
        config.write_text(text, encoding="utf-8")

    def test_a_project_shows_its_own_hive_and_says_how_many_are_hidden(self) -> None:
        self.assertEqual(self.hives(), ["hive:example-lab-hive"])
        context = self.data.context(self.ctx())
        self.assertEqual(context["hive_scope"], {"mode": "project", "linked": 1, "hidden": 1, "joined": 2})
        self.assertTrue(context["hives"][0]["linked"])

    def test_app_hives_all_shows_every_joined_hive_with_the_projects_first(self) -> None:
        self.set_user("app_hives: all")
        self.assertEqual(self.hives(), ["hive:example-lab-hive", "hive:example-lab-club"])
        context = self.data.context(self.ctx())
        self.assertEqual([(h["key"], h["linked"]) for h in context["hives"]],
                         [("hive:example-lab-hive", True), ("hive:example-lab-club", False)])
        self.assertEqual(context["hive_scope"]["mode"], "all")
        self.assertEqual(context["hive_scope"]["hidden"], 0)
        self.assertEqual(self.data.level(self.ctx(), "hive:example-lab-club").name, "Methods Club")

    def test_a_shared_screen_shows_only_the_projects_hives_and_counts_nothing_else(self) -> None:
        self.set_user("app_hives: all")
        self.assertEqual(self.hives(screen=True), ["hive:example-lab-hive"])
        scope = self.data.context(self.ctx(screen=True))["hive_scope"]
        self.assertEqual((scope["hidden"], scope["joined"]), (0, 0), "a projector never learns of other hives")

    def test_a_project_naming_no_hive_shows_none_and_says_so(self) -> None:
        self.drop_card()
        config = self.project / ".neuroflow" / "project_config.md"
        config.write_text(config.read_text(encoding="utf-8").replace("hive_repo: example-lab/hive\n", ""), encoding="utf-8")
        self.assertEqual(self.hives(), [])
        self.assertEqual(self.data.context(self.ctx())["hive_scope"], {"mode": "project", "linked": 0, "hidden": 2, "joined": 2})

    def test_hive_repo_may_name_several_hives(self) -> None:
        self.drop_card()
        self.set_hive_repo("[example-lab/hive, example-lab/club]")
        self.assertEqual(sorted(self.hives()), ["hive:example-lab-club", "hive:example-lab-hive"])
        self.set_hive_repo("example-lab/club")
        self.assertEqual(self.hives(), ["hive:example-lab-club"])

    def test_the_settings_route_switches_it_and_the_next_context_follows(self) -> None:
        app = app_server.App(self.home, root=self.project, runner=no_claude, agent=None, sync=False, sig_ttl=0.0)
        app.start(port=0)
        try:
            client = fx.Client(app.port, app.token, app.default_ctx.id)
            self.assertEqual([h["key"] for h in client.get("/api/context")[1]["hives"]], ["hive:example-lab-hive"])
            status, written = client.post("/api/settings", {"user": {"app_hives": "all"}})
            self.assertEqual((status, written["user"]), (200, ["app_hives"]))
            self.assertIn("app_hives: all", (self.home / ".neuroflow" / "user.yaml").read_text(encoding="utf-8"))
            keys = [h["key"] for h in client.get("/api/context")[1]["hives"]]
            self.assertEqual(keys, ["hive:example-lab-hive", "hive:example-lab-club"])
            self.assertEqual(client.post("/api/settings", {"user": {"app_hives": "some"}})[0], 400)
            self.assertEqual(client.get("/api/board?level=hive:example-lab-club")[0], 200, "its board opens here")
        finally:
            app.close()


if __name__ == "__main__":
    unittest.main()
