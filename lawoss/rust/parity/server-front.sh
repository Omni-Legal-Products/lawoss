#!/usr/bin/env bash
# End-to-end check of the Rust front (lawoss-server) in front of the real Node server.
# Starts both on loopback with a disposable HOME and workspace, compares every parameterless GET
# route (from docs/rust/inventory.json) direct vs. through the front, and checks live SSE streaming.
# Needs: pnpm install, and `node packages/opencode-release/prepare.mjs --mode development --run true` once.
set -euo pipefail
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
here="$(cd "$(dirname "$0")/.." && pwd)"; repo="$(cd "$here/../.." && pwd)"
tmp="$(mktemp -d)"; mkdir -p "$tmp/ws" "$tmp/home"
node_port=18787; front_port=18797
cleanup() { kill "${node_pid:-}" "${front_pid:-}" 2>/dev/null || true; rm -rf "$tmp"; }
trap cleanup EXIT
(cd "$repo/apps/server" && HOME="$tmp/home" XDG_CONFIG_HOME="$tmp/home/.config" XDG_DATA_HOME="$tmp/home/.local/share" \
  bun src/cli.ts --port $node_port --token e2e-token --host-token e2e-host --workspace "$tmp/ws" --approval auto --no-log-requests >"$tmp/node.log" 2>&1) & node_pid=$!
(cd "$here" && cargo build -q -p lawoss-server)
"$here/target/debug/lawoss-server" --listen 127.0.0.1:$front_port --upstream http://127.0.0.1:$node_port >"$tmp/rust.log" 2>&1 & front_pid=$!
for _ in $(seq 60); do curl -sf http://127.0.0.1:$node_port/health >/dev/null && break; sleep 1; done
python3 - "$repo" $node_port $front_port <<'PY'
import hashlib, json, sys, urllib.request, urllib.error
repo, a_port, b_port = sys.argv[1], sys.argv[2], sys.argv[3]
inv = json.load(open(f"{repo}/docs/rust/inventory.json"))
paths = sorted({r.split(" ", 1)[1] for f in inv["files"] for r in f["routes"]
                if r.startswith("GET /") and ":" not in r and "${" not in r and "(local)" not in r and "events" not in r})
VOLATILE = {"uptimeMs"}
def get(port, p):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{p}", headers={"Authorization": "Bearer e2e-token"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r: return r.status, r.read()
    except urllib.error.HTTPError as e: return e.code, e.read()
def norm(body):
    try:
        v = json.loads(body)
        if isinstance(v, dict): v = {k: x for k, x in v.items() if k not in VOLATILE}
        return json.dumps(v, sort_keys=True)
    except Exception: return hashlib.sha1(body).hexdigest()
diffs = [(p, a[0], b[0]) for p in paths for a, b in [(get(a_port, p), get(b_port, p))] if a[0] != b[0] or norm(a[1]) != norm(b[1])]
print(f"GET routes compared: {len(paths)}, different: {len(diffs)}")
for d in diffs[:20]: print("  DIFF", d)
sys.exit(1 if diffs else 0)
PY
sse="$(curl -sN -m 3 -H 'Authorization: Bearer e2e-token' http://127.0.0.1:$front_port/sync/events || true)"
grep -q '"resync":true' <<<"$sse" && echo "SSE through the front: OK" || { echo "SSE through the front: FAILED"; exit 1; }
curl -s http://127.0.0.1:$front_port/lawoss/rust/health; echo
