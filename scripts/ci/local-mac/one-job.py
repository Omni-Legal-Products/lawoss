#!/usr/bin/env python3
"""Run one approved GitHub Actions job in a disposable Apple Silicon guest."""
import argparse
import fcntl
import grp
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import sys
import time
import uuid
from urllib.parse import quote

ORG = "Omni-Legal-Products"
REPO = f"{ORG}/lawoss"
GROUP = "lawoss-macos-isolated"
BASE = "dev"
PACKAGING = ".github/workflows/ci-desktop-packaging.yml"
LANES = {"tests": ".github/workflows/ci-tests.yml", "runtime": PACKAGING, "package": PACKAGING,
         "ram": PACKAGING, "isir": PACKAGING}
PUSH_BRANCH = re.compile(r"ci/local-macos/pr-(0|[1-9][0-9]*)/([0-9a-f]{40})")
# Vetva pr-0 je nočný beh nad commitom, ktorý už je v dev (serve-pr.py --nightly, nightly.sh).
NIGHTLY = 0
PUSH_JOB_NAMES = {"tests": "legalwork-tests (macos-15)", "package": "Package and launch (macos-15)",
                  "runtime": "sandbox-runtime / runtime (macos-15, darwin, arm64, aarch64)",
                  "ram": "RAM budget 2 GB (macos-15)", "isir": "Native ISIR (macos-15, nepovinné)"}
# Operator-dispatched alpha from the reviewed dev tip (alpha-macos-aarch64.yml, input isolated_macos).
ALPHA = ".github/workflows/alpha-macos-aarch64.yml"
ALPHA_JOB_NAMES = {"alpha": "Build + Publish alpha (aarch64-apple-darwin)",
                   "alphaengine": "opencode-engine / build",
                   "alpharuntime": "sandbox-runtime / runtime (macos-15, darwin, arm64, aarch64)"}
# File that directly defines each alpha lane's job (the runner group decides on it).
ALPHA_DEFINITIONS = {"alpha": ALPHA, "alphaengine": ".github/workflows/ci-opencode-derivative.yml",
                     "alpharuntime": ".github/workflows/sandbox-runtime.yml"}
ALPHA_TIMEOUT = 4 * 3600
IMAGE = "ghcr.io/cirruslabs/macos-sequoia-base@sha256:8386ef670c04b38e57bd0e97fe2cde6bc0598e1bcfba0212ecba1814e659a6b1"
NET = Path("/Library/PrivilegedHelperTools/sk.lawoss.ci/softnet")
NET_HASH = "2ea5572268f814317bc3944d1352032f1f4dafe00bfe453eefc64e9dc32627a3"
TART = "/opt/homebrew/bin/tart"
TIMEOUT = 7200
WORKFLOWS = {
    "macos-local-probe.yml", "ci-tests.yml", "ci-desktop-packaging.yml", "sandbox-runtime.yml",
    "alpha-macos-aarch64.yml", "ci-opencode-derivative.yml",
}
BLOCK = "in 0.0.0.0/0,out @host,out @peers,out 100.64.0.0/10,out 169.254.0.0/16"
PREPARE = r"""
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
test "$(uname -m)" = arm64
test "$(sw_vers -productVersion | cut -d. -f1)" = 15
mounts=$(mount)
if grep -qi virtiofs <<< "$mounts"; then exit 1; fi
test ! -d "/Volumes/My Shared Files"
identities=$(security find-identity -v -p codesigning)
if grep -q 'Developer ID Application' <<< "$identities"; then exit 1; fi
iface=$(route -n get default | awk '/interface:/{print $2}')
service=$(networksetup -listnetworkserviceorder | awk -v d="$iface" '/^\([0-9]+\)/{sub(/^\([0-9]+\) /,"");s=$0} index($0,"Device: " d ")"){print s;exit}')
test -n "$service"
sudo -n networksetup -setdnsservers "$service" 1.1.1.1 8.8.8.8
gateway=$(route -n get default | awk '/gateway:/{print $2}')
if nc -G 2 -z "$gateway" "$1"; then echo 'Guest reached host canary' >&2; exit 1; fi
umask 077
mkdir "$HOME/lawoss-runner"
cd "$HOME/lawoss-runner"
# A fresh Swift SDK module cache exceeds the native dictation test's 30-second compile budget.
printf 'import AppKit\nimport ApplicationServices\n' | /usr/bin/swiftc - -o sdk-warmup
rm sdk-warmup
version=2.338.2
curl -fLsS --retry 3 --max-time 300 -o runner.tgz "https://github.com/actions/runner/releases/download/v$version/actions-runner-osx-arm64-$version.tar.gz"
echo '25a065af409ffa317ab4d5a3b614dd15fc9c40f2172bc1b35a1b1258e919a388  runner.tgz' | shasum -a 256 -c -
tar -xzf runner.tgz
rm runner.tgz
sw_vers
"""
START = r"""
set -euo pipefail
export PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin
umask 077
cd "$HOME/lawoss-runner"
unset SSH_AUTH_SOCK
export AGENT_TOOLSDIRECTORY="$HOME/lawoss-runner/tools"
mkdir -p "$AGENT_TOOLSDIRECTORY"
IFS= read -r config
test -n "$config"
exec ./run.sh --jitconfig "$config"
"""


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def api(path, payload=None, method=None):
    cmd = ["gh", "api", path]
    if method:
        cmd += ["-X", method]
    if payload is not None:
        cmd += ["--input", "-"]
    result = subprocess.run(cmd, input=json.dumps(payload) if payload is not None else None,
                            check=True, capture_output=True, text=True)
    return json.loads(result.stdout) if result.stdout.strip() else None


