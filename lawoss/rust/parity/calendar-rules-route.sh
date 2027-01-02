#!/usr/bin/env bash
# WP 2.2/2.3: GET /workspace/:id/calendar/rules and GET /workspace/:id/calendar served natively by Rust from the real host state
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

def post(port, path, token, body):
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=json.dumps(body).encode(), method="POST",
                                     headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read())

def calendar_rows(home):
    """Items through Node's own API, then a deleted copy, a conflict and a damaged row in SQLite."""
    for ws in ("synthetic", "ws_ok", "ws_owned"):
        for title, start in (("Lhůta 😀", "2027-02-01"), ("Jednání", "2027-02-03T09:30:00+01:00")):
            post(NODE, f"/workspace/{ws}/calendar", "tok-e2e", {"title": title, "start": start, "kind": "deadline"})
    db = sqlite3.connect(home / "runtime.sqlite")
    rows = db.execute("SELECT id, data FROM calendar_items WHERE project_id = 'synthetic'").fetchall()
    item = json.loads(rows[0][1])
    gone = {**item, "id": "7d7a5f5e-1c2b-4a3d-8e9f-0a1b2c3d4e5f", "uid": "gone@test", "deletedAt": "2027-01-02T08:00:00.000Z"}
    db.execute("INSERT INTO calendar_items (id, project_id, uid, data) VALUES (?, 'synthetic', ?, ?)", (gone["id"], gone["uid"], json.dumps(gone)))
    db.execute("INSERT INTO calendar_conflicts (item_id, remote) VALUES (?, ?)", (rows[1][0], json.dumps({**json.loads(rows[1][1]), "title": "Remote"})))
    db.execute("INSERT INTO calendar_items (id, project_id, uid, data) VALUES ('bad', 'ws_owned', 'bad@test', '{')")
    # Recurring items for …/occurrences: a weekly series with an exception, a monthly one with an
    # EXDATE, and a YEARLY BYSETPOS rule Rust does not port (defers the whole project).
    series = [
        ("synthetic", "c0a80101-0000-4000-8000-000000000001", "weekly@test", "DTSTART;TZID=Europe/Prague:20270104T090000\r\nDTEND;TZID=Europe/Prague:20270104T100000\r\nRRULE:FREQ=WEEKLY;BYDAY=MO,TH;UNTIL=20270331T000000Z",
         "BEGIN:VEVENT\r\nUID:weekly@test\r\nRECURRENCE-ID;TZID=Europe/Prague:20270111T090000\r\nDTSTART;TZID=Europe/Prague:20270112T140000\r\nSUMMARY:Přesunuto\r\nEND:VEVENT\r\n"),
        ("ws_ok", "c0a80101-0000-4000-8000-000000000002", "monthly@test", "DTSTART;VALUE=DATE:20270131\r\nRRULE:FREQ=MONTHLY;BYMONTHDAY=-1\r\nEXDATE;VALUE=DATE:20270228", ""),
        ("ws_ok", "c0a80101-0000-4000-8000-000000000004", "zoned@test", "DTSTART;TZID=Custom:20270301T090000\r\nDTEND;TZID=Custom:20270301T100000",
         "BEGIN:VTIMEZONE\r\nTZID:Custom\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0100\r\nTZOFFSETTO:+0100\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n"),
        ("ws_member", "c0a80101-0000-4000-8000-000000000003", "setpos@test", "DTSTART:20270101T080000Z\r\nRRULE:FREQ=YEARLY;BYSETPOS=1;BYDAY=MO", ""),
    ]
    for ws, sid, uid, lines, extra in series:
        ical = f"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nBEGIN:VEVENT\r\nUID:{uid}\r\nSUMMARY:Série\r\n{lines}\r\nEND:VEVENT\r\n{extra}END:VCALENDAR\r\n"
        db.execute("INSERT INTO calendar_items (id, project_id, uid, data) VALUES (?, ?, ?, ?)",
                   (sid, ws, uid, json.dumps({**item, "id": sid, "uid": uid, "projectId": ws, "ical": ical, "title": "Série"})))
    db.commit(); db.close()

