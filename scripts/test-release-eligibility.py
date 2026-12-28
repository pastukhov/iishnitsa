"""Release eligibility regressions: preserve release paths except proven maintenance."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock

spec = importlib.util.spec_from_file_location("eligibility", Path(__file__).with_name("release-eligibility.py"))
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)


class ReleaseEligibilityTests(unittest.TestCase):
    def decision(self, paths, before=None, after=None, event="push"):
        return gate.should_release(event, paths, (before or {}).__getitem__, (after or {}).__getitem__)

    def test_maintenance(self):
        self.assertFalse(self.decision(["AGENTS.md", "docs/guide.md", "branch-protection.json",
                                       ".github/workflows/pr-checks.yml", "client/lib/__tests__/agent.test.ts",
                                       "scripts/test-release-eligibility.py"]))

    def test_app_dependencies_and_packaging(self):
        for path in ("client/App.tsx", "app.json", "package-lock.json", "assets/logo.png",
                     ".github/workflows/apk-build.yml", "scripts/build.js", "scripts/sync-prompts.js"):
            with self.subTest(path=path):
                self.assertTrue(self.decision(["docs/guide.md", path]))

    def test_package_validation_only(self):
        old = {"scripts": {"build": "build", "check:required": "old"}, "dependencies": {"one": "1"}}
        new = {"scripts": {"build": "build", "check:required": "new", "check:release-eligibility": "test"},
               "dependencies": {"one": "1"}}
        self.assertFalse(self.decision(["package.json"], {"package.json": json.dumps(old)}, {"package.json": json.dumps(new)}))
        for altered in (dict(new, dependencies={"one": "2"}), dict(new, scripts={"build": "different"})):
            self.assertTrue(self.decision(["package.json"], {"package.json": json.dumps(old)}, {"package.json": json.dumps(altered)}))

    def test_release_workflow_bootstrap_only(self):
        path = gate.RELEASE_WORKFLOW
        current = (Path(__file__).resolve().parents[1] / path).read_text()
        before = current.replace(gate.INSERT, "").replace(gate.CONDITION, "")
        self.assertEqual(gate.install_guard(before), current)
        self.assertFalse(self.decision([path], {path: before}, {path: current}))
        self.assertTrue(self.decision([path], {path: before}, {path: current + "# other change\n"}))
        self.assertTrue(self.decision([path], {path: current}, {path: current + "# later edit\n"}))

    def test_manual_and_no_stable_tag(self):
        read = Mock(side_effect=AssertionError("manual must not read git"))
        self.assertTrue(gate.eligible("workflow_dispatch", read))
        self.assertTrue(gate.eligible("push", Mock(return_value="v2.0.0-beta\n")))

    def test_unreleased_earlier_app_change_from_tag_is_eligible(self):
        calls = []
        def read(*args):
            calls.append(args)
            if args[0] == "tag":
                return "v3.0.0-beta\nv2.0.0\n"
            if args[0] == "diff":
                self.assertEqual(args[4], "v2.0.0")
                return "client/App.tsx\0docs/guide.md\0"
            raise AssertionError(args)
        self.assertTrue(gate.eligible("push", read))
        self.assertEqual(len(calls), 2)

    def test_real_git_history_mixed_pushes(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp)
            def run(*args):
                return subprocess.check_output(["git", "-C", tmp, *args], text=True, stderr=subprocess.DEVNULL)
            def commit(path, contents, subject):
                dest = repo / path
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_text(contents)
                run("add", path)
                run("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", subject)
            run("init", "-q")
            commit("client/App.tsx", "app v1", "feat: app")
            run("tag", "v1.0.0")
            commit("docs/guide.md", "docs", "docs: update")
            self.assertFalse(gate.eligible("push", run))
            commit("client/App.tsx", "app v2", "fix: app")
            commit("docs/guide.md", "more docs", "docs: update")
            self.assertTrue(gate.eligible("push", run))
            run("tag", "v1.0.1")
            commit("docs/guide.md", "maintenance", "docs: update")
            self.assertFalse(gate.eligible("push", run))

    def test_failure_does_not_skip_release(self):
        self.assertTrue(gate.eligible("push", Mock(side_effect=subprocess.CalledProcessError(1, "git"))))
        read = Mock(side_effect=["v2.0.0\n", "package.json\0", "invalid", "{}"]) 
        self.assertTrue(gate.eligible("push", read))


if __name__ == "__main__":
    unittest.main()