def check_locked_push(branch, sha):
    match = PUSH_BRANCH.fullmatch(branch)
    require(match and match[2] == sha, "Expected the dedicated branch for the reviewed SHA")
    root = f"repos/{REPO}"
    number = int(match[1])
    if number == NIGHTLY:
        check_on_dev(sha)
    else:
        pr = api(f"{root}/pulls/{number}")
        require(pr["number"] == number and pr["state"] == "open" and pr["base"]["ref"] == BASE
                and pr["base"]["repo"]["full_name"] == REPO and pr["head"]["repo"]["full_name"] == REPO
                and pr["head"]["sha"] == sha and pr["head"]["ref"] != branch,
                "Expected an open same-repository PR into dev with this exact head")
        require(api(f"{root}/compare/{BASE}...{sha}")["behind_by"] == 0,
                "PR branch does not contain the current base branch")
    protection = api(f"{root}/branches/{quote(branch, safe='')}/protection")
    require(all(protection.get(key, {}).get("enabled") is True for key in ("lock_branch", "enforce_admins"))
            and not any(protection.get(key, {}).get("enabled") for key in ("allow_force_pushes", "allow_deletions")),
            "The exact branch must be read-only for administrators too, without force pushes or deletion")
    # Read the ref after its protection, so a change made before locking cannot pass.
    ref = api(f"{root}/git/ref/heads/{branch}")
    require(ref["ref"] == f"refs/heads/{branch}" and ref["object"]["type"] == "commit" and ref["object"]["sha"] == sha,
            "Locked branch does not point at the reviewed commit")


def check_on_dev(sha):
    """Nočný beh smie obslúžiť len commit, ktorý už prešiel review a je v histórii dev."""
    require(api(f"repos/{REPO}/compare/{BASE}...{sha}").get("ahead_by") == 0,
            "The nightly check serves only a commit that is already on dev")


def check_dev_tip(sha):
    ref = api(f"repos/{REPO}/git/ref/heads/{BASE}")
    require(ref["object"]["type"] == "commit" and ref["object"]["sha"] == sha,
            "An isolated alpha builds only the reviewed current dev tip")


