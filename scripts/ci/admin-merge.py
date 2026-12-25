"""Admin merge jedného PR do dev z cloudového vlákna, v ktorom MČ potvrdil kartu s číslom PR a SHA.

Použitie: python3 -I scripts/ci/admin-merge.py [--dry-run] <PR> <celá SHA hlavy>

Spúšťaj len zo skontrolovanej kópie dev, nikdy z vetvy, ktorú zlučuješ. Skript nevie overiť, že MČ kartu
naozaj potvrdil: to vidí len vlákno, v ktorom ju potvrdil, preto ho nespúšťa nikto iný. Skript overí zvyšok
(ADR 0027, bod 4): otvorený PR z repozitára LAWOSS do dev, presnú hlavu, zelené povinné kontroly, žiadnu
inú zlyhanú kontrolu a voľný izolovaný Mac. Koniec 0 = zlúčené (alebo prešla skúška), 2 = odmietnuté.
"""
import argparse
import json
import re
import subprocess
import sys

REPO = "Omni-Legal-Products/lawoss"
ROOT = f"repos/{REPO}"

OK = {"success", "skipped", "neutral"}
PACKAGING = ".github/workflows/ci-desktop-packaging.yml"
# macOS joby, ktoré `serve-pr.py --fast` nikdy nepridelí Macu a na konci zruší; overí ich nočný beh nad dev.
# Nerozvinutý názov vznikne, keď sa beh zruší skôr, než GitHub rozvinie maticu.
FAST_OMITTED = {
    "Package and launch (macos-15)",
    "Package and launch (${{ matrix.os }})",
    "RAM budget 2 GB (macos-15)",
}


def intentionally_omitted(check, run, job, branch):
    """Job rýchleho behu, ktorý sa nikdy nespustil. Zrušenie rozbehnutého jobu sem nepatrí."""
    return (check["conclusion"] == "cancelled" and check["name"] in FAST_OMITTED
            and run["path"] == PACKAGING and run["event"] == "push" and run["head_branch"] == branch
            and not job["runner_name"] and job["steps"] == [])


def superseded(check, run, job, runs):
    """Job zrušeného behu, ktorý sa nikdy nespustil, keď novší beh toho istého workflow celý prešiel.

    Pri zrušení pred rozvinutím matice má skrátený názov, preto sa s novším pokusom nespáruje podľa názvu.
    """
    return (check["conclusion"] == "cancelled" and run["conclusion"] == "cancelled"
            and not job["runner_name"] and job["steps"] == []
            and any(r["id"] > run["id"] and r["conclusion"] == "success"
                    and all(r[k] == run[k] for k in ("path", "event", "head_branch")) for r in runs.values()))


def evaluate(checks, statuses, runs, job_of, branch):
    """Vráti (blokujúce, zámerne vynechané, nahradené novším úspechom)."""
    blocking, omitted, replaced, groups = [], [], [], {}
    for check in checks:
        if "nepovinné" in check["name"]:
            continue
        match = re.search(r"/actions/runs/(\d+)", check.get("details_url") or "")
        run = runs.get(int(match[1])) if match else None
        if check["app"]["slug"] == "github-actions" and run is None:
            blocking.append((check, "neznámy beh"))
            continue
        if check["status"] != "completed":
            blocking.append((check, check["status"]))
            continue
        # Nespustený job sa vyradí skôr, než sa hľadá posledný pokus, aby nezakryl staršie skutočné zlyhanie.
        if run and check["conclusion"] == "cancelled":
            job = job_of(check["id"])
            if intentionally_omitted(check, run, job, branch):
                omitted.append(check)
                continue
            if superseded(check, run, job, runs):
                replaced.append(check)
                continue
        # Beh PR a beh zamknutej vetvy majú rovnaké názvy kontrol, preto sa posudzujú zvlášť.
        key = (run["path"], run["event"], run["head_branch"]) if run else (check["app"]["slug"],)
        groups.setdefault((key, check["name"]), []).append(check)
    for group in groups.values():
        # Preskočený novší pokus nič nedokazuje, staršie zlyhanie nahradí len úspech.
        ran = [c for c in group if c["conclusion"] not in {"skipped", "neutral"}]
        if not ran:
            continue
        ran.sort(key=lambda c: (c["started_at"] or "", c["id"]))
        if ran[-1]["conclusion"] != "success":
            blocking.append((ran[-1], ran[-1]["conclusion"]))
        else:
            replaced += [c for c in ran if c["conclusion"] not in OK]
    for status in statuses:
        if status["state"] != "success" and "nepovinné" not in status["context"]:
            blocking.append(({"name": status["context"]}, status["state"]))
    return blocking, omitted, replaced


