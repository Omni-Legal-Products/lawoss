#!/usr/bin/env python3
"""Inventory of the TypeScript code base for the Rust port (docs/rust/PORTING.md).

Re-run after upstream syncs. Without arguments, write docs/rust/inventory.json and print the
summary used in PORTING.md. --check rejects unmapped files and a stale inventory without writing.
"""
import argparse
import json
import re
import subprocess
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
INVENTORY = ROOT / "docs/rust/inventory.json"
# (glob-ish regex on repo-relative path, domain, crate, phase, strategy). First match wins.
RULES = [
    (r"^apps/app/", "UI (React, Word task pane)", "— (stays TypeScript)", "—", "keep; served by Tauri webview"),
    (r"^apps/server/src/opencode-plugins/", "Engine plugins (run inside opencode)", "— (stays TypeScript)", "—", "keep; opencode plugin API is JS"),
    (r"^apps/server/src/(calendar|calculations|calendar-event-drafts)/|^apps/server/src/lawoss/deadlines", "Calendar, deadlines, calculations", "lawoss-deadlines, lawoss-calendar", "1", "pure logic first, store in phase 2"),
    (r"^apps/server/src/lawoss/datove-schranky|^packages/isds/", "Datové schránky (ISDS)", "lawoss-isds", "1", "SOAP client, parity on recorded fixtures"),
    (r"^apps/server/src/(audit|approvals|remembered-approvals|chat-approval|ai-governance|org-policy)|^apps/server/src/lawoss/(ai-|protected|safe|yolo|declined|conditional)", "Approvals, audit, AI governance", "lawoss-governance", "1", "hash-chained ledger; human gate"),
    (r"^apps/server/src/(wiki|text-merge|jsonc|frontmatter|validators|content-digest|file-hash|canonical-path|paths|workspace-path|utils|errors|types|retry-after|tokens|env-file)", "Core utilities, wiki text", "lawoss-core", "1", "pure, property-tested"),
    (r"^apps/server/src/(ocr|pdf-|document-preparation|office-|word-addin|inapp-document|corpus|content-search|search-schema)|^apps/server/src/lawoss/(ocr|docx|document|office|editor)", "Documents, OCR, PDF, Office", "lawoss-documents", "2", "pdf/ocr via native libs; napi-rs if needed"),
    (r"^apps/server/src/(file-storage|project-|workspace-|workspaces|file-|portable-files|cloud-folder|folder-change|reload-|connected-project|personalization|history-|current-history|migration-progress|embedded|index)|^apps/server/src/lawoss/(workspace|file|folder|filesystem|canonical|path|moved|outside|unreadable|hidden|nested|linked|foreign|own|unadopted|layout|matter|client|project|intake|input|register|advance|memory|triage|slovensko)", "Projects, files, storage, OKF", "lawoss-store", "2", "same on-disk layout; atomic writes; notify"),
    (r"^apps/server/src/(session-|assistant-|main-assistant|blueprint|meeting-notes|recording-|events|engine-events|live-subscriptions|sync-events|app-sync|signout-sync|task-|tasks-api|commands)", "Sessions, assistant, events", "lawoss-sessions", "2", "SSE relay; queue semantics tested e2e"),
    (r"^apps/server/src/(engine-|managed-|native-engine|opencode-|runtime-|server-opencode|shared-engine|portable-opencode|host-|loopback|legalwork-runtime|legalwork-workspace|generated-config|config|request-resource|pending-retry|platform-answer)|^apps/server/src/lawoss/(engine|runtime|process|host|server|concurrency|sandbox|bundled)", "Engine supervisor (opencode)", "lawoss-engine", "2", "spawn/health/restart; config generation"),
    (r"^apps/server/src/(mcp|connector|legacy-mcp|github-mcp|workspace-mcp|connectors/)|^packages/(actaport-mcp|legalwork-ui-mcp)/", "MCP and connectors", "lawoss-connectors", "2", "rmcp crate; OAuth"),
    (r"^apps/server/src/(skill|plugin|core-skills|claude-plugin|cloud-plugins|capability-library|bundled-workflows|combined-plugin|extensions/|legalwork-extensions|github-skills|hub-sanitize)|^apps/server/src/lawoss/(marketplace|plugin|skill|tool)", "Skills, plugins, marketplace", "lawoss-skills", "2", "package format unchanged"),
    (r"^apps/server/src/(back-office|time-capture|task-store|task-sync|task-notifications|firm-|systemone)", "Back office, time capture, firm data", "lawoss-backoffice", "2", "schemas from zod JSON Schema"),
    (r"^apps/server/src/(eigenwelt-|support-|launch-analytics|desktop-release|gateway-cost|provider-|model-|azure-|custom-provider|legacy-provider|native-provider|runtime-provider|session-provider|research-experience|legal-research|ris/)|^apps/server/src/lawoss/(chatgpt|ollama|provider|commercial|open)", "Providers, models, platform, research", "lawoss-platform", "2", "HTTP clients (reqwest+rustls)"),
    (r"^apps/server/src/(views|reviews|benchmarks|scheduled-tasks|background-work|push|email-drafts|toy-ui|benchmark)|^apps/server/src/lawoss/(benchmark|onboarding|search|app|windows)", "Views, reviews, scheduling, misc services", "lawoss-services", "2", "port per route group"),
    (r"^apps/server/src/(agent-sandbox|browser|assistant-browser)", "Agent sandbox, browser automation", "lawoss-sandbox", "4", "capability sandbox; separate ADR"),
    (r"^apps/server/src/(routes/|server|cli|serve-node|native-|legacy-core|legalmemory|loopback|windows-native|test-support)", "HTTP server, routing, native API", "lawoss-server (axum)", "2", "proxy fallback to Node until each group is native"),
    (r"^apps/server/src/lawoss/", "LAWOSS domain (other)", "lawoss-domain", "2", "review individually"),
    (r"^apps/server/src/", "Server (unclassified)", "lawoss-services", "2", "classify"),
    (r"^apps/desktop/electron/audio/", "Desktop audio capture", "lawoss-audio (cpal)", "3", "native capture; ScreenCaptureKit on macOS"),
    (r"^apps/desktop/electron/browser-native/", "Desktop browser bridge", "lawoss-desktop", "3", "Tauri plugin"),
    (r"^apps/desktop/", "Desktop shell (Electron main/preload)", "lawoss-desktop (Tauri 2)", "3", "IPC → Tauri commands + window.* shim"),
    (r"^apps/orchestrator/", "Orchestrator CLI", "lawoss-cli", "2", "clap + ratatui"),
    (r"^data-service/", "Data service", "lawoss-data-service", "2", "axum service"),
    (r"^packages/(types|ui|openui)/", "Shared UI/types packages", "— (stays TypeScript); types via ts-rs", "—", "generate TS types from Rust"),
    (r"^packages/opencode-release/", "Engine release tooling", "— (build tooling)", "—", "keep"),
]
SOURCES = ["apps/server/src", "apps/app/src", "apps/desktop/electron", "apps/orchestrator/src", "data-service", "packages"]
SKIP_DIRS = {"node_modules", "dist", "build", ".work", "target", "fixtures"}
EXT = (".ts", ".tsx", ".mjs", ".js", ".cjs")
ROUTE = re.compile(r"""addRoute\(\s*[^,]+,\s*["'](GET|POST|PUT|PATCH|DELETE)["']\s*,\s*[`"']([^`"']+)""")
LOCAL_ROUTE = re.compile(r"""\broute\(\s*["'](GET|POST|PUT|PATCH|DELETE)["']\s*,\s*[`"']([^`"']*)""")
IPC = re.compile(r"""ipcMain\.(?:handle|on)\(\s*["'`]([^"'`]+)""")