def get(port, path, token):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    try:
        response = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers=headers), timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return (response.status, response.read(), response.headers.get("x-lawoss-served-by"),
                (response.headers.get("content-type"), response.headers.get("cache-control")))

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
cases = native = exports = native_exports = 0
with servers(config_extra=setup) as (node, rust):
    NODE = node
    # The first Node calendar request opens project-sync-store and creates its tables.
    get(node, "/workspace/synthetic/calendar/rules", "tok-e2e")
    links(state["home"])
    calendar_rows(state["home"])
    # The first Node task read creates the task tables; then dated tasks for …/export and …/occurrences.
    get(node, "/workspace/ws_ok/calendar/occurrences?from=2027-01-01&to=2027-02-01", "tok-e2e")
    db = sqlite3.connect(state["home"] / "runtime.sqlite")
    for tid, title, status, due, desc, created in (("t-date", "Lhůta; k odvolání, 😀", "open", "2027-02-15", "Popis\nřádek", 3),
                                                  ("t-time", "Jednání", "done", "2027-03-01T09:30:00+01:00", "", 2),
                                                  ("t-gone", "Zrušeno", "cancelled", "2027-02-20", "", 1), ("t-none", "Bez data", "open", None, "", 0)):
        db.execute("INSERT INTO tasks (id, title, status, due_date, description, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
                   (tid, title, status, due, desc, created, 1798761600123 + created))
        db.execute("INSERT INTO task_projects (task_id, project_id) VALUES (?, 'ws_ok')", (tid,))
    db.commit(); db.close()
    for workspace in ids:
      for suffix in ("/rules", "", "?deleted=include", "?deleted=%69nclude", "?deleted=INCLUDE",
                     "/occurrences?from=2027-01-01&to=2027-04-01", "/occurrences?from=2027-02-01&to=2027-02-02",
                     "/occurrences?from=2026-12-01&to=2027-12-01", "/occurrences", "/occurrences?from=2027-02-30&to=2027-03-01",
                     "/occurrences?from=2027-03-01&to=2027-03-01", "/occurrences?from=2027-01-01&to=2028-01-03",
                     "/occurrences?from=2020-01-01&from=2027-01-01&to=2027-03-01", "/occurrences?from=2027-1-01&to=2027-03-01",
                     "/export", "/export?profile=native", "/export?profile=calendar&profile=native", "/export?profile=x"):
        for token in ("tok-e2e", "host-e2e", None, "wrong"):
            path = f"/workspace/{workspace}/calendar{suffix}"
            n, r = get(node, path, token), get(rust, path, token)
            if (n[0], n[1], n[3]) != (r[0], r[1], r[3]):
                raise SystemExit(f"DIFF {path} token={token}: node={n[0]} {n[1][:160]!r} rust={r[0]} {r[1][:160]!r} served-by={r[2]}")
            cases += 1
            native += r[2] == "rust"
            if suffix == "" and workspace == "synthetic" and token == "tok-e2e":
                shown = json.loads(r[1])
                assert len(shown["items"]) == 3 and len(shown["conflicts"]) == 1, shown
            if suffix == "?deleted=include" and workspace == "synthetic" and token == "tok-e2e":
                assert len(json.loads(r[1])["items"]) == 4
            if suffix.startswith("/occurrences?from=2027-01-01&to=2027-04-01") and workspace == "synthetic" and token == "tok-e2e":
                shown = json.loads(r[1])["occurrences"]
                assert r[2] == "rust" and sum(o["recurring"] for o in shown) > 10 and any(o["title"] == "Přesunuto" for o in shown), (r[2], shown[:3])
            if suffix == "/export?profile=native" and workspace == "ws_ok" and token == "tok-e2e":
                assert r[2] == "rust" and b"BEGIN:VTODO" in r[1] and b"DUE:" in r[1], (r[2], r[1][:400])
            if suffix == "/export" and workspace in ("synthetic", "ws_ok") and token == "tok-e2e":
                exports += 1
                assert r[0] == 200 and r[1].startswith(b"BEGIN:VCALENDAR\r\n"), r[:2]
                if workspace == "ws_ok":
                    assert r[2] == "rust" and b"TZID:Custom" in r[1], (r[2], r[1][:300])
                    assert b"UID:task-t-date@legalwork" in r[1] and b"UID:task-t-time@legalwork" in r[1] and b"t-gone" not in r[1], r[1][:400]
                native_exports += r[2] == "rust"
    # Other methods on natively served paths must still reach Node (axum answered 405 before
    # method_not_allowed_fallback): create through the front, read back from Node directly.
    before = len(json.loads(get(node, "/workspace/ws_ok/calendar", "tok-e2e")[1])["items"])
    created = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{rust}/workspace/ws_ok/calendar",
        data=json.dumps({"title": "Přes front", "start": "2027-03-10", "kind": "deadline"}).encode(), method="POST",
        headers={"Authorization": "Bearer tok-e2e", "Content-Type": "application/json"}), timeout=30)
    assert created.status == 200 and created.headers.get("x-lawoss-served-by") != "rust", (created.status, dict(created.headers))
    after = json.loads(get(node, "/workspace/ws_ok/calendar", "tok-e2e")[1])["items"]
    assert len(after) == before + 1 and any(i["title"] == "Přes front" for i in after), (before, len(after))
    for path in ("/workspace/ws_ok/calendar", "/workspace/ws_ok/calendar/occurrences", "/workspace/ws_ok/calendar/export"):
        preflight = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{rust}{path}", method="OPTIONS",
            headers={"Origin": "http://localhost", "Access-Control-Request-Method": "POST"}), timeout=20)
        assert preflight.status == 204, (path, preflight.status)
    print("calendar methods: POST through the front reached Node, OPTIONS preflight 204 on native paths")
print(f"calendar export: {exports} checked, {native_exports} served by Rust")
print(f"calendar routes: {cases} cases, 0 differences, {native} served by Rust")
if native < cases // 2:
    raise SystemExit("too few native answers: the registry snapshot or runtime.sqlite is not reached")
PY
