"""Regression cases for exact-head trusted status publication."""
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('gate', Path(__file__).with_name('codex-review-gate.py'))
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

SHA, BASE = '1' * 40, '2' * 40
GOOD = {'commit_sha': SHA, 'status': 'completed', 'has_unresolved_findings': False,
        'has_any_findings': False}


def comment(state, user=gate.BOT):
    return {'user': {'id': user, 'type': 'Bot'}, 'body': gate.HEADER + '\n' +
            gate.PREFIX + json.dumps({'code_review': state}) + ' -->'}


class ReviewGateTests(unittest.TestCase):
    def setUp(self):
        mocked = patch.object(gate, 'ci_passed', return_value=True)
        self.ci = mocked.start()
        self.addCleanup(mocked.stop)
        threads = patch.object(gate, 'no_open_review_threads', return_value=True)
        threads.start()
        self.addCleanup(threads.stop)

    def test_ready_or_retarget_restarts_pr_checks(self):
        workflow = Path(__file__).resolve().parents[1] / '.github/workflows/pr-checks.yml'
        self.assertRegex(workflow.read_text(), r'(?m)^  pull_request:\n    types: \[.*ready_for_review.*, edited.*\]')

    def test_review_changed_after_ci_cannot_pass(self):
        with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'wait', side_effect=[0, 1]), patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify('owner/repo', 10, SHA, BASE), 1)
            self.assertEqual([x.args[2] for x in publish.call_args_list], ['pending', 'failure'])

    def test_enable_remains_successful_same_repo_workflow_run_only(self):
        workflow = Path(__file__).resolve().parents[1] / ".github/workflows/codex-merge-gate.yml"
        merge_job = workflow.read_text().split("  enable:", 1)[1]
        for condition in ("github.event_name == 'workflow_run'",
                          "github.event.workflow_run.event == 'pull_request'",
                          "github.event.workflow_run.conclusion == 'success'",
                          "github.event.workflow_run.head_repository.full_name == github.repository",
                          "needs.review.outputs.head == github.event.workflow_run.head_sha"):
            self.assertIn(condition, merge_job)
        self.assertIn("GATE_MODE=premerge python3 scripts/codex-review-gate.py", merge_job)

    def test_exact_clean_review_only(self):
        self.assertEqual(gate.status([comment(GOOD)], SHA), 'passed')
        self.assertEqual(gate.status([comment(GOOD)], BASE), 'waiting')
        self.assertEqual(gate.status([comment(GOOD, 1)], SHA), 'waiting')
        self.assertEqual(gate.status([comment(dict(GOOD, has_any_findings=True))], SHA), 'blocked')
        self.assertEqual(gate.status([comment(dict(GOOD, has_unresolved_findings=True))], SHA), 'blocked')
        self.assertEqual(gate.status([comment(GOOD), comment(GOOD)], SHA), 'blocked')

    def test_only_exact_current_head_gets_success(self):
        with patch.object(gate, 'current_head', side_effect=[True, True]), \
            patch.object(gate, 'wait', return_value=0), patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify('owner/repo', 10, SHA, BASE), 0)
            self.assertEqual([x.args[2] for x in publish.call_args_list], ['pending', 'success'])
            self.assertTrue(all(x.args[1] == SHA for x in publish.call_args_list))

    def test_head_or_base_changes_while_waiting(self):
        with patch.object(gate, 'current_head', side_effect=[True, False]), \
            patch.object(gate, 'wait', return_value=0), patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify('owner/repo', 10, SHA, BASE), 1)
            self.assertEqual([x.args[2] for x in publish.call_args_list], ['pending', 'failure'])

    def test_review_failure(self):
        with patch.object(gate, 'current_head', return_value=True), \
            patch.object(gate, 'wait', return_value=1), patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify('owner/repo', 10, SHA, BASE), 1)
            self.assertEqual([x.args[2] for x in publish.call_args_list], ['pending', 'failure'])

    def test_summary_change_rechecks_latest_head(self):
        pr = {'state': 'open', 'head': {'sha': SHA}, 'base': {'sha': BASE, 'ref': 'main'}}
        with patch.object(gate, 'api_json', return_value=pr),              patch.object(gate, 'verify', return_value=0) as verify, patch.object(gate, 'emit_candidate'):
            self.assertEqual(gate.verify_summary_change('owner/repo', 10, BASE), 0)
            verify.assert_called_once_with('owner/repo', 10, SHA, BASE)

    def test_summary_change_with_outdated_base_cannot_publish(self):
        pr = {'state': 'open', 'head': {'sha': SHA}, 'base': {'sha': SHA, 'ref': 'main'}}
        with patch.object(gate, 'api_json', return_value=pr),              patch.object(gate, 'verify') as verify:
            self.assertEqual(gate.verify_summary_change('owner/repo', 10, BASE), 1)
            verify.assert_not_called()

    def test_late_summary_and_rereview_replace_previous_status(self):
        pr = {'state': 'open', 'head': {'sha': SHA}, 'base': {'sha': BASE, 'ref': 'main'}}
        with patch.object(gate, 'api_json', return_value=pr),              patch.object(gate, 'current_head', return_value=True),              patch.object(gate, 'wait', side_effect=[1, 0, 0, 1]),              patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify_summary_change('owner/repo', 10, BASE), 1)
            self.assertEqual(gate.verify_summary_change('owner/repo', 10, BASE), 0)
            self.assertEqual(gate.verify_summary_change('owner/repo', 10, BASE), 1)
            self.assertEqual([x.args[2] for x in publish.call_args_list],
                            ['pending', 'failure', 'pending', 'success', 'pending', 'failure'])

    def test_stale_event_never_writes_status(self):
        with patch.object(gate, 'current_head', return_value=False), patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify('owner/repo', 10, SHA, BASE), 1)
            publish.assert_not_called()


