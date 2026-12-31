#!/usr/bin/env bash
# WP 2.2/2.3: GET /workspace/:id/calendar/rules served natively by Rust from the real host state
# (workspace registry snapshot + runtime.sqlite project_links), identical to Node.
set -euo pipefail
export LAWOSS_PARITY_START_TIMEOUT=${LAWOSS_PARITY_START_TIMEOUT:-240}
cd "$(dirname "$0")"
python3 -B - <<'PY'
import json, sqlite3, urllib.error, urllib.request
from front_fixture import servers

state = {}
def setup(home, config):
    (home / "outside").mkdir()
    for name in ("owned", "member", "member-off", "broken", "ok"):
        (home / "ws" / name).mkdir(parents=True)
    extra = [{"id": f"ws_{n}", "path": str(home / "ws" / n)} for n in ("owned", "member", "member-off", "broken", "ok", "gone")]
    extra.append({"id": "ws_outside", "path": str(home / "outside")})
    config["workspaces"] += [{**w, "appFiles": "outside", "appFilesStorageKey": w["id"]} for w in extra]
    config["authorizedRoots"] = [str(home / "workspace"), str(home / "ws")]
    state["home"] = home
    return config

def get(port, path, token):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    try:
        response = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers=headers), timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return response.status, response.read(), response.headers.get("x-lawoss-served-by"), response.headers.get("content-type")

def links(home):
    db = sqlite3.connect(home / ".config/legalwork/runtime.sqlite" if not (home / "runtime.sqlite").exists() else home / "runtime.sqlite")
    scope = lambda **kw: json.dumps({"access": "org", "memberIds": [], "scope": {"documents": True, "notes": True, "tasks": True, "recordings": True, "metadata": True, **kw}})
    rows = [("ws_owned", "p1", "owner", scope(calendar=False)), ("ws_member", "p2", "member", scope()),
            ("ws_member-off", "p3", "member", scope(calendar=False)), ("ws_broken", "p4", "member", "{")]
    for ws, project, role, settings in rows:
        db.execute("INSERT INTO project_links (workspace_id, project_id, org_id, origin, role, settings_json, created_at, updated_at) VALUES (?,?,?,?,?,?,0,0)",
                   (ws, project, "org1", "remote", role, settings))
    db.commit(); db.close()

ids = ["synthetic", "rem_synthetic", "ws_owned", "ws_member", "ws_member-off", "ws_broken", "ws_ok", "ws_gone", "ws_outside", "unknown", "rem_unknown"]
cases = native = 0
with servers(config_extra=setup) as (node, rust):
    # The first Node calendar request opens project-sync-store and creates its tables.
    get(node, "/workspace/synthetic/calendar/rules", "tok-e2e")
    links(state["home"])
    for workspace in ids:
        for token in ("tok-e2e", "host-e2e", None, "wrong"):
            path = f"/workspace/{workspace}/calendar/rules"
            n, r = get(node, path, token), get(rust, path, token)
            if (n[0], n[1], n[3]) != (r[0], r[1], r[3]):
                raise SystemExit(f"DIFF {path} token={token}: node={n[0]} {n[1][:160]!r} rust={r[0]} {r[1][:160]!r} served-by={r[2]}")
            cases += 1
            native += r[2] == "rust"
print(f"calendar/rules route: {cases} cases, 0 differences, {native} served by Rust")
if native < cases // 2:
    raise SystemExit("too few native answers: the registry snapshot or runtime.sqlite is not reached")
PY
