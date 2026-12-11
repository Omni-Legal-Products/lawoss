import copy
import importlib.util
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import quote

spec = importlib.util.spec_from_file_location("worker", Path(__file__).with_name("one-job.py"))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
SHA = "a" * 40


class RunnerEnvironmentTest(unittest.TestCase):
    def test_guest_runner_exposes_homebrew_after_system_tools(self):
        with tempfile.TemporaryDirectory() as home:
            runner = Path(home, "lawoss-runner")
            runner.mkdir()
            stub = runner / "run.sh"
            stub.write_text('#!/bin/bash\nprintf "%s\\n" "$PATH"\n')
            stub.chmod(0o700)
            result = subprocess.run(["/bin/bash", "-c", worker.START], input="test-job\n", text=True,
                                    env={"HOME": home, "PATH": "/untrusted"}, capture_output=True, check=True)
            self.assertEqual(result.stdout.strip(), "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin")


class AdmissionTest(unittest.TestCase):
    def setUp(self):
        self.run = {"event": "workflow_dispatch", "id": 10, "run_attempt": 2, "path": ".github/workflows/ci-tests.yml",
                    "repository": {"full_name": worker.REPO}, "head_repository": {"full_name": worker.REPO}}
        self.job = {"run_id": 10, "status": "queued", "labels": [f"lawoss-{SHA}-10-2-probe"]}

    def test_admits_exact_job(self):
        self.assertEqual(worker.admit(self.job, self.run, SHA), self.job["labels"][0])

    def test_dispatch_and_pull_request_never_reach_the_isolated_mac(self):
        # Workflows route macOS only from the locked PR branch push; a dispatch has no reviewed-head binding.
        run = {**self.run, "head_sha": SHA, "head_branch": "fix/x"}
        for lane, path in [("tests", "ci-tests"), ("runtime", "ci-desktop-packaging"), ("package", "ci-desktop-packaging")]:
            job = {**self.job, "labels": [f"lawoss-{SHA}-10-2-{lane}"]}
            for event in ["workflow_dispatch", "pull_request"]:
                with self.subTest(lane=lane, event=event), patch.object(worker, "api", side_effect=AssertionError), \
                        self.assertRaises(RuntimeError):
                    worker.admit(job, {**run, "event": event, "path": f".github/workflows/{path}.yml"}, SHA)

    def test_rejects_mismatch(self):
        for change in [{"status": "completed"}, {"run_id": 9}, {"labels": ["macos-15"]},
                       {"labels": [f"lawoss-{SHA}-10-1-tests"]}, {"labels": [f"lawoss-{'b' * 40}-10-2-tests"]}]:
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                worker.admit({**self.job, **change}, self.run, SHA)

    def test_rejects_fork_and_unknown_workflow(self):
        for change in [{"head_repository": {"full_name": "fork/lawoss"}}, {"path": ".github/workflows/release.yml"}]:
            with self.subTest(change=change), self.assertRaises(RuntimeError):
                worker.admit(self.job, {**self.run, **change}, SHA)

    def test_group_scope(self):
        group = {"name": worker.GROUP, "id": 3, "visibility": "selected", "restricted_to_workflows": True,
                 "selected_workflows": [f"{worker.REPO}/.github/workflows/macos-local-probe.yml@{SHA}"]}
        repos = {"total_count": 1, "repositories": [{"full_name": worker.REPO}]}
        with patch.object(worker, "api", side_effect=[{"runner_groups": [group]}, repos]):
            self.assertEqual(worker.group_for_job(), 3)
        for change in [{"restricted_to_workflows": False}, {"visibility": "all"},
                       {"selected_workflows": [f"{worker.REPO}/.github/workflows/ci-tests.yml@refs/heads/unreviewed"]}]:
            with self.subTest(change=change), patch.object(worker, "api", return_value={"runner_groups": [{**group, **change}]}), self.assertRaises(RuntimeError):
                worker.group_for_job()
        with patch.object(worker, "api", side_effect=[{"runner_groups": [group]}, {**repos, "total_count": 2}]), self.assertRaises(RuntimeError):
            worker.group_for_job()

