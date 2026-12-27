#!/usr/bin/env bash
# WP 2.1 parity: Rust auth decisions (lawoss-auth) vs. the real Node server, plus native OPTIONS/CORS.
# Header matrix × {none, client, host, host-token} routes; restricted CORS origin list.
set -euo pipefail
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
here="$(cd "$(dirname "$0")/.." && pwd)"; repo="$(cd "$here/../.." && pwd)"
tmp="$(mktemp -d)"; mkdir -p "$tmp/ws" "$tmp/home"
node_port=18788; front_port=18798; cors="app://lawoss,https://allowed.example"
cleanup() { kill "${node_pid:-}" "${front_pid:-}" 2>/dev/null || true; rm -rf "$tmp"; }
trap cleanup EXIT
(cd "$repo/apps/server" && HOME="$tmp/home" XDG_CONFIG_HOME="$tmp/home/.config" XDG_DATA_HOME="$tmp/home/.local/share" \
  bun src/cli.ts --port $node_port --token tok-e2e --host-token host-e2e --cors "$cors" --workspace "$tmp/ws" --approval auto --no-log-requests >"$tmp/node.log" 2>&1) & node_pid=$!
(cd "$here" && cargo build -q -p lawoss-server)
LAWOSS_RUST_AUTH_PROBE=1 "$here/target/debug/lawoss-server" --listen 127.0.0.1:$front_port --upstream http://127.0.0.1:$node_port \
  --token tok-e2e --host-token host-e2e --cors "$cors" >"$tmp/rust.log" 2>&1 & front_pid=$!
for _ in $(seq 60); do curl -sf http://127.0.0.1:$node_port/health >/dev/null && break; sleep 1; done
python3 - $node_port $front_port <<'PY'
import json, sys, urllib.request, urllib.error
node, front = sys.argv[1], sys.argv[2]
ROUTES = {"none": "/health", "client": "/lawoss/ai-governance", "host": "/approvals", "host-token": "/env/keys"}
HEADERS = [
  {}, {"Authorization": "Bearer tok-e2e"}, {"Authorization": "Bearer wrong"}, {"Authorization": "bearer   tok-e2e"},
  {"Authorization": "BEARER\ttok-e2e"}, {"Authorization": "Bearer tok-e2e "}, {"Authorization": "Bearer "}, {"Authorization": "Bearer  "},
  {"Authorization": "Basic tok-e2e"}, {"Authorization": "Bearertok-e2e"}, {"X-LegalWork-Host-Token": "host-e2e"},
  {"X-LegalWork-Host-Token": "nope", "Authorization": "Bearer tok-e2e", "X-LegalWork-Client-Id": "c1"},
  {"X-LegalWork-Host-Token": "host-e2e", "Authorization": "Bearer office_abc"}, {"Authorization": "Bearer office_abc"},
  {"X-LegalWork-Wiki-Agent-Token": "x"},
]
AUTH_CODES = {"unauthorized", "forbidden", "office_connection_invalid", "office_scope_forbidden", "wiki_agent_unauthorized", "wiki_agent_endpoint_denied"}
def call(port, path, headers, method="GET"):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, dict(r.headers), r.read()
    except urllib.error.HTTPError as e: return e.code, dict(e.headers), e.read()
checked = deferred = 0; diffs = []
for mode, path in ROUTES.items():
    for h in HEADERS:
        status, _, body = call(node, path, h)
        try: nb = json.loads(body)
        except Exception: nb = {}
        node_auth_error = status in (401, 403) and isinstance(nb, dict) and nb.get("code") in AUTH_CODES
        _, _, pb = call(front, f"/lawoss/rust/auth-probe?mode={mode}", h); probe = json.loads(pb)
        if "defer" in probe: deferred += 1; continue
        checked += 1
        if "error" in probe:
            if not (node_auth_error and status == probe["status"] and nb == probe["error"]): diffs.append((mode, h, status, nb, probe))
        elif node_auth_error: diffs.append((mode, h, status, nb, probe))
print(f"auth decisions compared: {checked}, deferred to Node by design: {deferred}, different: {len(diffs)}")
for d in diffs[:10]: print("  DIFF", d)
cors_keys = lambda hd: {k.lower(): v for k, v in hd.items() if k.lower().startswith("access-control-") or k.lower() == "vary"}
cdiffs = []
for origin in [None, "app://lawoss", "https://allowed.example", "https://evil.example"]:
    for method in ["OPTIONS", "GET"]:
        h = {"Origin": origin} if origin else {}
        a = call(node, "/workspaces", h, method); b = call(front, "/workspaces", h, method)
        if a[0] != b[0] or cors_keys(a[1]) != cors_keys(b[1]): cdiffs.append((origin, method, a[0], b[0], cors_keys(a[1]), cors_keys(b[1])))
_, ph, _ = call(front, "/workspaces", {"Origin": "app://lawoss"}, "OPTIONS")
served = {k.lower(): v for k, v in ph.items()}.get("x-lawoss-served-by")
print(f"CORS/OPTIONS cases compared: 8, different: {len(cdiffs)}; OPTIONS served by: {served}")
for d in cdiffs: print("  DIFF", d)
sys.exit(1 if diffs or cdiffs or served != "rust" else 0)
PY
