"""Publish a trusted exact-head commit status from base-branch code only."""
import json
import os
import re
import subprocess
import time
from urllib.parse import urlencode

BOT = 199175422  # chatgpt-codex-connector[bot]
HEADER = '<!-- codex-pull-request-review-summary -->'
PREFIX = '<!-- codex-review-state:v1 '


def status(comments, sha):
    summaries = []
    for comment in comments:
        user = comment.get('user') or {}
        if user.get('id') != BOT or user.get('type') != 'Bot':
            continue
        lines = (comment.get('body') or '').splitlines()
        if not lines or lines[0] != HEADER:
            continue
        if len(lines) < 2 or not lines[1].startswith(PREFIX) or not lines[1].endswith(' -->'):
            return 'blocked'
        try:
            state = json.loads(lines[1][len(PREFIX):-4])['code_review']
        except (KeyError, ValueError, TypeError):
            return 'blocked'
        if not isinstance(state, dict):
            return 'blocked'
        if state.get('commit_sha') == sha:
            summaries.append(state)
    if not summaries:
        return 'waiting'
    if len(summaries) != 1:
        return 'blocked'
    review, = summaries
    if review.get('status') in ('failed', 'cancelled', 'canceled', 'error'):
        return 'blocked'
    if review.get('status') != 'completed':
        return 'waiting'
    return 'passed' if (review.get('has_unresolved_findings') is False
                        and review.get('has_any_findings') is False) else 'blocked'


def wait(repo, number, sha, attempts=60):
    endpoint = f'repos/{repo}/issues/{number}/comments?per_page=100'
    print(f'Waiting for Codex on PR #{number}, revision {sha}', flush=True)
    for attempt in range(attempts):
        try:
            pages = api_pages(endpoint)
            result = status((item for page in pages for item in page), sha)
        except (OSError, subprocess.SubprocessError, ValueError):
            print('Unable to read review, retrying.', flush=True)
        else:
            if result == 'passed':
                if no_open_review_threads(repo, number):
                    print('Codex review completed and all review threads resolved.')
                    return 0
                print('Waiting for review threads to be resolved.', flush=True)
            if result == 'blocked':
                print('::error::Check Codex findings, review status and summary format.')
                return 1
        if attempt + 1 < attempts:
            time.sleep(15)
    print('::error::No completed Codex review for this revision. Request @codex review on the PR.')
    return 1


CONTEXT = 'Codex review'
EXPECTED_CI = {
    '.github/workflows/pr-checks.yml': ('PR Checks', {'base-up-to-date','lint','typecheck','format','providers-mock','test','commitlint'}),
}



def api_json(endpoint):
    return json.loads(subprocess.check_output(['gh', 'api', endpoint], timeout=30))


def decode_pages(raw):
    # gh versions without --slurp emit successive JSON documents.
    decoder = json.JSONDecoder()
    documents = []
    remaining = raw.lstrip()
    while remaining:
        item, end = decoder.raw_decode(remaining)
        documents.append(item)
        remaining = remaining[end:].lstrip()
    return documents


def api_pages(endpoint):
    return decode_pages(subprocess.check_output(
        ['gh', 'api', '--paginate', endpoint], timeout=30).decode('utf-8'))


def run_origin(run, repo, pr, base):
    expected = EXPECTED_CI.get(run.get('path'))
    return (expected is not None and run.get('name') == expected[0]
            and run.get('event') == 'pull_request'
            and pr.get('state') == 'open'
            and pr.get('base', {}).get('ref') == 'main'
            and pr['base'].get('sha') == base
            and (pr['base'].get('repo') or {}).get('full_name', '').lower() == repo.lower()
            and (run.get('head_repository') or {}).get('full_name', '').lower()
                == (pr.get('head', {}).get('repo') or {}).get('full_name', '').lower()
            and run.get('head_branch') == pr.get('head', {}).get('ref'))