def classify(rel):
    for pattern, *rest in RULES:
        if re.search(pattern, rel):
            return rest
    return None

def source_paths():
    # Include source edits before staging, but never a generated build tree or an ignored cache.
    listed = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *SOURCES],
        cwd=ROOT,
    )
    for rel in sorted(set(listed.decode("utf-8").split("\0"))):
        if not rel.endswith(EXT) or rel.endswith((".d.ts", "-code.ts")) or ".generated." in rel:
            continue
        path = ROOT / rel
        if not SKIP_DIRS.isdisjoint(rel.split("/")[:-1]) or path.is_symlink() or not path.is_file():
            continue
        yield rel

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify the inventory without changing it")
    args = parser.parse_args()
    files, unmapped = [], []
    for rel in source_paths():
        c = classify(rel)
        if c is None:
            unmapped.append(rel)
            continue
        text = (ROOT / rel).read_text(encoding="utf-8")
        test = bool(re.search(r"\.(test|e2e|spec|integration|native|released)\.", Path(rel).name)) or "/tests/" in rel
        files.append({"path": rel, "lines": text.count("\n") + 1, "test": test, "domain": c[0], "crate": c[1], "phase": c[2],
                      "routes": [f"{m} {p_}" for m, p_ in ROUTE.findall(text)] + [f"{m} (local) {p_}" for m, p_ in LOCAL_ROUTE.findall(text)],
                      "ipc": IPC.findall(text)})
    if unmapped:
        raise SystemExit(f"UNMAPPED ({len(unmapped)}):\n  " + "\n  ".join(unmapped[:30]))
    payload = json.dumps({"generatedBy": "lawoss/rust/scripts/inventory.py", "files": files}, indent=0) + "\n"
    if args.check:
        if not INVENTORY.is_file() or INVENTORY.read_text(encoding="utf-8") != payload:
            raise SystemExit("Stale Rust inventory. Run python3 lawoss/rust/scripts/inventory.py")
    else:
        INVENTORY.write_bytes(payload.encode("utf-8"))
    agg = defaultdict(lambda: {"crate": "", "phase": "", "strategy": "", "files": 0, "lines": 0, "tests": 0, "testLines": 0, "routes": 0, "ipc": 0})
    for f in files:
        a = agg[f["domain"]]; c = classify(f["path"]); a["crate"], a["phase"], a["strategy"] = c[1], c[2], c[3]
        if f["test"]: a["tests"] += 1; a["testLines"] += f["lines"]
        else: a["files"] += 1; a["lines"] += f["lines"]
        a["routes"] += len(f["routes"]); a["ipc"] += len(f["ipc"])
    order = {"1": 1, "2": 2, "3": 3, "4": 4, "—": 9}
    print("| Phase | Domain | Target crate | Files | Lines | Test files | Routes | IPC | Strategy |")
    print("|---|---|---|---:|---:|---:|---:|---:|---|")
    tot = defaultdict(int)
    for d, a in sorted(agg.items(), key=lambda kv: (order[kv[1]["phase"]], -kv[1]["lines"])):
        print(f"| {a['phase']} | {d} | {a['crate']} | {a['files']} | {a['lines']:,} | {a['tests']} | {a['routes']} | {a['ipc']} | {a['strategy']} |")
        for k in ("files", "lines", "tests", "routes", "ipc"): tot[k] += a[k]
        if a["phase"] != "—": tot["portLines"] += a["lines"]
    print(f"| | **Total** | | {tot['files']} | {tot['lines']:,} | {tot['tests']} | {tot['routes']} | {tot['ipc']} | **to port: {tot['portLines']:,} lines** |")

if __name__ == "__main__":
    main()
