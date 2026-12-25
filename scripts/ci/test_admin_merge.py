"""python3 -m unittest discover -s scripts/ci -p 'test_admin_merge.py'"""
import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("admin_merge", Path(__file__).with_name("admin-merge.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

BRANCH = "ci/local-macos/pr-7/abc"
TESTS = ".github/workflows/ci-tests.yml"
RUNS = {
    1: {"path": m.PACKAGING, "event": "push", "head_branch": BRANCH},
    2: {"path": TESTS, "event": "push", "head_branch": BRANCH},
    3: {"path": TESTS, "event": "pull_request", "head_branch": "feat/x"},
    4: {"path": m.PACKAGING, "event": "pull_request", "head_branch": "feat/x"},
    5: {"path": TESTS, "event": "push", "head_branch": BRANCH},
}
for number, result in {1: "cancelled", 2: "cancelled", 3: "success", 4: "success", 5: "success"}.items():
    RUNS[number] |= {"id": number, "conclusion": result}
PKG, RAM = "Package and launch (macos-15)", "RAM budget 2 GB (macos-15)"
IDLE = {"runner_name": "", "steps": []}
BUSY = {"runner_name": "lawoss-ci-1", "steps": [{"name": "x"}]}


def check(id, name, conclusion, run=2, status="completed", slug="github-actions"):
    return {"id": id, "name": name, "conclusion": conclusion, "status": status, "started_at": f"2026-01-01T00:00:{id:02}Z",
            "details_url": f"https://github.com/o/r/actions/runs/{run}/job/{id}", "app": {"slug": slug, "id": 1}}


def blocked(checks, job=IDLE, statuses=()):
    return [c["name"] for c, _ in m.evaluate(checks, statuses, RUNS, lambda _: job, BRANCH)[0]]


class Checks(unittest.TestCase):
    def test_green(self):
        self.assertEqual(blocked([check(1, "a", "success"), check(2, "b", "skipped"), check(3, "c", "neutral")]), [])

    def test_fast_run_omission_passes(self):
        names = sorted(m.FAST_OMITTED)
        self.assertEqual(blocked([check(i, n, "cancelled", 1) for i, n in enumerate(names)]), [])

    def test_started_then_cancelled_blocks(self):
        self.assertEqual(blocked([check(1, PKG, "cancelled", 1)], BUSY), [PKG])

    def test_failure_of_omittable_job_blocks(self):
        self.assertEqual(blocked([check(1, RAM, "failure", 1)]), [RAM])

    def test_omission_does_not_hide_older_failure(self):
        self.assertEqual(blocked([check(1, PKG, "failure", 1), check(2, PKG, "cancelled", 1)]), [PKG])

    def test_omission_only_on_locked_branch_and_workflow(self):
        self.assertEqual(blocked([check(1, PKG, "cancelled", 4)]), [PKG])
        self.assertEqual(blocked([check(1, PKG, "cancelled", 5)]), [PKG])

    def test_other_cancelled_job_blocks(self):
        self.assertEqual(blocked([check(1, "macOS gate", "cancelled", 5)]), ["macOS gate"])
        self.assertEqual(blocked([check(1, "Package and launch (windows-2022)", "cancelled", 1)]),
                         ["Package and launch (windows-2022)"])

    def test_newer_success_replaces_older_failure(self):
        self.assertEqual(blocked([check(2, "macOS gate", "success"), check(1, "macOS gate", "failure")]), [])

    def test_unexpanded_job_of_superseded_run(self):
        self.assertEqual(blocked([check(1, "legalwork-tests", "cancelled", 2)]), [])
        self.assertEqual(blocked([check(1, "legalwork-tests", "cancelled", 2)], BUSY), ["legalwork-tests"])
        self.assertEqual(blocked([check(1, "legalwork-tests", "failure", 2)]), ["legalwork-tests"])
        self.assertEqual(blocked([check(1, "legalwork-tests", "cancelled", 5)]), ["legalwork-tests"])

    def test_older_failure_of_superseded_run_still_blocks(self):
        self.assertEqual(blocked([check(1, "t", "failure", 2), check(2, "t", "cancelled", 2)]), ["t"])

    def test_newer_failure_blocks(self):
        self.assertEqual(blocked([check(1, "t", "success"), check(2, "t", "failure")]), ["t"])

    def test_newer_skip_does_not_replace_failure(self):
        self.assertEqual(blocked([check(1, "t", "failure"), check(2, "t", "skipped")]), ["t"])

    def test_locked_branch_success_does_not_hide_pr_failure(self):
        self.assertEqual(blocked([check(1, "t", "failure", 3), check(2, "t", "success", 2)]), ["t"])

    def test_running_and_unknown_run_block(self):
        self.assertEqual(blocked([check(1, "t", None, status="in_progress"), check(2, "t", "success")]), ["t"])
        self.assertEqual(blocked([check(1, "t", "success", 99)]), ["t"])

    def test_optional_ignored_and_external_checked(self):
        self.assertEqual(blocked([check(1, "Native ISIR (x, nepovinné)", "failure")]), [])
        self.assertEqual(blocked([check(1, "ext", "failure", 99, slug="other")]), ["ext"])

    def test_commit_status(self):
        self.assertEqual(blocked([], statuses=[{"context": "s", "state": "pending"}]), ["s"])

    def test_required_uses_latest_result(self):
        rules = [{"context": "gate", "integration_id": 1}]
        self.assertEqual(m.missing_required(rules, []), ["gate"])
        self.assertEqual(m.missing_required(rules, [check(1, "gate", "failure"), check(2, "gate", "success")]), [])
        self.assertEqual(m.missing_required(rules, [check(1, "gate", "success"), check(2, "gate", "cancelled")]), ["gate"])
        self.assertEqual(m.missing_required([{"context": "gate", "integration_id": 9}], [check(1, "gate", "success")]), ["gate"])

    def test_pr_must_be_open_local_and_at_the_approved_head(self):
        repo = {"full_name": m.REPO}
        pr = {"state": "open", "draft": False, "base": {"ref": "dev", "repo": repo}, "head": {"sha": "a", "repo": repo}}
        self.assertIsNone(m.pr_problem(pr, "a"))
        for change in ({"state": "closed"}, {"draft": True}, {"base": {"ref": "main", "repo": repo}},
                       {"head": {"sha": "a", "repo": {"full_name": "x/fork"}}}, {"head": {"sha": "a", "repo": None}},
                       {"head": {"sha": "b", "repo": repo}}):
            self.assertIsNotNone(m.pr_problem({**pr, **change}, "a"), change)

    def test_mac_busy_on_locked_branch_or_running_alpha_job(self):
        with patch.object(m, "api", return_value=[{"ref": "refs/heads/" + BRANCH}]):
            self.assertEqual(m.mac_busy(), BRANCH)
        job = {"status": "in_progress", "runner_name": "lawoss-ci-1", "html_url": "u"}
        for jobs, expected in (([job], "u"), ([{**job, "status": "queued", "runner_name": None}], None)):
            with patch.object(m, "api", return_value=[]), patch.object(m, "every", side_effect=[[{"id": 1}], jobs]):
                self.assertEqual(m.mac_busy(), expected)

    def test_refusal_never_merges(self):
        with patch.object(m, "refusal", return_value="dôvod"), patch.object(m, "api") as api, \
                patch.object(m.sys, "argv", ["x", "7", "a" * 40]):
            self.assertRaises(RuntimeError, m.main)
        api.assert_not_called()

    def test_dry_run_never_merges_and_merge_pins_the_head(self):
        with patch.object(m, "refusal", return_value=None), patch.object(m, "api", return_value={"sha": "x"}) as api, \
                patch("builtins.print"):
            with patch.object(m.sys, "argv", ["x", "--dry-run", "7", "a" * 40]):
                m.main()
            api.assert_not_called()
            with patch.object(m.sys, "argv", ["x", "7", "a" * 40]):
                m.main()
            api.assert_called_once_with(f"{m.ROOT}/pulls/7/merge", {"sha": "a" * 40, "merge_method": "merge"}, "PUT")


if __name__ == "__main__":
    unittest.main()
