#!/usr/bin/env bash
# WP 2.3: GET /workspace/:id/lawoss/deadlines/availability served natively by Rust, identical to Node.
# Needs pnpm install and pnpm engine:prepare on a fresh checkout.
set -euo pipefail
cd "$(dirname "$0")"
python3 -B - <<'PY'
import json, urllib.error, urllib.request
from front_fixture import servers

def get(port, path, token):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    try:
        response = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers=headers), timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        return response.status, json.loads(response.read() or b"null"), response.headers.get("x-lawoss-served-by")

cases = 0
for env in ({}, {"LAWOSS_DEADLINE_WORKFLOW": "1"}, {"LAWOSS_DEADLINE_WORKFLOW": "true"}):
    with servers(extra_env=env) as (node, rust):
        for workspace in ("synthetic", "unknown-id"):
            for token in ("tok-e2e", "host-e2e", None, "wrong"):
                path = f"/workspace/{workspace}/lawoss/deadlines/availability"
                n, r = get(node, path, token), get(rust, path, token)
                if (n[0], n[1]) != (r[0], r[1]):
                    raise SystemExit(f"DIFF env={env} {path} token={token}: node={n[:2]} rust={r[:2]}")
                if r[2] != "rust":
                    raise SystemExit(f"not native: env={env} {path} token={token} served-by={r[2]}")
                cases += 1
                if token == "tok-e2e" and workspace == "synthetic":
                    ok = n
        print(f"env={env or 'unset'}: status={ok[0]} enabled={ok[1]['enabled']} profiles={len(ok[1]['proposedProfiles'])} legalReviewRequired={ok[1]['legalReviewRequired']}")
print(f"PARITY OK: {cases} availability requests identical to Node and served natively by Rust.")
PY
