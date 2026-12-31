//! Cross-check driver for `remembered-approvals.sqlite` (see `parity/remembered-sqlite.ts`):
//! `remembered-check <dir>`, then one JSON op per stdin line: `{"op":"has"|"remember"|"forget", "ws", "key"}`.
use lawoss_governance::remembered::{RememberedApprovalStore, SqliteStore};
use serde_json::{json, Value};
use std::io::BufRead;

fn main() {
    let dir = std::env::args().nth(1).expect("dir");
    let store = SqliteStore::open(std::path::Path::new(&dir)).expect("open");
    for line in std::io::stdin().lock().lines() {
        let c: Value = serde_json::from_str(&line.expect("stdin")).expect("json");
        let (ws, key) = (
            c["ws"].as_str().unwrap_or(""),
            c["key"].as_str().unwrap_or(""),
        );
        let out = match c["op"].as_str() {
            Some("has") => store.has(ws, key).map(|b| json!(b)),
            Some("remember") => store.remember(ws, key).map(|()| json!("ok")),
            Some("forget") => store.forget(c["ws"].as_str()).map(|()| json!("ok")),
            _ => Ok(Value::Null),
        };
        println!("{}", out.unwrap_or_else(|e| json!({ "error": e.0 })));
    }
    store.close();
}
