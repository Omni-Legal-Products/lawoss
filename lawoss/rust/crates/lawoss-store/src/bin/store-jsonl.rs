//! JSONL driver for parity/store.ts. Each line: `{"op", ...}`; prints `{"ok": …}` or `{"err": …}`.
use lawoss_store::*;
use serde_json::{json, Value};
use std::io::{BufRead, Write};

fn opts(v: &Value) -> PathOptions {
    PathOptions {
        allow_root: v["allowRoot"] == true,
        preserve_leaf: v["preserveLeaf"] == true,
    }
}
fn s(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
fn out<T: Into<Value>>(r: Result<T, StoreError>) -> Value {
    match r {
        Ok(v) => json!({ "ok": v.into() }),
        Err(e) => json!({ "err": e.to_json() }),
    }
}

fn current_revision(p: &str) -> Option<String> {
    std::fs::metadata(p).ok().map(|m| write::file_revision(&m))
}
fn current_mtime(p: &str) -> Option<f64> {
    let m = std::fs::metadata(p).ok()?;
    let d = m
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?;
    Some(d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6)
}
fn written(path: &str, before: Option<f64>, o: write::WriteOutcome) -> Value {
    match o {
        write::WriteOutcome::Written {
            bytes,
            revision,
            updated_at_ms,
        } => {
            // The trees have independent clocks. Validate each result against its own file.
            assert_eq!(current_mtime(path), Some(updated_at_ms));
            assert_eq!(current_revision(path), Some(revision));
            assert!(before.is_none_or(|b| updated_at_ms.floor() > b.floor()));
            json!({ "written": bytes })
        }
        write::WriteOutcome::Conflict { current_revision } => {
            json!({ "conflict": current_revision.is_some() })
        }
    }
}

/// Write ops of the scripted-session parity (parity/store-write.ts). `"$current"` sentinels are
/// resolved against this side's own tree so both sides see the same logical precondition.
fn write_op(c: &Value) -> Value {
    let (root, rel) = (s(&c["root"]), s(&c["child"]));
    if c["op"] == "conditionalText" {
        let requested = format!("{root}/{rel}");
        let current = resolve_workspace_file_path(root, &requested, PathOptions::default())
            .ok()
            .and_then(|p| std::fs::read(p).ok())
            .map(|b| String::from_utf8_lossy(&b).into_owned());
        let expected: Option<Option<String>> = match s(&c["expected"]) {
            "$undefined" => None,
            "$null" => Some(None),
            "$current" => Some(current),
            other => Some(Some(other.to_string())),
        };
        let exp = expected.as_ref().map(|o| o.as_deref());
        return out(
            write::write_conditional_text(root, &requested, s(&c["content"]), exp)
                .map(|_| Value::Null),
        );
    }
    let approved = match resolve_workspace_file_path(root, rel, PathOptions::default()) {
        Ok(p) => p,
        Err(e) => return json!({ "err": e.to_json() }),
    };
    let bytes = s(&c["content"]).as_bytes();
    let force = c["force"] == true;
    let before = current_mtime(&approved);
    if c["op"] == "sessionWrite" {
        let if_match = match s(&c["ifMatch"]) {
            "$current" => current_revision(&approved),
            "" => None,
            other => Some(other.to_string()),
        };
        out(write::write_file_session_entry(
            root,
            rel,
            &approved,
            bytes,
            if_match.as_deref(),
            force,
        )
        .map(|r| written(&approved, before, r)))
    } else {
        let base = match &c["baseUpdatedAt"] {
            Value::String(x) if x == "$current" => before,
            Value::Number(n) => n.as_f64(),
            _ => None,
        };
        out(write::write_file_content(
            root,
            rel,
            &approved,
            bytes,
            base,
            force,
            c["createOnly"] == true,
        )
        .map(|r| written(&approved, before, r)))
    }
}

fn main() -> std::io::Result<()> {
    let mut w = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let c: Value = serde_json::from_str(&line?).expect("json");
        let r = match s(&c["op"]) {
            "resolve" => out(resolve_workspace_file_path(
                s(&c["root"]),
                s(&c["child"]),
                opts(&c),
            )),
            "readable" => out(resolve_readable_workspace_file_path(
                s(&c["root"]),
                s(&c["child"]),
                c["scope"] == "viewer",
                opts(&c),
            )),
            "recheck" => {
                out(
                    recheck_workspace_file_path(s(&c["root"]), s(&c["child"]), s(&c["approved"]))
                        .map(|_| Value::Null),
                )
            }
            "sensitive" => json!({ "ok": is_sensitive_workspace_path(s(&c["path"])) }),
            "within" => json!({ "ok": path::is_path_within(s(&c["root"]), s(&c["path"])) }),
            "workspaceFile" => {
                let ws = &c["workspace"];
                let roots = WorkspaceRoots {
                    path: s(&ws["path"]).into(),
                    content_path: ws["contentPath"].as_str().map(String::from),
                    previous_path: ws["previousPath"].as_str().map(String::from),
                };
                out(resolve_workspace_file(&roots, s(&c["file"]), c["allowRoot"] == true).map(|f| {
                    json!({ "path": f.path, "root": f.root, "relativePath": f.relative_path, "reference": f.reference })
                }))
            }
            "sessionWrite" | "contentWrite" | "conditionalText" => write_op(&c),
            op => panic!("unknown op {op}"),
        };
        serde_json::to_writer(&mut w, &r)?;
        w.write_all(b"\n")?;
        if c["flush"] == true {
            w.flush()?;
        }
    }
    w.flush()
}