def missing_required(required, checks):
    """Povinné kontroly, ktorých posledný výsledok na hlave nie je zelený."""
    bad = []
    for rule in required:
        found = [c for c in checks if c["name"] == rule["context"]
                 and rule.get("integration_id") in (None, c["app"]["id"])]
        found.sort(key=lambda c: (c["started_at"] or "", c["id"]))
        if not found or found[-1]["conclusion"] not in OK:
            bad.append(rule["context"])
    return bad


def pr_problem(pr, sha):
    if pr["state"] != "open" or pr["draft"] or pr["base"]["ref"] != "dev":
        return "PR nie je otvorený PR do dev"
    if (pr["head"]["repo"] or {}).get("full_name") != pr["base"]["repo"]["full_name"]:
        return "PR je z forku"
    if pr["head"]["sha"] != sha:
        return f"hlava PR je {pr['head']['sha']}, nie {sha}"
    return None


def api(path, payload=None, method="GET"):
    command = ["gh", "api", "-X", method, path] + (["--input", "-"] if payload else [])
    done = subprocess.run(command, input=json.dumps(payload) if payload else None, capture_output=True, text=True)
    if done.returncode:
        raise RuntimeError(f"GitHub odmietol {method} {path}: {done.stderr.strip()} {done.stdout.strip()}")
    return json.loads(done.stdout)


def every(path, key):
    items, page = [], 1
    while True:
        data = api(f"{path}{'&' if '?' in path else '?'}per_page=100&page={page}")
        items += data[key]
        if len(items) >= data["total_count"]:
            return items
        if not data[key]:
            raise RuntimeError(f"Neúplný zoznam: {path}")
        page += 1


def mac_busy():
    """Obsluha Macu drží zamknutú vetvu (serve-pr, nočný beh) alebo má rozbehnutý job (alfa)."""
    branches = api(f"{ROOT}/git/matching-refs/heads/ci/local-macos")
    if branches:
        return ", ".join(b["ref"].removeprefix("refs/heads/") for b in branches)
    for run in every(f"{ROOT}/actions/workflows/alpha-macos-aarch64.yml/runs?status=in_progress", "workflow_runs"):
        for job in every(f"{ROOT}/actions/runs/{run['id']}/jobs", "jobs"):
            if job["status"] == "in_progress" and (job["runner_name"] or "").startswith("lawoss-ci-"):
                return job["html_url"]
    return None


def refusal(number, sha):
    if problem := pr_problem(api(f"{ROOT}/pulls/{number}"), sha):
        return problem
    if busy := mac_busy():
        return f"na Macu beží obsluha alebo po nej ostala vetva: {busy}"
    required = [check for rule in api(f"{ROOT}/rules/branches/dev") if rule["type"] == "required_status_checks"
                for check in rule["parameters"]["required_status_checks"]]
    if not required:
        return "dev nemá povinné kontroly"
    checks = every(f"{ROOT}/commits/{sha}/check-runs?filter=all", "check_runs")
    if bad := missing_required(required, checks):
        return "povinné kontroly nie sú zelené: " + ", ".join(bad)
    runs = {r["id"]: r for r in every(f"{ROOT}/actions/runs?head_sha={sha}", "workflow_runs")}
    statuses = every(f"{ROOT}/commits/{sha}/status", "statuses")
    blocking, omitted, replaced = evaluate(checks, statuses, runs, lambda i: api(f"{ROOT}/actions/jobs/{i}"),
                                           f"ci/local-macos/pr-{number}/{sha}")
    for title, rows in (("Zámerne vynechané v rýchlom behu", omitted), ("Nahradené novším úspechom", replaced)):
        if rows:
            print(f"{title}: " + ", ".join(sorted({c["name"] for c in rows})))
    if blocking:
        return "kontroly bežia alebo zlyhali:\n" + "\n".join(
            f"  {why} {check['name']} {check.get('html_url', '')}" for check, why in blocking)
    return None


def main():
    p = argparse.ArgumentParser(description="Admin merge PR do dev po karte MČ (ADR 0027)")
    p.add_argument("--dry-run", action="store_true", help="Urobí všetky kontroly a nič nezlúči")
    p.add_argument("pr", type=int)
    p.add_argument("sha")
    args = p.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.sha):
        raise RuntimeError("Treba celú 40-znakovú SHA")
    if why := refusal(args.pr, args.sha):
        raise RuntimeError(f"PR {args.pr} sa nezlučuje: {why}")
    if args.dry_run:
        print(f"PR {args.pr} {args.sha}: všetky poistky prešli, nič sa nezlúčilo (--dry-run).")
        return
    # GitHub zlúčenie odmietne, ak sa hlava medzitým pohla.
    done = api(f"{ROOT}/pulls/{args.pr}/merge", {"sha": args.sha, "merge_method": "merge"}, "PUT")
    print(f"PR {args.pr} je zlúčený do dev: {done['sha']}")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, ValueError, KeyError, TypeError, OSError) as error:
        print(error if isinstance(error, RuntimeError) else f"Stav sa nedá vyhodnotiť: {error!r}", file=sys.stderr)
        sys.exit(2)