def association(run, repo, pr, sha, base):
    if not run_origin(run, repo, pr, base) or run.get('head_sha') != sha:
        return False
    if pr['head'].get('sha') != sha:
        return False
    # Some fork-origin runs omit pull_requests. Resolving their origin can
    # refresh the current status, but cannot prove which base was tested.
    # Fail closed unless GitHub associates the run with the exact base.
    entries = run.get('pull_requests') or []
    if not entries:
        return False
    matches = [p for p in entries
              if p.get('number') == pr['number']
              and p.get('head', {}).get('sha') == sha
              and p.get('base', {}).get('sha') == base
              and p.get('base', {}).get('ref') == 'main'
              and (p.get('base', {}).get('repo') or {}).get('url', '').lower()
                  == f'https://api.github.com/repos/{repo}'.lower()]
    return len(matches) == 1


def resolve_run_pr(repo, run, base):
    expected = EXPECTED_CI.get(run.get('path'))
    if (expected is None or run.get('name') != expected[0]
            or run.get('event') != 'pull_request'):
        return None
    entries = run.get('pull_requests') or []
    if len(entries) == 1:
        pr = api_json(f"repos/{repo}/pulls/{entries[0]['number']}")
        return pr if run_origin(run, repo, pr, base) else None
    if entries:
        return None
    origin = (run.get('head_repository') or {}).get('full_name', '')
    branch = run.get('head_branch')
    if '/' not in origin or not branch:
        return None
    query = urlencode({'state': 'open', 'base': 'main', 'head': f'{origin.split("/")[0]}:{branch}',
                      'per_page': 100})
    candidates = [p for page in api_pages(f'repos/{repo}/pulls?{query}') for p in page
                  if run_origin(run, repo, p, base)]
    return candidates[0] if len(candidates) == 1 else None



def ci_passed(repo, number, sha, base, expected_run=None):
    # Check all required workflows on this exact PR head/base, including the
    # latest rerun and every expected job (workflow success can mask skips).
    pr = api_json(f'repos/{repo}/pulls/{number}')
    # A run's pull_requests association can reflect the current PR rather
    # than its historical base. Require the exact base to be an ancestor of
    # the tested head so the checked tree already contains the base update.
    comparison = api_json(f'repos/{repo}/compare/{base}...{sha}')
    if comparison.get('behind_by') != 0:
        return False
    for path, (_, expected_jobs) in EXPECTED_CI.items():
        filename = path.rsplit('/', 1)[1]
        endpoint = (f'repos/{repo}/actions/workflows/{filename}/runs'
                    f'?event=pull_request&head_sha={sha}&per_page=100')
        runs = [r for page in api_pages(endpoint) for r in page['workflow_runs']
                if association(r, repo, pr, sha, base)]
        if not runs:
            return False
        run = max(runs, key=lambda r: (r['id'], r.get('run_attempt', 0)))
        if expected_run is not None and (run['id'], run.get('run_attempt', 0)) != expected_run:
            return False
        if run.get('status') != 'completed' or run.get('conclusion') != 'success':
            return False
        jobs = [j for page in api_pages(
            f"repos/{repo}/actions/runs/{run['id']}/jobs?filter=latest&per_page=100")
                for j in page['jobs']]
        for name in expected_jobs:
            matching = [j for j in jobs if j.get('name') == name]
            if (len(matching) != 1 or matching[0].get('status') != 'completed'
                    or matching[0].get('conclusion') != 'success'):
                return False
    return True


def current_head(repo, number, sha, base):
    pr = api_json(f'repos/{repo}/pulls/{number}')
    return (api_json(f'repos/{repo}/branches/main')['commit']['sha'] == base
            and pr['state'] == 'open'
            and pr['head']['sha'] == sha
            and pr['base']['sha'] == base
            and pr['base']['ref'] == 'main')


GATE_PATH = '.github/workflows/codex-merge-gate.yml'
GATE_NAME = 'Trusted Codex review and auto-merge'


