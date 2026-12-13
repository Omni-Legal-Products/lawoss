#!/usr/bin/env python3
"""Serve the macOS checks of one reviewed LAWOSS PR head on the isolated local Mac.

One operator command replaces the manual steps of docs/testing/macos-local-runner.md:
create and lock ci/local-macos/pr-N/SHA, allow its job definitions in the runner group,
serve each macOS job in its own disposable VM (one-job.py), then remove the group entries
and the branch. Run it from a reviewed checkout of dev, never from the candidate branch.
"""
import argparse
import fcntl
import importlib.util
import json
from pathlib import Path
import signal
import subprocess
import sys
import time
from urllib.parse import quote

spec = importlib.util.spec_from_file_location("one_job", Path(__file__).with_name("one-job.py"))
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)
require, REPO, ORG, BASE = worker.require, worker.REPO, worker.ORG, worker.BASE
ROOT = f"repos/{REPO}"
WORKFLOW_FILES = ("ci-tests.yml", "ci-desktop-packaging.yml", "sandbox-runtime.yml")
RUN_PATHS = {".github/workflows/ci-tests.yml", ".github/workflows/ci-desktop-packaging.yml"}
LANE_ORDER = ("runtime", "tests", "package", "ram", "isir")
FULL_LANES = frozenset({"runtime", "tests", "package", "ram"})
# Rýchly pruh cez deň: povinný `macOS gate` potrebuje len testy; balenie a RAM overí nočný beh nad dev.
FAST_LANES = frozenset({"runtime", "tests"})
# Files whose PR version defines what runs in the guest or how the host admits it.
SENSITIVE = (".github/", "scripts/ci/local-mac/")
POLL = 20
DEADLINE = 6 * 3600
# GitHub starts the push runs within seconds of the branch creation.
RUNS_APPEAR = 600
# The compare API lists at most 300 files; a longer list may hide a CI definition change.
COMPARE_LIMIT = 300


def api(path, payload=None, method=None):
    return worker.api(path, payload, method)


def branch_for(pr, sha):
    return f"ci/local-macos/pr-{pr}/{sha}"


def entries_for(branch):
    return [f"{REPO}/.github/workflows/{name}@refs/heads/{branch}" for name in WORKFLOW_FILES]


def check_pr(number, sha, workflows_reviewed):
    """The operator approves exactly this head; workflow changes need an explicit second look."""
    pr = api(f"{ROOT}/pulls/{number}")
    require(pr["number"] == number and pr["state"] == "open" and pr["base"]["ref"] == BASE
            and pr["base"]["repo"]["full_name"] == REPO, "Expected an open PR into dev")
    require(pr["head"]["repo"]["full_name"] == REPO,
            "PR from a fork: its code never runs on the local Mac. Move reviewed commits to a LAWOSS branch first")
    require(pr["head"]["sha"] == sha, f"PR head is {pr['head']['sha']}, not the reviewed {sha}")
    compare = api(f"{ROOT}/compare/{BASE}...{sha}")
    require(compare["behind_by"] == 0, "PR branch does not contain the current dev. Merge dev and review the new head")
    files = compare.get("files", [])
    changed = sorted(f["filename"] for f in files if f["filename"].startswith(SENSITIVE))
    if len(files) >= COMPARE_LIMIT:
        changed.append(f"(zoznam skrátený na {COMPARE_LIMIT} súborov, skontroluj celý diff)")
    require(not changed or workflows_reviewed,
            "This head changes CI definitions that would run on the Mac. Review them, then pass --workflows-reviewed: "
            + ", ".join(changed))
    return pr


def lock(branch, sha):
    api(f"{ROOT}/git/refs", {"ref": f"refs/heads/{branch}", "sha": sha}, "POST")
    api(f"{ROOT}/branches/{quote(branch, safe='')}/protection",
        {"required_status_checks": None, "enforce_admins": True, "required_pull_request_reviews": None,
         "restrictions": None, "lock_branch": True, "allow_force_pushes": False, "allow_deletions": False}, "PUT")
    worker.check_locked_push(branch, sha)


def branch_exists(branch):
    result = subprocess.run(["gh", "api", f"{ROOT}/git/ref/heads/{branch}"], capture_output=True, text=True)
    if result.returncode == 0:
        return json.loads(result.stdout).get("ref") == f"refs/heads/{branch}"
    require("(HTTP 404)" in result.stderr, f"Cannot read {branch}: {result.stderr.strip()}")
    return False


def group():
    found = [g for g in api(f"orgs/{ORG}/actions/runner-groups")["runner_groups"] if g["name"] == worker.GROUP]
    require(len(found) == 1, "Missing the isolated runner group")
    return found[0]


