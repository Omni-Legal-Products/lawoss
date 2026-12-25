import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("serve_alpha", Path(__file__).with_name("serve-alpha.py"))
alpha = importlib.util.module_from_spec(spec)
spec.loader.exec_module(alpha)
SHA = "a" * 40


class ServeAlphaTest(unittest.TestCase):
    def setUp(self):
        repo = {"full_name": alpha.REPO}
        self.run = {"id": 10, "run_attempt": 1, "event": "workflow_dispatch", "path": alpha.worker.ALPHA, "head_branch": "dev",
                    "head_sha": SHA, "actor": {"id": 7}, "repository": repo, "status": "in_progress"}

    def job(self, id, lane, status="queued"):
        return {"id": id, "status": status, "labels": [f"lawoss-{SHA}-10-1-{lane}"]}

    def test_serves_runtime_before_build_and_never_twice(self):
        jobs = [self.job(2, "alpha"), self.job(1, "alpharuntime"), {"id": 3, "status": "queued", "labels": ["ubuntu-latest"]}]
        self.assertEqual(alpha.next_job(self.run, jobs, SHA, set())["id"], 1)
        self.assertEqual(alpha.next_job(self.run, jobs, SHA, {1})["id"], 2)
        self.assertIsNone(alpha.next_job(self.run, jobs, SHA, {1, 2}))
        self.assertIsNone(alpha.next_job({**self.run, "run_attempt": 2}, jobs, SHA, set()))

    def test_serves_the_signed_engine_first(self):
        jobs = [self.job(1, "alpharuntime"), self.job(3, "alphaengine")]
        self.assertEqual(alpha.next_job(self.run, jobs, SHA, set())["id"], 3)
        self.assertEqual(alpha.next_job(self.run, jobs, SHA, {3})["id"], 1)

    def test_only_the_operators_dev_dispatch_at_the_reviewed_tip(self):
        refs = {"user": {"id": 7}, f"repos/{alpha.REPO}/actions/runs/10": self.run,
                f"repos/{alpha.REPO}/git/ref/heads/dev": {"object": {"type": "commit", "sha": SHA}}}
        with patch.object(alpha.worker, "api", side_effect=refs.__getitem__):
            self.assertEqual(alpha.check_run(10, SHA), self.run)
        for key, bad in [("event", "push"), ("head_branch", "feat/x"), ("head_sha", "b" * 40), ("actor", {"id": 8}),
                         ("path", ".github/workflows/ci-tests.yml")]:
            changed = {**refs, f"repos/{alpha.REPO}/actions/runs/10": {**self.run, key: bad}}
            with self.subTest(key=key), patch.object(alpha.worker, "api", side_effect=changed.__getitem__), self.assertRaises(RuntimeError):
                alpha.check_run(10, SHA)
        moved = {**refs, f"repos/{alpha.REPO}/git/ref/heads/dev": {"object": {"type": "commit", "sha": "b" * 40}}}
        with patch.object(alpha.worker, "api", side_effect=moved.__getitem__), self.assertRaises(RuntimeError):
            alpha.check_run(10, SHA)

    def test_group_entries_are_the_dev_definitions(self):
        self.assertEqual(sorted(alpha.ENTRIES), sorted([
            f"{alpha.REPO}/.github/workflows/alpha-macos-aarch64.yml@refs/heads/dev",
            f"{alpha.REPO}/.github/workflows/ci-opencode-derivative.yml@refs/heads/dev",
            f"{alpha.REPO}/.github/workflows/sandbox-runtime.yml@refs/heads/dev"]))