class LockedPushTest(unittest.TestCase):
    def setUp(self):
        self.branch = f"ci/local-macos/pr-636/{SHA}"
        self.path = ".github/workflows/ci-tests.yml"
        repo = {"full_name": worker.REPO}
        self.run = {"event": "push", "id": 10, "run_attempt": 2, "path": self.path, "head_sha": SHA,
                    "head_branch": self.branch, "actor": {"id": 421}, "repository": repo, "head_repository": repo}
        self.job = {"run_id": 10, "run_attempt": 2, "name": "legalwork-tests (macos-15)",
                    "status": "queued", "labels": [f"lawoss-{SHA}-10-2-tests"]}
        self.pr = {"state": "open", "number": 636, "head": {"ref": "feat/candidate", "repo": repo, "sha": SHA},
                   "base": {"ref": "dev", "repo": repo}}
        root = f"repos/{worker.REPO}"
        self.protection = f"{root}/branches/{quote(self.branch, safe='')}/protection"
        self.ref = f"{root}/git/ref/heads/{self.branch}"
        self.refs = {"user": {"id": 421}, self.protection: {"lock_branch": {"enabled": True}, "enforce_admins": {"enabled": True}},
                     self.ref: {"ref": f"refs/heads/{self.branch}", "object": {"type": "commit", "sha": SHA}},
                     f"{root}/pulls/636": self.pr, f"{root}/compare/dev...{SHA}": {"behind_by": 0}}
        self.pin = f"{worker.REPO}/{self.path}@refs/heads/{self.branch}"
        self.previous = f"{worker.REPO}/.github/workflows/macos-local-probe.yml@{SHA}"
        self.group = {"name": worker.GROUP, "id": 3, "visibility": "selected", "restricted_to_workflows": True,
                      "selected_workflows": [self.previous, self.pin]}
        self.refs[f"orgs/{worker.ORG}/actions/runner-groups"] = {"runner_groups": [self.group]}
        self.refs[f"orgs/{worker.ORG}/actions/runner-groups/3/repositories"] = {"total_count": 1, "repositories": [repo]}

    def test_locked_push_serves_only_its_lane_and_workflow(self):
        for lane, path, name in [
            ("tests", "ci-tests", "legalwork-tests (macos-15)"),
            ("runtime", "ci-desktop-packaging", "sandbox-runtime / runtime (macos-15, darwin, arm64, aarch64)"),
            ("package", "ci-desktop-packaging", "Package and launch (macos-15)"),
        ]:
            label = f"lawoss-{SHA}-10-2-{lane}"
            with self.subTest(lane=lane), patch.object(worker, "api", side_effect=self.refs.__getitem__):
                self.assertEqual(worker.admit({**self.job, "name": name, "labels": [label]},
                                              {**self.run, "path": f".github/workflows/{path}.yml"}, SHA), label)
        for key, bad in [("name", "Unrelated"), ("run_attempt", 1), ("labels", self.job["labels"] + ["other"])]:
            with self.subTest(key=key), patch.object(worker, "api", side_effect=self.refs.__getitem__), self.assertRaises(RuntimeError):
                worker.admit({**self.job, key: bad}, self.run, SHA)
        for key, bad in [("actor", {"id": 422}), ("event", "pull_request"), ("head_branch", "feat/candidate"),
                         ("head_branch", f"ci/local-macos/pr-0636/{SHA}"), ("head_branch", f"ci/local-macos/pr-636/{'b'*40}"),
                         ("head_sha", "b"*40), ("path", ".github/workflows/ci-desktop-packaging.yml")]:
            with self.subTest(key=key), patch.object(worker, "api", side_effect=self.refs.__getitem__), self.assertRaises(RuntimeError):
                worker.admit(self.job, {**self.run, key: bad}, SHA)

    def test_ram_and_isir_require_their_exact_locked_push_job(self):
        path = ".github/workflows/ci-desktop-packaging.yml"
        run = {**self.run, "path": path}
        jobs = {"ram": "RAM budget 2 GB (macos-15)", "isir": "Native ISIR (macos-15, nepovinné)"}
        for lane, name in jobs.items():
            label = f"lawoss-{SHA}-10-2-{lane}"
            job = {**self.job, "name": name, "labels": [label]}
            with self.subTest(lane=lane), patch.object(worker, "api", side_effect=self.refs.__getitem__):
                self.assertEqual(worker.admit(job, run, SHA), label)
                for invalid in [self.run, {**run, "event": "workflow_dispatch"}, {**run, "event": "pull_request"}]:
                    with self.assertRaises(RuntimeError):
                        worker.admit(job, invalid, SHA)
                with self.assertRaises(RuntimeError):
                    worker.admit({**job, "name": "Package and launch (macos-15)"}, run, SHA)
                self.group["selected_workflows"] = [self.pin]
                with self.assertRaises(RuntimeError):
                    worker.group_for_job(run, SHA, lane)
                self.group["selected_workflows"] = [f"{worker.REPO}/{path}@refs/heads/{self.branch}"]
                self.assertEqual(worker.group_for_job(run, SHA, lane), 3)

    def test_lock_current_tip_and_both_pr_repositories_are_required(self):
        for path, replacement in [
            (self.protection, {}), (self.protection, {"lock_branch": {"enabled": True}}),
            (self.protection, {**self.refs[self.protection], "lock_branch": {"enabled": False}}),
            (self.protection, {**self.refs[self.protection], "allow_deletions": {"enabled": True}}),
            (self.ref, {**self.refs[self.ref], "object": {"type": "commit", "sha": "b"*40}}),
            (f"repos/{worker.REPO}/compare/dev...{SHA}", {"behind_by": 1}),
        ]:
            with self.subTest(path=path, response=replacement), patch.object(worker, "api", side_effect={**self.refs, path: replacement}.__getitem__), self.assertRaises(RuntimeError):
                worker.admit(self.job, self.run, SHA)
        for keys, value in [(("number",), 635), (("state",), "closed"), (("base", "ref"), "other"),
                            (("head", "ref"), self.branch), (("head", "sha"), "b"*40),
                            (("head", "repo"), {"full_name": "fork/lawoss"}), (("base", "repo"), {"full_name": "fork/lawoss"})]:
            pr = copy.deepcopy(self.pr)
            target = pr
            for key in keys[:-1]:
                target = target[key]
            target[keys[-1]] = value
            with self.subTest(keys=keys), patch.object(worker, "api", side_effect={**self.refs, f"repos/{worker.REPO}/pulls/636": pr}.__getitem__), self.assertRaises(RuntimeError):
                worker.admit(self.job, self.run, SHA)

    def test_nightly_branch_serves_only_a_commit_already_on_dev(self):
        branch = f"ci/local-macos/pr-0/{SHA}"
        root = f"repos/{worker.REPO}"
        refs = {**self.refs, f"{root}/branches/{quote(branch, safe='')}/protection": self.refs[self.protection],
                f"{root}/git/ref/heads/{branch}": {"ref": f"refs/heads/{branch}", "object": {"type": "commit", "sha": SHA}},
                f"{root}/compare/dev...{SHA}": {"behind_by": 3, "ahead_by": 0}}
        del refs[f"{root}/pulls/636"]
        run = {**self.run, "head_branch": branch}
        with patch.object(worker, "api", side_effect=refs.__getitem__):
            self.assertEqual(worker.admit(self.job, run, SHA), f"lawoss-{SHA}-10-2-tests")
        for compare in [{"behind_by": 0, "ahead_by": 1}, {}]:
            with self.subTest(compare=compare), patch.object(worker, "api", side_effect={**refs, f"{root}/compare/dev...{SHA}": compare}.__getitem__), \
                    self.assertRaises(RuntimeError):
                worker.admit(self.job, run, SHA)
        with patch.object(worker, "api", side_effect={**refs, f"{root}/branches/{quote(branch, safe='')}/protection": {}}.__getitem__), \
                self.assertRaises(RuntimeError):
            worker.admit(self.job, run, SHA)

    def test_group_revalidates_current_lock_and_requires_the_job_definition(self):
        with patch.object(worker, "api", side_effect=self.refs.__getitem__):
            self.assertEqual(worker.group_for_job(self.run, SHA, "tests"), 3)
        for refs in [[self.previous], [self.pin.replace("pr-636", "pr-635")], [self.pin + "/other"],
                     [self.pin, self.pin.replace("ci-tests", "macos-local-probe")]]:
            self.group["selected_workflows"] = refs
            with self.subTest(refs=refs), patch.object(worker, "api", side_effect=self.refs.__getitem__), self.assertRaises(RuntimeError):
                worker.group_for_job(self.run, SHA, "tests")
        self.group["selected_workflows"] = [self.pin]
        self.refs[self.protection]["enforce_admins"]["enabled"] = False
        with patch.object(worker, "api", side_effect=self.refs.__getitem__), self.assertRaises(RuntimeError):
            worker.group_for_job(self.run, SHA, "tests")