def set_group_entries(add=(), remove=()):
    """Change only the given workflow entries, then read back both group settings."""
    current = group()
    require(current["restricted_to_workflows"] and current["visibility"] == "selected",
            "Runner group lost its workflow or repository restriction. Fix it before any change")
    before = current.get("selected_workflows") or []
    entries = [e for e in before if e not in remove]
    entries += [e for e in add if e not in entries]
    if entries == before:
        return entries
    require(entries, "The group must keep at least its reviewed probe entry")
    base = f"orgs/{ORG}/actions/runner-groups/{current['id']}"
    # PATCH requires the name, and an omitted field may fall back to its default (for example
    # allows_public_repositories=false, which would stop jobs of the public LAWOSS repository).
    body = {key: current[key] for key in ("name", "visibility", "allows_public_repositories") if key in current}
    if current.get("network_configuration_id"):
        body["network_configuration_id"] = current["network_configuration_id"]
    api(base, {**body, "restricted_to_workflows": True, "selected_workflows": entries}, "PATCH")
    repos = api(base + "/repositories")
    if not (repos["total_count"] == 1 and repos["repositories"][0]["full_name"] == REPO):
        # GitHub may clear the repository selection when a group changes.
        api(base + "/repositories", {"selected_repository_ids": [api(ROOT)["id"]]}, "PUT")
    after = group()
    require(after["restricted_to_workflows"] and after["visibility"] == "selected"
            and after.get("allows_public_repositories") == current.get("allows_public_repositories")
            and sorted(after.get("selected_workflows") or []) == sorted(entries), "Group settings did not apply as sent")
    repos = api(base + "/repositories")
    require(repos["total_count"] == 1 and repos["repositories"][0]["full_name"] == REPO,
            "Runner group must be exclusive to LAWOSS")
    return entries


def runs_for(branch, sha, earlier=frozenset()):
    """Runs of this attempt; `earlier` holds run IDs of a previous attempt for the same SHA."""
    runs = api(f"{ROOT}/actions/runs?branch={quote(branch, safe='')}&event=push&head_sha={sha}&per_page=20")
    return [r for r in runs["workflow_runs"]
            if r["path"] in RUN_PATHS and r["head_branch"] == branch and r["id"] not in earlier]


def jobs_for(run):
    return api(f"{ROOT}/actions/runs/{run['id']}/jobs?filter=latest&per_page=100")["jobs"]


def lane_of(job, run, sha):
    prefix = f"lawoss-{sha}-{run['id']}-{run['run_attempt']}-"
    lanes = [label[len(prefix):] for label in job.get("labels", []) if label.startswith(prefix)]
    return lanes[0] if len(lanes) == 1 else None


def next_action(runs, jobs_by_run, sha, wanted, served):
    """Return ("serve", job), ("cancel", run), ("wait", None) or ("done", None)."""
    queued = []
    for run in runs:
        for job in jobs_by_run[run["id"]]:
            lane = lane_of(job, run, sha)
            if lane in wanted and job["status"] == "queued" and job["id"] not in served:
                queued.append((LANE_ORDER.index(lane), job))
    if queued:
        return "serve", min(queued, key=lambda item: item[0])[1]
    for run in runs:
        if run["status"] == "completed":
            continue
        jobs = jobs_by_run[run["id"]]
        active = [j for j in jobs if j["status"] != "completed"]
        stuck = [j for j in active if lane_of(j, run, sha) and (lane_of(j, run, sha) not in wanted or j["id"] in served)]
        # Only Mac jobs nobody will serve are left: end the run instead of leaving the PR pending.
        if active and len(stuck) == len(active):
            return "cancel", run
    if runs and len(runs) == len(RUN_PATHS) and all(r["status"] == "completed" for r in runs):
        return "done", None
    return "wait", None


def comment(number, body, enabled):
    if enabled:
        api(f"{ROOT}/issues/{number}/comments", {"body": body}, "POST")


def cancel_active(branch, sha):
    for run in runs_for(branch, sha):
        if run["status"] != "completed":
            subprocess.run(["gh", "api", "-X", "POST", f"{ROOT}/actions/runs/{run['id']}/cancel"], capture_output=True)


