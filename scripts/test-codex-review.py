import json
from pathlib import Path
import subprocess
import unittest

GATE = Path(__file__).resolve().parents[1] / ".github/codex-review.jq"
SHA = "a" * 40


def summary(sha=SHA, *, clean=True, author=199175422, status="completed", id=100):
    review = {"commit_sha": sha, "status": status, "has_any_findings": not clean,
              "has_unresolved_findings": not clean}
    return {"id": id, "user": {"id": author, "type": "Bot"},
            "body": "<!-- codex-pull-request-review-summary -->\n"
                    "<!-- codex-review-state:v1 " + json.dumps({"code_review": review}) + " -->"}


def evaluate(*comments):
    result = subprocess.run(["jq", "-er", "--arg", "sha", SHA, "-f", str(GATE)],
                            input=json.dumps([list(comments)]), capture_output=True, text=True, check=True)
    return result.stdout.strip()


class CodexReviewTests(unittest.TestCase):
    def test_ready_or_retarget_restarts_pr_checks(self):
        workflow = GATE.parent / "workflows/pr-checks.yml"
        self.assertRegex(workflow.read_text(),
                         r"(?m)^  pull_request:\n    types: \[.*ready_for_review.*, edited.*\]")

    def test_exact_clean(self):
        self.assertEqual(evaluate(summary()), "clean")

    def test_missing_stale_spoof_pending(self):
        for comments in [(), (summary(sha="b" * 40),), (summary(author=1),), (summary(status="running"),)]:
            with self.subTest(comments=comments):
                self.assertEqual(evaluate(*comments), "waiting")

    def test_findings_and_newer_review(self):
        self.assertEqual(evaluate(summary(clean=False)), "blocked")
        self.assertEqual(evaluate(summary(id=1), summary(clean=False, id=2)), "blocked")
        self.assertEqual(evaluate(summary(id=1), summary(sha="b" * 40, id=2)), "waiting")


if __name__ == "__main__":
    unittest.main()