class AlphaDispatchTest(unittest.TestCase):
    def setUp(self):
        repo = {"full_name": worker.REPO}
        self.run = {"event": "workflow_dispatch", "id": 10, "run_attempt": 1, "path": worker.ALPHA, "head_sha": SHA,
                    "head_branch": "dev", "actor": {"id": 421}, "repository": repo, "head_repository": repo}
        self.jobs = {lane: {"run_id": 10, "run_attempt": 1, "name": name, "status": "queued",
                            "labels": [f"lawoss-{SHA}-10-1-{lane}"]} for lane, name in worker.ALPHA_JOB_NAMES.items()}
        root = f"repos/{worker.REPO}"
        self.dev = f"{root}/git/ref/heads/dev"
        self.refs = {"user": {"id": 421}, self.dev: {"object": {"type": "commit", "sha": SHA}}}
        self.group = {"name": worker.GROUP, "id": 3, "visibility": "selected", "restricted_to_workflows": True,
                      "selected_workflows": [f"{worker.REPO}/{path}@refs/heads/dev" for path in worker.ALPHA_DEFINITIONS.values()]}
        self.refs[f"orgs/{worker.ORG}/actions/runner-groups"] = {"runner_groups": [self.group]}
        self.refs[f"orgs/{worker.ORG}/actions/runner-groups/3/repositories"] = {"total_count": 1, "repositories": [repo]}

    def test_serves_the_operator_alpha_from_the_reviewed_dev_tip(self):
        for lane, job in self.jobs.items():
            with self.subTest(lane=lane), patch.object(worker, "api", side_effect=self.refs.__getitem__):
                self.assertEqual(worker.admit(job, self.run, SHA), job["labels"][0])
                self.assertEqual(worker.group_for_job(self.run, SHA, lane), 3)

    def test_rejects_other_dispatches_jobs_and_moved_dev(self):
        job = self.jobs["alpha"]
        for key, bad in [("event", "push"), ("event", "pull_request"), ("path", ".github/workflows/alpha-windows-x64.yml"),
                         ("head_branch", "feat/x"), ("head_sha", "b" * 40), ("actor", {"id": 422})]:
            with self.subTest(key=key), patch.object(worker, "api", side_effect=self.refs.__getitem__), self.assertRaises(RuntimeError):
                worker.admit(job, {**self.run, key: bad}, SHA)
        for key, bad in [("name", "sandbox-runtime / runtime (macos-15, darwin, arm64, aarch64)"), ("run_attempt", 2),
                         ("labels", job["labels"] + ["other"])]:
            with self.subTest(key=key), patch.object(worker, "api", side_effect=self.refs.__getitem__), self.assertRaises(RuntimeError):
                worker.admit({**job, key: bad}, self.run, SHA)
        moved = {**self.refs, self.dev: {"object": {"type": "commit", "sha": "b" * 40}}}
        with patch.object(worker, "api", side_effect=moved.__getitem__), self.assertRaises(RuntimeError):
            worker.admit(job, self.run, SHA)

    def test_group_must_allow_the_lane_definition_on_dev(self):
        for lane in worker.ALPHA_JOB_NAMES:
            self.group["selected_workflows"] = [e for e in self.group["selected_workflows"]
                                                if not e.endswith(f"{worker.ALPHA_DEFINITIONS[lane]}@refs/heads/dev")]
            with self.subTest(lane=lane), patch.object(worker, "api", side_effect=self.refs.__getitem__), self.assertRaises(RuntimeError):
                worker.group_for_job(self.run, SHA, lane)
            self.setUp()
        self.group["selected_workflows"].append(f"{worker.REPO}/{worker.ALPHA}@refs/heads/feat/x")
        with patch.object(worker, "api", side_effect=self.refs.__getitem__), self.assertRaises(RuntimeError):
            worker.group_for_job(self.run, SHA, "alpha")