def admit(job, run, sha):
    require(job["status"] == "queued" and job["run_id"] == run["id"], "Job is not queued in this run")
    require(run["repository"]["full_name"] == REPO and run["head_repository"]["full_name"] == REPO,
            "Expected the LAWOSS repository at both ends")
    require(run["path"] in {f".github/workflows/{name}" for name in WORKFLOWS}, "Unexpected workflow")
    prefix = f"lawoss-{sha}-{run['id']}-{run['run_attempt']}-"
    labels = [x for x in job["labels"] if x.startswith(prefix)]
    require(len(labels) == 1 and re.fullmatch(r"[a-z][a-z0-9-]*", labels[0][len(prefix):]),
            "Job does not request this exact approved revision, run and attempt")
    lane = labels[0][len(prefix):]
    if lane == "probe":
        require(run["event"] == "workflow_dispatch", "Probe requires an operator dispatch")
    elif lane in ALPHA_JOB_NAMES:
        require(run["event"] == "workflow_dispatch" and run["path"] == ALPHA and run.get("head_branch") == BASE
                and run["head_sha"] == sha and job.get("name") == ALPHA_JOB_NAMES[lane] and job["labels"] == labels
                and job.get("run_attempt") == run["run_attempt"],
                "Unexpected alpha dispatch, job, labels, attempt or SHA")
        require(run["actor"]["id"] == api("user")["id"], "Only the operator who dispatched the alpha may serve its job")
        check_dev_tip(sha)
    else:
        # Workflows route macOS only from the push that creates the locked PR branch. A pull_request job
        # cannot reach this workflow-restricted group (its workflow ref is refs/pull/N/merge).
        require(run["event"] == "push", "Only the locked PR branch push or an operator probe is eligible")
        require(lane in LANES and run["path"] == LANES[lane] and job.get("name") == PUSH_JOB_NAMES[lane]
                and job["labels"] == labels and job.get("run_attempt") == run["run_attempt"] and run["head_sha"] == sha,
                "Unexpected push job, workflow, labels, attempt or SHA")
        require(run["actor"]["id"] == api("user")["id"], "Only the operator who created this branch may serve its job")
        check_locked_push(run.get("head_branch") or "", sha)
    return labels[0]


def group_for_job(run=None, sha=None, lane=None):
    group, = [g for g in api(f"orgs/{ORG}/actions/runner-groups")["runner_groups"] if g["name"] == GROUP]
    refs = group.get("selected_workflows") or []
    require(group["restricted_to_workflows"] and group["visibility"] == "selected" and refs,
            "Missing workflow or repository restrictions")
    alias = None
    if run and lane in ALPHA_JOB_NAMES:
        check_dev_tip(sha)
        require(f"{REPO}/{ALPHA_DEFINITIONS[lane]}@refs/heads/{BASE}" in refs,
                "Group does not allow the alpha job definition on dev")
    elif run and run["event"] == "push":
        branch = run["head_branch"]
        check_locked_push(branch, sha)
        alias = f"refs/heads/{branch}"
        defining_path = ".github/workflows/sandbox-runtime.yml" if lane == "runtime" else LANES[lane]
        require(f"{REPO}/{defining_path}@{alias}" in refs, "Group does not allow the job definition on the locked branch")
    for ref in refs:
        path, sep, version = ref.partition("@")
        allowed_alias = alias and version == alias and path in {
            f"{REPO}/.github/workflows/{name}.yml" for name in ("ci-tests", "ci-desktop-packaging", "sandbox-runtime")
        }
        require(sep and path in {f"{REPO}/.github/workflows/{f}" for f in WORKFLOWS}
                and (version == "refs/heads/dev" or re.fullmatch("[0-9a-f]{40}", version) or allowed_alias),
                "Runner group contains an unapproved workflow reference")
    base = f"orgs/{ORG}/actions/runner-groups/{group['id']}"
    repos = api(base + "/repositories")
    require(repos["total_count"] == 1 and repos["repositories"][0]["full_name"] == REPO,
            "Runner group must be exclusive to LAWOSS")
    return group["id"]


def guest(vm, *args, **kwargs):
    return subprocess.run([TART, "exec", vm, *args], check=True, **kwargs)