def native_status_result(repo, sha, base, own_run=None, base_invalidator=False):
    statuses = [item for page in api_pages(f'repos/{repo}/commits/{sha}/statuses?per_page=100')
                for item in page if item.get('context') == CONTEXT]
    if not statuses:
        return 'blocked'
    last = max(statuses, key=lambda item: item['id'])
    user = last.get('creator') or {}
    if last.get('state') not in ('success', 'pending') or user.get('id') != 41898282 or user.get('type') != 'Bot':
        return 'blocked'
    match = re.fullmatch(r'https://github\.com/' + re.escape(repo) + r'/actions/runs/(\d+)', last.get('target_url') or '')
    if not match:
        return 'blocked'
    run = api_json(f'repos/{repo}/actions/runs/{match[1]}')
    if (run.get('id') != int(match[1]) or run.get('path') != GATE_PATH or run.get('name') != GATE_NAME
            or run.get('event') not in ('workflow_run', 'issue_comment')
            or run.get('head_sha') != base or run.get('head_branch') != 'main'
            or (run.get('repository') or {}).get('full_name', '').lower() != repo.lower()
            or (run.get('head_repository') or {}).get('full_name', '').lower() != repo.lower()):
        return 'blocked'
    if run.get('status') == 'in_progress' and (run.get('event') == 'issue_comment' or base_invalidator):
        # An authentic concurrent gate can publish status before completing.
        # Only the main invalidator may additionally wait for a CI gate.
        # This is not green proof and never creates a merge candidate.
        return 'waiting'
    if last.get('state') == 'success' and ((run.get('status') == 'completed' and run.get('conclusion') == 'success')
            or (str(run['id']) == str(own_run) and run.get('status') == 'in_progress')):
        return 'passed'
    return 'blocked'


def latest_trusted_success(repo, sha, base, own_run=None):
    return native_status_result(repo, sha, base, own_run) == 'passed'


def await_latest_trusted_success(repo, number, sha, base, own_run, attempts=15, base_invalidator=False):
    # Retry only an authenticated current-base eligible run still completing.
    # New review findings, unresolved threads, moved base/head or untrusted
    # status immediately block; the caller checks exact CI again afterward.
    for attempt in range(attempts):
        if not (current_head(repo, number, sha, base) and review_clean(repo, number, sha)
                and no_open_review_threads(repo, number)):
            return False
        if base_invalidator and not ci_passed(repo, number, sha, base):
            return False
        proof = native_status_result(repo, sha, base, own_run, base_invalidator=base_invalidator)
        if proof == 'passed':
            return True
        if proof != 'waiting':
            return False
        if attempt + 1 < attempts:
            time.sleep(2)
    return False


def review_clean(repo, number, sha):
    pages = api_pages(f'repos/{repo}/issues/{number}/comments?per_page=100')
    return status((item for page in pages for item in page), sha) == 'passed'


def no_open_review_threads(repo, number):
    owner, name = repo.split('/', 1)
    cursor = None
    query = ('query($owner:String!,$name:String!,$number:Int!,$cursor:String) { repository(owner:$owner,name:$name) '
             '{ pullRequest(number:$number) { reviewThreads(first:100, after:$cursor) '
             '{ nodes { isResolved } pageInfo { hasNextPage endCursor } } } } }')
    while True:
        cmd = ['gh', 'api', 'graphql', '-f', f'query={query}', '-f', f'owner={owner}', '-f', f'name={name}', '-F', f'number={number}']
        if cursor is not None:
            cmd += ['-f', f'cursor={cursor}']
        response = json.loads(subprocess.check_output(cmd, timeout=30))
        if response.get('errors'):
            return False
        threads = response['data']['repository']['pullRequest']['reviewThreads']
        if any(node.get('isResolved') is not True for node in threads['nodes']):
            return False
        page = threads['pageInfo']
        if not page['hasNextPage']:
            return True
        if not page['endCursor'] or page['endCursor'] == cursor:
            return False
        cursor = page['endCursor']


