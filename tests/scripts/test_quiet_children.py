"""No flashing terminal on Windows: the app server and the glia service start every child without a console window."""

import importlib.util
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def load(name: str, path: Path):
    sys.path.insert(0, str(path.parent))
    try:
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec)
        sys.modules[name] = module
        spec.loader.exec_module(module)
        return module
    finally:
        sys.path.remove(str(path.parent))


APP_SERVER = load("app_server_quiet", ROOT / "skills" / "phase-app" / "scripts" / "app_server.py")
GLIA = load("glia_quiet", ROOT / "skills" / "phase-glia" / "scripts" / "glia.py")


class Recorder:
    """Stands in for subprocess.Popen and keeps the keyword arguments each child was started with."""
    calls: list = []

    def __init__(self, *args, **kwargs):
        Recorder.calls.append(kwargs)


class HideChildWindowsTest(unittest.TestCase):
    def setUp(self):
        self.real = subprocess.Popen
        subprocess.Popen = Recorder
        Recorder.calls = []

    def tearDown(self):
        subprocess.Popen = self.real

    def check(self, module):
        module.hide_child_windows(windows=True)
        subprocess.Popen(["git", "status"])
        subprocess.Popen(["git", "status"], creationflags=0x200)  # CREATE_NEW_PROCESS_GROUP is kept
        subprocess.Popen(["cmd"], creationflags=0x10)  # an explicit new console stays visible
        subprocess.Popen(["srv"], creationflags=0x8)  # an explicit detached process is left alone
        flags = [c.get("creationflags") for c in Recorder.calls]
        self.assertEqual(flags, [0x08000000, 0x08000200, 0x10, 0x8])
        wrapped = subprocess.Popen
        module.hide_child_windows(windows=True)  # idempotent: never wrapped twice
        self.assertIs(subprocess.Popen, wrapped)

    def test_app_server(self):
        self.check(APP_SERVER)

    def test_glia(self):
        self.check(GLIA)

    def test_other_systems_untouched(self):
        for module in (APP_SERVER, GLIA):
            module.hide_child_windows(windows=False)
            self.assertIs(subprocess.Popen, Recorder)

    def test_both_copies_agree(self):
        self.assertEqual(APP_SERVER.CREATE_NO_WINDOW, GLIA.CREATE_NO_WINDOW)
        self.assertEqual(APP_SERVER.NEW_CONSOLE_OR_DETACHED, GLIA.NEW_CONSOLE_OR_DETACHED)

    @unittest.skipUnless(sys.platform == "win32", "Windows only")
    def test_real_child_still_returns_output(self):
        subprocess.Popen = self.real
        APP_SERVER.hide_child_windows()
        try:
            out = subprocess.run([sys.executable, "-c", "print('ok')"], capture_output=True, text=True, timeout=60)
            self.assertEqual(out.stdout.strip(), "ok")
        finally:
            subprocess.Popen = self.real


if __name__ == "__main__":
    unittest.main()
