"""Skip APK releases only when the last stable tag differs by known maintenance files."""

import json
import os
import re
import subprocess
from pathlib import PurePosixPath

GOVERNANCE_PATHS = {
    ".github/codex-review.jq", ".github/dependabot.yml", ".github/dependabot.yaml",
    ".github/workflows/auto-pr.yml", ".github/workflows/codex-merge-gate.yml",
    ".github/workflows/pr-checks.yml", "AGENTS.md", "branch-protection.json",
    "scripts/codex-review-gate.py", "scripts/test-codex-review.py",
    "scripts/release-eligibility.py", "scripts/test-release-eligibility.py",
}
VALIDATION_SCRIPTS = {"check:codex-gate", "check:release-eligibility", "check:required"}
RELEASE_WORKFLOW = ".github/workflows/release.yml"

# A one-time exact transformation of the existing release workflow is the
# only release.yml change considered maintenance. Other edits remain eligible.
INSERT = '      - name: Determine release eligibility\n        id: eligibility\n        env:\n          RELEASE_EVENT: ${{ github.event_name }}\n        run: python3 scripts/release-eligibility.py\n\n'
SETUP = '      - name: Setup Node\n'
COMPUTE = '      - name: Compute next version\n'
CONDITION = "        if: steps.eligibility.outputs.release == 'true'\n"


def install_guard(previous):
    if previous.count(SETUP) != 1 or previous.count(COMPUTE) != 1 or INSERT in previous:
        return None
    return previous.replace(SETUP, INSERT + SETUP + CONDITION, 1).replace(COMPUTE, COMPUTE + CONDITION, 1)


def validation_scripts_only(previous, current):
    before, after = json.loads(previous), json.loads(current)
    for value in (before, after):
        scripts = value.get("scripts")
        if not isinstance(scripts, dict):
            return False
        for key in VALIDATION_SCRIPTS:
            scripts.pop(key, None)
    return before == after


def maintenance_path(path):
    p = PurePosixPath(path)
    return (path in GOVERNANCE_PATHS or path.startswith("docs/")
            or (p.parts[0] == "client" and "__tests__" in p.parts))


def should_release(event, paths, read_before, read_after):
    if event != "push":
        return True
    for path in paths:
        if maintenance_path(path):
            continue
        if path == "package.json" and validation_scripts_only(read_before(path), read_after(path)):
            continue
        if path == RELEASE_WORKFLOW and install_guard(read_before(path)) == read_after(path):
            continue
        return True
    return False


def git(*args):
    return subprocess.check_output(["git", *args], text=True, timeout=30)


def eligible(event, read_git=git):
    if event != "push":
        return True
    try:
        # Compare from the latest stable tag reachable from HEAD, not just
        # the previous push: never skip unreleased app changes in earlier pushes.
        tags = read_git("tag", "--merged", "HEAD", "--list", "v*", "--sort=-v:refname").splitlines()
        base = next((tag for tag in tags if re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag)), None)
        if base is None:
            return True
        paths = [p for p in read_git("diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--").split("\0") if p]
        return should_release(event, paths, lambda p: read_git("show", f"{base}:{p}"),
                              lambda p: read_git("show", f"HEAD:{p}"))
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as exc:
        # Unknown or unavailable comparison must not suppress existing releases.
        print(f"::warning::Release classification unavailable: {type(exc).__name__}; preserving release behavior")
        return True


if __name__ == "__main__":
    decision = eligible(os.environ.get("RELEASE_EVENT", ""))
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"release={str(decision).lower()}", file=output)
    print("Release eligible" if decision else "Maintenance-only changes; no APK tag required")