def human_enrollment(pr):
    # Dependency updates remain visible and fully checked, but automated
    # author/Dependabot-branch enrollment is off until explicitly approved.
    user = pr.get('user') or {}
    branch = (pr.get('head') or {}).get('ref')
    return (user.get('type') == 'User' and isinstance(user.get('login'), str)
            and bool(user['login']) and isinstance(branch, str) and bool(branch)
            and not branch.startswith('dependabot/'))


def premerge(repo, number, sha, base, run_id, attempt, own_run):
    # The privileged job is still entered ONLY from a successful same-repo
    # PR workflow_run, and executes this read-only verification from main.
    if not current_head(repo, number, sha, base):
        return False
    pr = api_json(f'repos/{repo}/pulls/{number}')
    run = api_json(f'repos/{repo}/actions/runs/{run_id}')
    if (not human_enrollment(pr) or pr.get('draft') or pr.get('auto_merge') is not None
            or (pr.get('head', {}).get('repo') or {}).get('full_name', '').lower() != repo.lower()
            or not association(run, repo, pr, sha, base)
            or run.get('status') != 'completed' or run.get('conclusion') != 'success'
            or run.get('run_attempt') != attempt):
        return False
    # The latest matching CI and exact GitHub status may be refreshed by a
    # separate trusted issue_comment run. Never accept push invalidator green.
    if not ci_passed(repo, number, sha, base, expected_run=(run_id, attempt)):
        return False
    if not review_clean(repo, number, sha) or not no_open_review_threads(repo, number):
        return False
    if not await_latest_trusted_success(repo, number, sha, base, own_run):
        return False
    # Last-moment read catches review changes during CI/status API checks.
    return (current_head(repo, number, sha, base)
            and ci_passed(repo, number, sha, base, expected_run=(run_id, attempt))
            and review_clean(repo, number, sha) and no_open_review_threads(repo, number)
            and latest_trusted_success(repo, sha, base, own_run))


def publish(repo, sha, state, description):
    payload = {'state': state, 'context': CONTEXT, 'description': description}
    server = os.getenv('GITHUB_SERVER_URL')
    run = os.getenv('GITHUB_RUN_ID')
    if server and run:
        payload['target_url'] = f'{server}/{repo}/actions/runs/{run}'
    subprocess.run(
        ['gh', 'api', '--method', 'POST', f'repos/{repo}/statuses/{sha}', '--input', '-'],
        input=json.dumps(payload), text=True, check=True, timeout=30)


def verify(repo, number, sha, base, attempts=60):
    # Revisions come from authenticated GitHub API data, never PR files.
    if not all(re.fullmatch(r'[0-9a-f]{40}', value) for value in (sha, base)):
        raise ValueError('Invalid event revision')
    if not current_head(repo, number, sha, base):
        return 1
    publish(repo, sha, 'pending', 'Waiting for clean Codex review')
    try:
        if not ci_passed(repo, number, sha, base):
            publish(repo, sha, 'failure', 'Required exact-head CI did not pass')
            return 1
        if wait(repo, number, sha, attempts=attempts) != 0:
            publish(repo, sha, 'failure', 'Codex review did not pass')
            return 1
        # The PR may have changed while polling; never report success for a
        # stale revision or outdated trusted base.
        if not current_head(repo, number, sha, base):
            publish(repo, sha, 'failure', 'PR head or base changed')
            return 1
        if not ci_passed(repo, number, sha, base):
            publish(repo, sha, 'failure', 'Required exact-head CI changed')
            return 1
        if wait(repo, number, sha, attempts=1) != 0 or not no_open_review_threads(repo, number):
            publish(repo, sha, 'failure', 'Codex review changed after CI')
            return 1
        publish(repo, sha, 'success', 'Clean Codex review and exact-head CI')
        return 0
    except Exception:
        publish(repo, sha, 'failure', 'Unable to verify Codex review')
        raise