class CIProofTests(unittest.TestCase):
    repo = 'owner/repo'
    number = 10

    def test_paginated_json_without_slurp(self):
        self.assertEqual(gate.decode_pages('[1,2]\n[3]'), [[1,2], [3]])
        self.assertEqual(gate.decode_pages('{"a":1}{"a":2}'), [{'a': 1}, {'a': 2}])

    def pr(self, sha=SHA, origin=None):
        return {'state': 'open', 'number': self.number,
                'head': {'sha': sha, 'ref': 'update', 'repo': {'full_name': origin or self.repo}},
                'base': {'sha': BASE, 'ref': 'main', 'repo': {'full_name': self.repo}}}

    def workflow_run(self, path, ident=1, **overrides):
        result = {
            'id': ident, 'run_attempt': 1, 'path': path,
            'name': gate.EXPECTED_CI[path][0], 'event': 'pull_request',
            'head_sha': SHA, 'head_branch': 'update', 'head_repository': {'full_name': self.repo},
            'status': 'completed', 'conclusion': 'success',
            'pull_requests': [{'number': self.number, 'head': {'sha': SHA},
                              'base': {'sha': BASE, 'ref': 'main',
                                        'repo': {'url': f'https://api.github.com/repos/{self.repo}'}}}],
        }
        result.update(overrides)
        return result

    def test_exact_head_base_association(self):
        path = next(iter(gate.EXPECTED_CI))
        run = self.workflow_run(path)
        self.assertTrue(gate.association(run, self.repo, self.pr(), SHA, BASE))
        self.assertFalse(gate.association(run, self.repo, self.pr(), SHA, SHA))
        self.assertFalse(gate.association(run, self.repo, dict(self.pr(), number=11), SHA, BASE))
        self.assertFalse(gate.association(dict(run, event='push'), self.repo, self.pr(), SHA, BASE))
        self.assertFalse(gate.association(dict(run, pull_requests=[]), self.repo, self.pr(), SHA, BASE))

    def test_missing_failed_or_skipped_ci_cannot_pass(self):
        paths = list(gate.EXPECTED_CI)
        run = self.workflow_run(paths[0])
        with patch.object(gate, 'api_json', side_effect=[self.pr(), {'behind_by': 0}]), patch.object(gate, 'api_pages', return_value=[{'workflow_runs': []}]):
            self.assertFalse(gate.ci_passed(self.repo, self.number, SHA, BASE))
        with patch.object(gate, 'api_json', side_effect=[self.pr(), {'behind_by': 0}]), patch.object(gate, 'api_pages', return_value=[{'workflow_runs': [
                run, dict(run, id=2, conclusion='failure')]}]):
            self.assertFalse(gate.ci_passed(self.repo, self.number, SHA, BASE))
        jobs = [{'name': name, 'status': 'completed', 'conclusion': 'skipped'}
                for name in gate.EXPECTED_CI[paths[0]][1]]
        with patch.object(gate, 'api_json', side_effect=[self.pr(), {'behind_by': 0}]), patch.object(gate, 'api_pages', side_effect=[
                [{'workflow_runs': [run]}], [{'jobs': jobs}]]):
            self.assertFalse(gate.ci_passed(self.repo, self.number, SHA, BASE))

    def test_all_required_workflows_and_jobs_pass(self):
        pages = []
        for idx, (path, (_, names)) in enumerate(gate.EXPECTED_CI.items(), 1):
            pages += [[{'workflow_runs': [self.workflow_run(path, idx)]}],
                      [{'jobs': [{'name': name, 'status': 'completed', 'conclusion': 'success'}
                                for name in names]}]]
        with patch.object(gate, 'api_json', side_effect=[self.pr(), {'behind_by': 0}]), patch.object(gate, 'api_pages', side_effect=pages):
            self.assertTrue(gate.ci_passed(self.repo, self.number, SHA, BASE))

    def test_workflow_completion_uses_api_verified_association(self):
        path = next(iter(gate.EXPECTED_CI))
        run = self.workflow_run(path)
        with patch.object(gate, 'api_json', side_effect=[run, self.pr()]), patch.object(gate, 'verify', return_value=0) as verify, patch.object(gate, 'emit_candidate'):
            self.assertEqual(gate.verify_ci_completion(self.repo, 1, BASE), 0)
            verify.assert_called_once_with(self.repo, self.number, SHA, BASE)
        with patch.object(gate, 'api_json', return_value=dict(run, event='push')), patch.object(gate, 'verify') as verify:
            self.assertEqual(gate.verify_ci_completion(self.repo, 1, BASE), 1)
            verify.assert_not_called()

    def test_fork_run_without_association_refreshes_but_cannot_prove_base(self):
        path = next(iter(gate.EXPECTED_CI))
        run = self.workflow_run(path, head_repository={'full_name': 'fork/repo'}, pull_requests=[])
        pr = self.pr(origin='fork/repo')
        self.assertFalse(gate.association(run, self.repo, pr, SHA, BASE))
        self.assertFalse(gate.association(run, self.repo, self.pr(), SHA, BASE))
        with patch.object(gate, 'api_json', return_value=run), patch.object(gate, 'api_pages', return_value=[[pr]]), patch.object(gate, 'verify', return_value=0) as verify, patch.object(gate, 'emit_candidate'):
            self.assertEqual(gate.verify_ci_completion(self.repo, 1, BASE), 0)
            verify.assert_called_once_with(self.repo, self.number, SHA, BASE)

    def test_fork_with_exact_base_association_can_pass(self):
        path = next(iter(gate.EXPECTED_CI))
        pr = self.pr(origin='fork/repo')
        run = self.workflow_run(path, head_repository={'full_name': 'fork/repo'})
        self.assertTrue(gate.association(run, self.repo, pr, SHA, BASE))
        # Same head, but no authenticated CI proof of the new base.
        pr['base']['sha'] = '3' * 40
        self.assertFalse(gate.association(run, self.repo, pr, SHA, pr['base']['sha']))

    def test_stale_workflow_completion_refreshes_current_head(self):
        path = next(iter(gate.EXPECTED_CI))
        run = self.workflow_run(path)
        new_sha = '3' * 40
        pr = self.pr(sha=new_sha)
        self.assertFalse(gate.association(run, self.repo, pr, new_sha, BASE))
        with patch.object(gate, 'api_json', side_effect=[run, pr]), patch.object(gate, 'verify', return_value=0) as verify, patch.object(gate, 'emit_candidate'):
            self.assertEqual(gate.verify_ci_completion(self.repo, 1, BASE), 0)
            verify.assert_called_once_with(self.repo, self.number, new_sha, BASE)

    def test_base_update_never_publishes_success(self):
        pr = self.pr()
        second = dict(pr, number=11)
        with patch.object(gate, 'api_json', side_effect=[{'commit': {'sha': BASE}}, pr, {'commit': {'sha': BASE}}, {'commit': {'sha': BASE}}, second, {'commit': {'sha': BASE}}]), patch.object(gate, 'api_pages', return_value=[[pr, second]]), patch.object(gate, 'ci_passed', return_value=True), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate, 'await_latest_trusted_success', side_effect=[False, True]), patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify_base_update(self.repo, BASE), 0)
            self.assertEqual([x.args[2] for x in publish.call_args_list], ['failure'])

    def test_stale_pr_base_api_still_invalidates_prior_success(self):
        stale = self.pr()
        stale['base']['sha'] = '3' * 40
        with patch.object(gate, 'api_json', side_effect=[{'commit': {'sha': BASE}}, stale, {'commit': {'sha': BASE}}]), patch.object(gate, 'api_pages', return_value=[[stale]]), patch.object(gate, 'publish') as publish, patch.object(gate, 'verify') as verify:
            self.assertEqual(gate.verify_base_update(self.repo, BASE), 0)
            publish.assert_called_once_with(self.repo, SHA, 'failure', 'Main advanced; exact-base CI required')
            verify.assert_not_called()

    def test_base_update_continues_after_one_api_error(self):
        first = self.pr()
        second = dict(first, number=11)
        with patch.object(gate, 'api_json', side_effect=[{'commit': {'sha': BASE}}, RuntimeError('API'), second, {'commit': {'sha': BASE}}, {'commit': {'sha': BASE}}]), patch.object(gate, 'api_pages', return_value=[[first, second]]), patch.object(gate, 'ci_passed', return_value=False), patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify_base_update(self.repo, BASE), 1)
            publish.assert_called_once_with(self.repo, SHA, 'failure', 'Main advanced; exact-base CI required')

    def test_stale_base_push_ignores_outdated_event(self):
        with patch.object(gate, 'api_json', return_value={'commit': {'sha': SHA}}), patch.object(gate, 'api_pages') as pages:
            self.assertEqual(gate.verify_base_update(self.repo, BASE), 1)
            pages.assert_not_called()

    def test_base_not_in_tested_head_cannot_pass_even_with_mutable_run_association(self):
        with patch.object(gate, 'api_json', side_effect=[self.pr(), {'behind_by': 1}]), patch.object(gate, 'api_pages') as pages:
            self.assertFalse(gate.ci_passed(self.repo, self.number, SHA, BASE))
            pages.assert_not_called()

    def test_ci_failure_after_review_revokes_success(self):
        with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'wait', return_value=0), patch.object(gate, 'ci_passed', side_effect=[True, False]), patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify(self.repo, self.number, SHA, BASE), 1)
            self.assertEqual([x.args[2] for x in publish.call_args_list], ['pending', 'failure'])