def work(job_id, sha):
    job_path = f"repos/{REPO}/actions/jobs/{job_id}"
    job = api(job_path)
    run = api(f"repos/{REPO}/actions/runs/{job['run_id']}")
    label = admit(job, run, sha)
    lane = label.rsplit("-", 1)[1]
    group_id = group_for_job(run, sha, lane)
    require(NET.is_file(), f"Missing root-owned Softnet at {NET}")
    st = NET.stat()
    require(st.st_uid == 0 and st.st_gid == grp.getgrnam("admin").gr_gid and st.st_mode & 0o7777 == 0o4750,
            "Unexpected Softnet owner or permissions")
    for parent in (NET.parent, NET.parent.parent):
        st = parent.stat()
        require(not parent.is_symlink() and st.st_uid == 0 and not (st.st_mode & 0o022),
                "Unsafe network helper directory")
    require(not NET.is_symlink() and hashlib.sha256(NET.read_bytes()).hexdigest() == NET_HASH, "Softnet digest mismatch")
    env = {**os.environ, "PATH": f"{NET.parent}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
           "TART_NO_AUTO_PRUNE": "1"}
    vm = f"lawoss-ci-{job_id}-{uuid.uuid4().hex[:8]}"
    process = runner = None
    cloned = False
    try:
        subprocess.run([TART, "clone", IMAGE, vm], env=env, check=True)
        cloned = True
        subprocess.run([TART, "set", vm, "--cpu", "6", "--memory", "12288", "--disk-size", "120"], check=True)
        process = subprocess.Popen([TART, "run", vm, "--no-graphics", "--no-audio", "--no-clipboard",
                                    "--net-softnet-block", BLOCK], env=env)
        end = time.monotonic() + 240
        while time.monotonic() < end and process.poll() is None:
            try:
                guest(vm, "/usr/bin/true", timeout=8, capture_output=True)
                break
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                time.sleep(2)
        else:
            raise RuntimeError("Isolated guest failed to boot")
        with socket.socket() as canary:
            canary.bind(("0.0.0.0", 0))
            canary.listen()
            guest(vm, "/bin/bash", "-c", PREPARE, "guest", str(canary.getsockname()[1]), timeout=450)
        run = api(f"repos/{REPO}/actions/runs/{job['run_id']}")
        require(admit(api(job_path), run, sha) == label, "Job changed during provisioning")
        require(group_for_job(run, sha, lane) == group_id, "Runner group changed during provisioning")
        jit = api(f"orgs/{ORG}/actions/runners/generate-jitconfig",
                  {"name": vm, "runner_group_id": group_id, "labels": [label], "work_folder": "_work"})
        runner = jit["runner"]["id"]
        print(f"Starting isolated runner {vm} for {job['html_url']}", flush=True)
        # The host GitHub credential never enters the guest. Only the one-job configuration crosses stdin.
        subprocess.run([TART, "exec", "-i", vm, "/bin/bash", "-c", START],
                       input=jit.pop("encoded_jit_config") + "\n", text=True, check=True,
                       timeout=ALPHA_TIMEOUT if lane in ALPHA_JOB_NAMES else TIMEOUT)
        # Runner exit can precede publication of its final GitHub job receipt.
        end = time.monotonic() + 60
        result = api(job_path)
        while result["status"] != "completed" and time.monotonic() < end:
            time.sleep(3)
            result = api(job_path)
        require(result["runner_id"] == runner and result["conclusion"] == "success",
                f"Check job outcome on GitHub: {result['html_url']}")
        return vm, result["html_url"]
    finally:
        try:
            if cloned:
                if process is not None and process.poll() is None:
                    subprocess.run([TART, "stop", vm], timeout=90, check=True)
                    process.wait(timeout=30)
                subprocess.run([TART, "delete", vm], check=True)
        finally:
            if runner:
                # DELETE is idempotent here only for a verified 404 from the individual runner endpoint.
                result = subprocess.run(["gh", "api", "-X", "DELETE", f"orgs/{ORG}/actions/runners/{runner}"],
                                        capture_output=True, text=True)
                require(result.returncode == 0 or "(HTTP 404)" in result.stderr, "Check runner cleanup on GitHub")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--check-branch", action="store_true", help="Only verify the PR and locked branch before group approval")
    p.add_argument("job_or_branch", help="Queued GitHub job ID, or the branch name with --check-branch")
    p.add_argument("approved_sha")
    args = p.parse_args()
    require(re.fullmatch("[0-9a-f]{40}", args.approved_sha), "A full SHA is required")
    if args.check_branch:
        check_locked_push(args.job_or_branch, args.approved_sha)
        print(f"Verified refs/heads/{args.job_or_branch} at {args.approved_sha}")
        sys.exit(0)
    require(re.fullmatch("[1-9][0-9]*", args.job_or_branch), "A job ID is required")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    state = Path.home() / "Library/Caches/sk.lawoss.ci"
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (state / "worker.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            work(int(args.job_or_branch), args.approved_sha)
        except RuntimeError as error:
            sys.exit(str(error))
