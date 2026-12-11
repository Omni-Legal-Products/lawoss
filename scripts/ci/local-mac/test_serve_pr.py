import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("serve_pr", Path(__file__).with_name("serve-pr.py"))
serve = importlib.util.module_from_spec(spec)
spec.loader.exec_module(serve)
SHA = "a" * 40
REPO = serve.REPO


def job(id, lane=None, status="queued", run=7, attempt=1):
    labels = [f"lawoss-{SHA}-{run}-{attempt}-{lane}"] if lane else ["ubuntu-latest"]
    return {"id": id, "status": status, "labels": labels, "name": lane or "linux", "html_url": f"https://x/{id}"}


def run(id, path="ci-desktop-packaging", status="in_progress"):
    return {"id": id, "run_attempt": 1, "status": status, "path": f".github/workflows/{path}.yml"}


class PullRequestCheckTest(unittest.TestCase):
    def setUp(self):
        repo = {"full_name": REPO}
        self.pr = {"number": 635, "state": "open", "base": {"ref": "dev", "repo": repo}, "head": {"repo": repo, "sha": SHA}}
        self.compare = {"behind_by": 0, "files": [{"filename": "apps/app/x.ts"}]}

    def replies(self, pr=None, compare=None):
        return {f"repos/{REPO}/pulls/635": pr or self.pr, f"repos/{REPO}/compare/dev...{SHA}": compare or self.compare}.__getitem__

    def test_accepts_reviewed_same_repository_head(self):
        with patch.object(serve, "api", side_effect=self.replies()):
            serve.check_pr(635, SHA, False)

    def test_rejects_fork_stale_or_moved_head(self):
        for pr in [{**self.pr, "head": {"repo": {"full_name": "fork/lawoss"}, "sha": SHA}},
                   {**self.pr, "head": {"repo": {"full_name": REPO}, "sha": "b" * 40}},
                   {**self.pr, "state": "closed"}, {**self.pr, "base": {"ref": "main", "repo": {"full_name": REPO}}}]:
            with self.subTest(pr=pr), patch.object(serve, "api", side_effect=self.replies(pr=pr)), self.assertRaises(RuntimeError):
                serve.check_pr(635, SHA, True)
        with patch.object(serve, "api", side_effect=self.replies(compare={"behind_by": 1, "files": []})), self.assertRaises(RuntimeError):
            serve.check_pr(635, SHA, True)

    def test_ci_definition_changes_need_an_explicit_review(self):
        for name in [".github/workflows/ci-tests.yml", "scripts/ci/local-mac/one-job.py"]:
            compare = {"behind_by": 0, "files": [{"filename": name}]}
            with self.subTest(name=name), patch.object(serve, "api", side_effect=self.replies(compare=compare)):
                with self.assertRaises(RuntimeError):
                    serve.check_pr(635, SHA, False)
                serve.check_pr(635, SHA, True)
        compare = {"behind_by": 0, "files": [{"filename": f"apps/{i}.ts"} for i in range(serve.COMPARE_LIMIT)]}
        with patch.object(serve, "api", side_effect=self.replies(compare=compare)), self.assertRaises(RuntimeError):
            serve.check_pr(635, SHA, False)


class SchedulingTest(unittest.TestCase):
    wanted = {"runtime", "tests", "package", "ram"}

    def test_serves_runtime_first_and_never_twice(self):
        runs = [run(7), run(8, "ci-tests")]
        jobs = {7: [job(1, "package"), job(2, "runtime"), job(3, None, "in_progress")], 8: [job(4, None, "in_progress")]}
        self.assertEqual(serve.next_action(runs, jobs, SHA, self.wanted, set()), ("serve", jobs[7][1]))
        self.assertEqual(serve.next_action(runs, jobs, SHA, self.wanted, {2}), ("serve", jobs[7][0]))
        self.assertEqual(serve.next_action(runs, jobs, SHA, self.wanted, {1, 2})[0], "wait")

    def test_cancels_a_run_left_only_with_unserved_mac_jobs(self):
        runs = [run(7), run(8, "ci-tests", "completed")]
        jobs = {7: [job(1, "isir"), job(2, "package", "completed")], 8: []}
        self.assertEqual(serve.next_action(runs, jobs, SHA, self.wanted, set()), ("cancel", runs[0]))
        self.assertEqual(serve.next_action(runs, jobs, SHA, self.wanted | {"isir"}, set()), ("serve", jobs[7][0]))
        # A served job still queued means the guest never took it: end the run with a clear state.
        jobs = {7: [job(1, "package")], 8: []}
        self.assertEqual(serve.next_action(runs, jobs, SHA, self.wanted, {1}), ("cancel", runs[0]))

    def test_fast_lane_serves_runtime_and_tests_then_ends_the_package_run(self):
        self.assertEqual(serve.FAST_LANES, {"runtime", "tests"})
        runs = [run(7), run(8, "ci-tests")]
        jobs = {7: [job(1, "runtime"), job(2, "package"), job(3, "ram")], 8: [job(4, "tests", run=8)]}
        self.assertEqual(serve.next_action(runs, jobs, SHA, serve.FAST_LANES, set()), ("serve", jobs[7][0]))
        jobs[7][0] = job(1, "runtime", "completed")
        self.assertEqual(serve.next_action(runs, jobs, SHA, serve.FAST_LANES, {1}), ("serve", jobs[8][0]))
        jobs[8][0] = job(4, "tests", "completed", run=8)
        self.assertEqual(serve.next_action(runs, jobs, SHA, serve.FAST_LANES, {1, 4}), ("cancel", runs[0]))

    def test_ignores_labels_of_other_runs_and_waits_for_both_workflows(self):
        runs = [run(7)]
        jobs = {7: [job(1, "tests", run=6), job(2, None, "in_progress")]}
        self.assertEqual(serve.next_action(runs, jobs, SHA, self.wanted, set()), ("wait", None))
        done = [run(7, status="completed")]
        self.assertEqual(serve.next_action(done, {7: []}, SHA, self.wanted, set()), ("wait", None))
        both = done + [run(8, "ci-tests", "completed")]
        self.assertEqual(serve.next_action(both, {7: [], 8: []}, SHA, self.wanted, set()), ("done", None))