class ContinuationTests(unittest.TestCase):
    repo = 'owner/repo'

    def native_status(self, **overrides):
        value = {'id': 42, 'context': gate.CONTEXT, 'state': 'success',
                 'creator': {'id': 41898282, 'type': 'Bot'},
                 'target_url': 'https://github.com/owner/repo/actions/runs/99'}
        value.update(overrides)
        return value

    def trusted_run(self, **overrides):
        value = {'id': 99, 'path': gate.GATE_PATH, 'name': gate.GATE_NAME,
                 'event': 'issue_comment', 'head_sha': BASE, 'head_branch': 'main',
                 'repository': {'full_name': self.repo}, 'head_repository': {'full_name': self.repo},
                 'status': 'completed', 'conclusion': 'success'}
        value.update(overrides)
        return value

    def test_comment_completion_does_not_cancel_ci_continuation(self):
        workflow = (Path(__file__).resolve().parents[1] / gate.GATE_PATH).read_text()
        self.assertIn('group: trusted-codex-review-${{ github.event_name }}-', workflow)
        self.assertIn("github.event.workflow_run.conclusion == 'success'", workflow)
        self.assertIn("github.event_name == 'workflow_run'", workflow)

    def test_comment_and_requested_run_do_not_emit_merge_candidate(self):
        pr = {'state': 'open', 'number': 10, 'head': {'sha': SHA}, 'base': {'sha': BASE, 'ref': 'main'}}
        with patch.object(gate, 'api_json', return_value=pr), patch.object(gate, 'verify', return_value=0), patch.object(gate, 'emit_candidate') as emit:
            self.assertEqual(gate.verify_summary_change(self.repo, 10, BASE), 0)
            emit.assert_not_called()
        with patch.object(gate, 'api_json', return_value={'status': 'in_progress'}), patch.object(gate, 'resolve_run_pr', return_value=pr), patch.object(gate, 'verify', return_value=0), patch.object(gate, 'emit_candidate') as emit:
            self.assertEqual(gate.verify_ci_completion(self.repo, 1, BASE), 0)
            emit.assert_not_called()

    def test_ci_run_changed_after_status_recheck_cannot_arm(self):
        pr = {'draft': False, 'auto_merge': None, 'user': {'type': 'User', 'login': 'owner'}, 'head': {'ref': 'feature', 'repo': {'full_name': self.repo}}}
        run = {'status': 'completed', 'conclusion': 'success', 'run_attempt': 1}
        with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'api_json', side_effect=[pr, run]), patch.object(gate, 'association', return_value=True), patch.object(gate, 'ci_passed', side_effect=[True, False]), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate, 'await_latest_trusted_success', return_value=True), patch.object(gate, 'latest_trusted_success', return_value=True):
            self.assertFalse(gate.premerge(self.repo, 10, SHA, BASE, 1, 1, 99))

    def test_clean_review_waits_for_outstanding_threads(self):
        with patch.object(gate, 'api_pages', return_value=[[comment(GOOD)]]), patch.object(gate, 'no_open_review_threads', side_effect=[False, True]), patch.object(gate.time, 'sleep') as sleep:
            self.assertEqual(gate.wait(self.repo, 10, SHA, attempts=2), 0)
            sleep.assert_called_once_with(15)

    def test_later_findings_while_waiting_for_threads_block(self):
        with patch.object(gate, 'api_pages', side_effect=[[[comment(GOOD)]], [[comment(dict(GOOD, has_any_findings=True))]]]), patch.object(gate, 'no_open_review_threads', return_value=False), patch.object(gate.time, 'sleep'):
            self.assertEqual(gate.wait(self.repo, 10, SHA, attempts=2), 1)

    def test_authentic_running_comment_waits_then_completes(self):
        with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate, 'api_pages', return_value=[[self.native_status()]]), patch.object(gate, 'api_json', side_effect=[self.trusted_run(status='in_progress', conclusion=None), self.trusted_run()]), patch.object(gate.time, 'sleep') as sleep:
            self.assertTrue(gate.await_latest_trusted_success(self.repo, 10, SHA, BASE, 77, attempts=2))
            sleep.assert_called_once_with(2)

    def test_pending_comment_wait_does_not_override_new_findings(self):
        with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'review_clean', side_effect=[True, False]), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate, 'api_pages', return_value=[[self.native_status(state='pending')]]), patch.object(gate, 'api_json', return_value=self.trusted_run(status='in_progress', conclusion=None)), patch.object(gate.time, 'sleep'):
            self.assertFalse(gate.await_latest_trusted_success(self.repo, 10, SHA, BASE, 77, attempts=2))

    def test_unrelated_or_failed_status_never_retries(self):
        for run in (self.trusted_run(path='.github/workflows/other.yml', status='in_progress'), self.trusted_run(status='completed', conclusion='failure')):
            with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate, 'api_pages', return_value=[[self.native_status()]]), patch.object(gate, 'api_json', return_value=run), patch.object(gate.time, 'sleep') as sleep:
                self.assertFalse(gate.await_latest_trusted_success(self.repo, 10, SHA, BASE, 77, attempts=3))
                sleep.assert_not_called()

    def test_base_invalidator_waits_for_current_ci_gate_without_publishing(self):
        pr = {'state': 'open', 'number': 10, 'head': {'sha': SHA}, 'base': {'sha': BASE, 'ref': 'main'}}
        main = {'commit': {'sha': BASE}}
        running = self.trusted_run(event='workflow_run', status='in_progress', conclusion=None)
        completed = self.trusted_run(event='workflow_run')
        with patch.object(gate, 'api_pages', side_effect=[[[pr]], [[self.native_status()]], [[self.native_status()]]]), patch.object(gate, 'api_json', side_effect=[main, pr, main, running, completed]), patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'ci_passed', return_value=True), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate.time, 'sleep') as sleep, patch.object(gate, 'publish') as publish:
            self.assertEqual(gate.verify_base_update(self.repo, BASE), 0)
            sleep.assert_called_once_with(2)
            publish.assert_not_called()

    def test_base_invalidator_rejects_failed_or_changed_running_proof(self):
        running = self.trusted_run(event='workflow_run', status='in_progress', conclusion=None)
        for later in (self.trusted_run(event='workflow_run', conclusion='failure'), self.trusted_run(event='workflow_run', head_sha=SHA)):
            with patch.object(gate, 'api_pages', return_value=[[self.native_status()]]), patch.object(gate, 'api_json', side_effect=[running, later]), patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'ci_passed', return_value=True), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate.time, 'sleep'):
                self.assertFalse(gate.await_latest_trusted_success(self.repo, 10, SHA, BASE, None, attempts=2, base_invalidator=True))

    def test_latest_trusted_comment_status_can_continue_original_ci(self):
        with patch.object(gate, 'api_pages', return_value=[[self.native_status()]]), patch.object(gate, 'api_json', return_value=self.trusted_run()):
            self.assertTrue(gate.latest_trusted_success(self.repo, SHA, BASE, own_run='77'))

    def test_latest_failure_pending_spoof_or_unrelated_workflow_cannot_pass(self):
        for later in (self.native_status(id=43, state='failure'), self.native_status(id=43, state='pending'), self.native_status(id=43, creator={'id': 1}), self.native_status(id=43, target_url='https://example.com/99')):
            with patch.object(gate, 'api_pages', return_value=[[self.native_status(), later]]), patch.object(gate, 'api_json', return_value=self.trusted_run(status='in_progress', conclusion=None)):
                self.assertFalse(gate.latest_trusted_success(self.repo, SHA, BASE))
        for run in (self.trusted_run(event='push'), self.trusted_run(path='.github/workflows/unrelated.yml'), self.trusted_run(head_sha=SHA), self.trusted_run(conclusion='failure')):
            with patch.object(gate, 'api_pages', return_value=[[self.native_status()]]), patch.object(gate, 'api_json', return_value=run):
                self.assertFalse(gate.latest_trusted_success(self.repo, SHA, BASE))

    def test_own_live_gate_is_valid_but_other_running_gate_is_not(self):
        with patch.object(gate, 'api_pages', return_value=[[self.native_status()]]), patch.object(gate, 'api_json', return_value=self.trusted_run(status='in_progress', conclusion=None, event='workflow_run')):
            self.assertTrue(gate.latest_trusted_success(self.repo, SHA, BASE, own_run=99))
            self.assertFalse(gate.latest_trusted_success(self.repo, SHA, BASE, own_run=77))

    def test_bots_and_ambiguous_author_never_enroll_even_with_clean_proof(self):
        for user, branch in (({'type': 'Bot', 'id': 49699333, 'login': 'dependabot[bot]'}, 'dependabot/npm/example'), ({'type': 'Bot', 'login': 'another-bot'}, 'feature'), (None, 'feature'), ({'type': 'User', 'login': 'owner'}, 'dependabot/manual'), ({'type': 'User'}, 'feature')):
            pr = {'draft': False, 'auto_merge': None, 'user': user, 'head': {'ref': branch, 'repo': {'full_name': self.repo}}}
            run = {'status': 'completed', 'conclusion': 'success', 'run_attempt': 1}
            with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'api_json', side_effect=[pr, run]), patch.object(gate, 'association', return_value=True), patch.object(gate, 'ci_passed', return_value=True), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate, 'await_latest_trusted_success', return_value=True), patch.object(gate, 'latest_trusted_success', return_value=True):
                self.assertFalse(gate.premerge(self.repo, 10, SHA, BASE, 1, 1, 99))

    def test_human_non_dependency_branch_retains_existing_policy(self):
        pr = {'draft': False, 'auto_merge': None, 'user': {'type': 'User', 'login': 'owner'}, 'head': {'ref': 'feature', 'repo': {'full_name': self.repo}}}
        run = {'status': 'completed', 'conclusion': 'success', 'run_attempt': 1}
        with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'api_json', side_effect=[pr, run]), patch.object(gate, 'association', return_value=True), patch.object(gate, 'ci_passed', return_value=True), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate, 'await_latest_trusted_success', return_value=True), patch.object(gate, 'latest_trusted_success', return_value=True):
            self.assertTrue(gate.premerge(self.repo, 10, SHA, BASE, 1, 1, 99))

    def test_later_review_change_blocks_premerge(self):
        pr = {'draft': False, 'auto_merge': None, 'user': {'type': 'User', 'login': 'owner'}, 'head': {'ref': 'feature', 'repo': {'full_name': self.repo}}}
        run = {'status': 'completed', 'conclusion': 'success', 'run_attempt': 1}
        with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'api_json', side_effect=[pr, run]), patch.object(gate, 'association', return_value=True), patch.object(gate, 'ci_passed', return_value=True), patch.object(gate, 'review_clean', side_effect=[True, False]), patch.object(gate, 'no_open_review_threads', return_value=True), patch.object(gate, 'await_latest_trusted_success', return_value=True), patch.object(gate, 'latest_trusted_success', return_value=True):
            self.assertFalse(gate.premerge(self.repo, 10, SHA, BASE, 1, 1, 99))

    def test_unresolved_inline_thread_blocks_premerge(self):
        pr = {'draft': False, 'auto_merge': None, 'user': {'type': 'User', 'login': 'owner'}, 'head': {'ref': 'feature', 'repo': {'full_name': self.repo}}}
        run = {'status': 'completed', 'conclusion': 'success', 'run_attempt': 1}
        with patch.object(gate, 'current_head', return_value=True), patch.object(gate, 'api_json', side_effect=[pr, run]), patch.object(gate, 'association', return_value=True), patch.object(gate, 'ci_passed', return_value=True), patch.object(gate, 'review_clean', return_value=True), patch.object(gate, 'no_open_review_threads', return_value=False):
            self.assertFalse(gate.premerge(self.repo, 10, SHA, BASE, 1, 1, 99))


if __name__ == '__main__':
    unittest.main()