def emit_candidate(repo, number, sha, base):
    # Outputs are created only after verification, never from untrusted files.
    output = os.getenv('GITHUB_OUTPUT')
    if output and current_head(repo, number, sha, base):
        with open(output, 'a', encoding='utf-8') as stream:
            print(f'pr={number}', f'head={sha}', f'base={base}', sep='\n', file=stream)


def verify_summary_change(repo, number, base):
    # issue_comment runs the installed main workflow; resolve the current PR
    # directly from GitHub rather than using a SHA in the comment.
    pr = api_json(f'repos/{repo}/pulls/{number}')
    if pr['state'] != 'open' or pr['base']['ref'] != 'main' or pr['base']['sha'] != base:
        return 1
    return verify(repo, number, pr['head']['sha'], base)


def verify_ci_completion(repo, run_id, base):
    # A late run may cancel another job in this PR's concurrency group.
    # Always resolve the currently open head; stale run data is never proof.
    run = api_json(f'repos/{repo}/actions/runs/{run_id}')
    pr = resolve_run_pr(repo, run, base)
    if pr is None:
        return 1
    result = verify(repo, pr['number'], pr['head']['sha'], base)
    if (result == 0 and run.get('status') == 'completed' and run.get('conclusion') == 'success'
            and association(run, repo, pr, pr['head']['sha'], base)):
        emit_candidate(repo, pr['number'], pr['head']['sha'], base)
    return result


def verify_base_update(repo, base):
    # Trusted main push. The PR API may temporarily return the old base SHA;
    # never leave an earlier success in place on that account.
    main = api_json(f'repos/{repo}/branches/main')
    if main['commit']['sha'] != base:
        return 1
    pulls = [p for page in api_pages(f'repos/{repo}/pulls?state=open&base=main&per_page=100')
              for p in page]
    had_error = False
    for listed in pulls:
        try:
            number = listed['number']
            pr = api_json(f'repos/{repo}/pulls/{number}')
            if pr['state'] != 'open' or pr['base']['ref'] != 'main':
                continue
            sha = pr['head']['sha']
            # Avoid invalidating current proof from an older trusted push run.
            if api_json(f'repos/{repo}/branches/main')['commit']['sha'] != base:
                return 1
            if pr['base']['sha'] != base:
                publish(repo, sha, 'failure', 'Main advanced; exact-base CI required')
                continue
            if not (ci_passed(repo, number, sha, base) and review_clean(repo, number, sha)
                    and no_open_review_threads(repo, number)
                    and await_latest_trusted_success(repo, number, sha, base, None, base_invalidator=True)):
                # During bounded waiting, a newer trusted push may supersede us.
                if api_json(f'repos/{repo}/branches/main')['commit']['sha'] != base:
                    return 1
                publish(repo, sha, 'failure', 'Main advanced; exact-base CI required')
        except Exception as exc:
            # One PR's API failure must not stop revalidating all other heads.
            print(f'::error::Unable to revalidate PR: {type(exc).__name__}')
            had_error = True
    return int(had_error)


if __name__ == '__main__':
    if os.getenv('GATE_MODE') == 'premerge':
        raise SystemExit(0 if premerge(os.environ['GH_REPO'], int(os.environ['PR']),
                                       os.environ['HEAD_SHA'], os.environ['BASE_SHA'],
                                       int(os.environ['CI_RUN_ID']), int(os.environ['CI_RUN_ATTEMPT']),
                                       os.environ['GITHUB_RUN_ID']) else 1)
    repo, base = os.environ['GITHUB_REPOSITORY'], os.environ['PR_BASE']
    if os.environ.get('GITHUB_EVENT_NAME') == 'issue_comment':
        raise SystemExit(verify_summary_change(repo, int(os.environ['PR_NUMBER']), base))
    if os.environ.get('GITHUB_EVENT_NAME') == 'workflow_run':
        raise SystemExit(verify_ci_completion(repo, int(os.environ['CI_RUN_ID']), base))
    if os.environ.get('GITHUB_EVENT_NAME') == 'push':
        raise SystemExit(verify_base_update(repo, base))
    raise SystemExit('Unsupported event')