class RepeatedAttemptTest(unittest.TestCase):
    def test_ignores_runs_of_an_earlier_attempt_for_the_same_sha(self):
        branch = serve.branch_for(689, SHA)
        listed = [dict(run(5), head_branch=branch), dict(run(9, "ci-tests"), head_branch=branch),
                  dict(run(7), head_branch=branch), dict(run(3), head_branch="other")]
        with patch.object(serve, "api", return_value={"workflow_runs": listed}):
            self.assertEqual([r["id"] for r in serve.runs_for(branch, SHA)], [5, 9, 7])
            self.assertEqual([r["id"] for r in serve.runs_for(branch, SHA, frozenset({5, 9}))], [7])


class GroupTest(unittest.TestCase):
    def setUp(self):
        self.branch = serve.branch_for(635, SHA)
        self.probe = f"{REPO}/.github/workflows/macos-local-probe.yml@{SHA}"
        self.state = {"id": 3, "name": serve.worker.GROUP, "visibility": "selected", "restricted_to_workflows": True,
                      "allows_public_repositories": True, "selected_workflows": [self.probe]}
        self.sent = []
        self.repos = {"total_count": 1, "repositories": [{"full_name": REPO}]}
        self.calls = []

    def fake(self, path, payload=None, method=None):
        self.calls.append((path, method))
        if path.endswith("/runner-groups"):
            return {"runner_groups": [dict(self.state)]}
        if path.endswith("/repositories"):
            return self.repos
        if method == "PATCH":
            self.sent.append(payload)
            self.state.update(payload)
            return {}
        raise AssertionError(path)

    def test_adds_and_removes_only_this_branch(self):
        with patch.object(serve, "api", side_effect=self.fake):
            entries = serve.set_group_entries(add=serve.entries_for(self.branch))
            self.assertEqual(entries, [self.probe] + serve.entries_for(self.branch))
            self.assertTrue(all(e.endswith(f"@refs/heads/{self.branch}") for e in entries[1:]))
            # The whole group state goes back, so GitHub cannot reset a field the call left out.
            self.assertEqual({k: self.sent[0][k] for k in ("name", "visibility", "allows_public_repositories")},
                             {"name": serve.worker.GROUP, "visibility": "selected", "allows_public_repositories": True})
            self.assertEqual(serve.set_group_entries(remove=serve.entries_for(self.branch)), [self.probe])
            calls = len(self.calls)
            serve.set_group_entries(remove=serve.entries_for(self.branch))
            self.assertEqual(len(self.calls), calls + 1)  # nothing to change: a single read, no PATCH

    def test_refuses_to_edit_an_unrestricted_group(self):
        self.state["restricted_to_workflows"] = False
        with patch.object(serve, "api", side_effect=self.fake), self.assertRaises(RuntimeError):
            serve.set_group_entries(add=serve.entries_for(self.branch))
        self.assertEqual(self.sent, [])

    def test_rejects_a_group_shared_with_another_repository(self):
        self.repos = {"total_count": 2, "repositories": [{"full_name": REPO}, {"full_name": "x/y"}]}
        with patch.object(serve, "api", side_effect=lambda p, payload=None, method=None:
                          {"id": 1} if p == serve.ROOT else self.fake(p, payload, method)), self.assertRaises(RuntimeError):
            serve.set_group_entries(add=serve.entries_for(self.branch))


if __name__ == "__main__":
    unittest.main()
