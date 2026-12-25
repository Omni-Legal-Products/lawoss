#!/usr/bin/env python3
"""Serve the macOS jobs of one operator-dispatched alpha run on the isolated Mac.

Dispatch alpha-macos-aarch64.yml from dev with isolated_macos=true, then run this from a reviewed dev
checkout with the run ID and the dev SHA you reviewed. The script temporarily allows the alpha job
definitions on dev in the runner group, serves the signed engine, the protected runtime and the build, each in its own
disposable VM (one-job.py), and removes only the entries it added.
"""
import argparse
import fcntl
import importlib.util
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

spec = importlib.util.spec_from_file_location("one_job", Path(__file__).with_name("one-job.py"))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
pr_spec = importlib.util.spec_from_file_location("serve_pr", Path(__file__).with_name("serve-pr.py"))
serve_pr = importlib.util.module_from_spec(pr_spec)
pr_spec.loader.exec_module(serve_pr)
require, REPO, BASE = worker.require, worker.REPO, worker.BASE
ROOT = f"repos/{REPO}"
ENTRIES = [f"{REPO}/{path}@refs/heads/{BASE}" for path in worker.ALPHA_DEFINITIONS.values()]
LANE_ORDER = ("alphaengine", "alpharuntime", "alpha")
POLL = 20
DEADLINE = 6 * 3600


def check_run(run_id, sha):
    run = worker.api(f"{ROOT}/actions/runs/{run_id}")
    require(run["event"] == "workflow_dispatch" and run["path"] == worker.ALPHA and run["head_branch"] == BASE
            and run["head_sha"] == sha and run["repository"]["full_name"] == REPO,
            "Expected an alpha-macos-aarch64.yml dispatch from dev at the reviewed SHA")
    require(run["actor"]["id"] == worker.api("user")["id"], "Serve only an alpha you dispatched yourself")
    worker.check_dev_tip(sha)
    return run


def next_job(run, jobs, sha, served):
    queued = [(LANE_ORDER.index(lane), job) for job in jobs
              if (lane := serve_pr.lane_of(job, run, sha)) in LANE_ORDER
              and job["status"] == "queued" and job["id"] not in served]
    return min(queued, key=lambda item: item[0])[1] if queued else None


def serve(run_id, sha):
    check_run(run_id, sha)
    added = [entry for entry in ENTRIES if entry not in (serve_pr.group().get("selected_workflows") or [])]
    results, served = [], set()
    try:
        serve_pr.set_group_entries(add=added)
        end = time.monotonic() + DEADLINE
        while time.monotonic() < end:
            run = check_run(run_id, sha)
            job = next_job(run, serve_pr.jobs_for(run), sha, served)
            if job:
                served.add(job["id"])
                print(f"Serving {job['name']} ({job['html_url']})", flush=True)
                try:
                    vm, url = worker.work(job["id"], sha)
                    results.append(f"- {job['name']}: success, {vm}, {url}")
                except (RuntimeError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
                    results.append(f"- {job['name']}: {error}, {job['html_url']}")
                continue
            if run["status"] == "completed":
                break
            time.sleep(POLL)
        else:
            raise RuntimeError("The alpha run did not finish within the deadline")
    finally:
        try:
            serve_pr.set_group_entries(remove=added)
        finally:
            print("\n".join(results or ["- no macOS job served"]))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("run_id", type=int)
    p.add_argument("approved_sha")
    args = p.parse_args()
    require(re.fullmatch("[0-9a-f]{40}", args.approved_sha), "A full SHA is required")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    state = Path.home() / "Library/Caches/sk.lawoss.ci"
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (state / "worker.lock").open("a") as held:
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            serve(args.run_id, args.approved_sha)
        except RuntimeError as error:
            sys.exit(str(error))