def cleanup(branch, sha):
    """Remove only this branch's group entries, then unlock and delete the branch."""
    cancel_active(branch, sha)
    set_group_entries(remove=entries_for(branch))
    if branch_exists(branch):
        result = subprocess.run(["gh", "api", "-X", "DELETE", f"{ROOT}/branches/{quote(branch, safe='')}/protection"],
                                capture_output=True, text=True)
        require(result.returncode == 0 or "(HTTP 404)" in result.stderr, "Cannot unlock the branch")
        api(f"{ROOT}/git/refs/heads/{branch}", method="DELETE")
    try:
        leftovers = subprocess.run([worker.TART, "list", "--quiet"], capture_output=True, text=True).stdout.split()
    except OSError:
        leftovers = []
    stale = [vm for vm in leftovers if vm.startswith("lawoss-ci-")]
    if stale:
        print("Check and delete leftover guests with `tart delete`: " + ", ".join(stale), file=sys.stderr)


def serve(number, sha, wanted, notify):
    branch = branch_for(number, sha)
    # Never take over or delete a branch this command did not create.
    require(not branch_exists(branch), f"{branch} already exists. Finish or clean it up first (--cleanup)")
    results = []
    # A repeated attempt for the same SHA reuses the branch name; GitHub still lists the earlier
    # runs, which would otherwise never let this attempt look finished.
    earlier = frozenset(r["id"] for r in runs_for(branch, sha))
    try:
        lock(branch, sha)
        set_group_entries(add=entries_for(branch))
        comment(number, f"macOS kontroly pre `{sha}` bežia na izolovanom Macu (vetva `{branch}`).", notify)
        served, started = set(), time.monotonic()
        end = started + DEADLINE
        while time.monotonic() < end:
            runs = runs_for(branch, sha, earlier)
            require(runs or time.monotonic() < started + RUNS_APPEAR, "GitHub started no push run for the locked branch")
            action, item = next_action(runs, {r["id"]: jobs_for(r) for r in runs}, sha, wanted, served)
            if action == "done":
                break
            if action == "cancel":
                api(f"{ROOT}/actions/runs/{item['id']}/cancel", method="POST")
            elif action == "serve":
                served.add(item["id"])
                print(f"Serving {item['name']} ({item['html_url']})", flush=True)
                try:
                    vm, url = worker.work(item["id"], sha)
                    results.append(f"- {item['name']}: success, `{vm}`, {url}")
                except (RuntimeError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
                    results.append(f"- {item['name']}: {error}, {item['html_url']}")
                continue
            time.sleep(POLL)
        else:
            raise RuntimeError("macOS jobs did not finish within the deadline")
    except BaseException as error:
        results.append(f"- Prerušené: {str(error) or type(error).__name__}")
        raise
    finally:
        try:
            cleanup(branch, sha)
        finally:
            comment(number, f"macOS kontroly pre `{sha}`:\n" + "\n".join(results or ["- žiadny job"]), notify)
            print("\n".join(results))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("pr", type=int, help="PR number, or 0 with --nightly")
    p.add_argument("approved_sha")
    p.add_argument("--isir", action="store_true", help="Also serve the optional Native ISIR macOS job")
    p.add_argument("--fast", action="store_true",
                   help="Serve only runtime and tests (~20 min); package and RAM run in the nightly dev check")
    p.add_argument("--workflows-reviewed", action="store_true", help="The head changes CI definitions and you reviewed them")
    p.add_argument("--no-comment", action="store_true", help="Do not comment on the PR")
    p.add_argument("--nightly", action="store_true",
                   help="Full macOS check of a commit already on dev (PR number 0, branch ci/local-macos/pr-0/SHA)")
    p.add_argument("--cleanup", action="store_true", help="Only cancel runs, remove group entries and delete the branch")
    args = p.parse_args()
    require(len(args.approved_sha) == 40 and all(c in "0123456789abcdef" for c in args.approved_sha), "A full SHA is required")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    state = Path.home() / "Library/Caches/sk.lawoss.ci"
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (state / "worker.lock").open("a") as held:
        fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            if args.cleanup:
                cleanup(branch_for(args.pr, args.approved_sha), args.approved_sha)
            elif args.nightly:
                require(args.pr == worker.NIGHTLY and not args.fast, "--nightly takes PR number 0 and serves every lane")
                worker.check_on_dev(args.approved_sha)
                serve(worker.NIGHTLY, args.approved_sha, set(FULL_LANES) | ({"isir"} if args.isir else set()), False)
            else:
                require(args.pr != worker.NIGHTLY, "PR number 0 is reserved for --nightly")
                check_pr(args.pr, args.approved_sha, args.workflows_reviewed)
                lanes = set(FAST_LANES if args.fast else FULL_LANES) | ({"isir"} if args.isir else set())
                serve(args.pr, args.approved_sha, lanes, not args.no_comment)
        except RuntimeError as error:
            sys.exit(str(error))
