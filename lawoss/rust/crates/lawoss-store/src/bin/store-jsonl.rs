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
            op => panic!("unknown op {op}"),
        };
        serde_json::to_writer(&mut w, &r)?;
        w.write_all(b"\n")?;
    }
    w.flush()
}
