#!/usr/bin/env bash
# Exercise the Electron pipe contract, live Bun server, forwarded GETs, SSE and shutdown on EOF.
# Needs pnpm install and pnpm engine:prepare on a fresh checkout.
set -euo pipefail
cd "$(dirname "$0")"
python3 -B - <<'PY'
import json
import urllib.error
import urllib.request
from front_fixture import ROOT, servers

inv = json.loads((ROOT / "docs/rust/inventory.json").read_text(encoding="utf-8"))
paths = sorted({r.split(" ", 1)[1] for f in inv["files"] for r in f["routes"]
                if r.startswith("GET /") and ":" not in r and "${" not in r and "(local)" not in r and "events" not in r})
if not {"/health", "/workspaces"}.issubset(paths):
    raise RuntimeError("The route inventory is incomplete")


def request(port, path):
    return urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"Authorization": "Bearer tok-e2e"})


def get(port, path):
    try:
        response = urllib.request.urlopen(request(port, path), timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return response.status, response.read(), response.headers.get("x-lawoss-served-by")


def norm(body):
    try:
        value = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return body
    if isinstance(value, dict):
        value.pop("uptimeMs", None)
    return json.dumps(value, sort_keys=True)


with servers() as (node, front):
    diffs = []
    for path in paths:
        direct, forwarded = get(node, path), get(front, path)
        if direct[0] != forwarded[0] or norm(direct[1]) != norm(forwarded[1]) or forwarded[2] != "node":
            diffs.append((path, direct[0], forwarded[0], forwarded[2]))
    print(f"GET routes compared: {len(paths)}, different: {len(diffs)}")
    if diffs:
        raise RuntimeError(f"GET parity failed: {diffs[:20]}")
    status, _, served_by = get(front, "/lawoss/rust/whoami")
    if status != 200 or served_by != "rust":
        raise RuntimeError("Desktop authentication was not served by Rust")
    with urllib.request.urlopen(request(front, "/sync/events"), timeout=5) as events:
        if events.headers.get("x-lawoss-served-by") != "node":
            raise RuntimeError("SSE bypassed the front")
        for _ in range(10):
            line = events.readline(8192)
            if line.startswith(b"data:") and json.loads(line[5:]).get("resync") is True:
                print("SSE through the front: OK")
                break
        else:
            raise RuntimeError("Missing SSE resync")
PY
