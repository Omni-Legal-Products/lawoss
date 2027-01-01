//! Parity driver for `lawoss_store::ical_write` (parity/ical-roundtrip.ts). One JSON object per line:
//! - `{ "text": … }` prints `serialize(reparse(parse(text)))`;
//! - `{ "items": [{ ical, status, kind, uid, start, timeZone, cutoff }], "native": bool }` prints
//!   `export_calendar(items, native)`;
//! - `{ "task": { id, title, description, due, updated, status }, "native": bool }` prints the
//!   export of that one dated task (`task_calendar`).
//!
//! `"defer"` when Rust declines.
use lawoss_core::jsonc::{json_parse, json_stringify, JsObject, JsValue};
use lawoss_store::ical_write::{
    export_calendar, parse, reparse, serialize, task_calendar, ExportItem,
};
use std::io::{BufRead, Write};

fn string(v: Option<&JsValue>) -> String {
    match v {
        Some(JsValue::String(s)) => String::from_utf16(s).expect("utf16"),
        _ => panic!("string"),
    }
}

fn opt(v: Option<&JsValue>) -> Option<String> {
    match v {
        Some(JsValue::String(s)) => Some(String::from_utf16(s).expect("utf16")),
        _ => None,
    }
}

struct Owned {
    ical: String,
    status: String,
    kind: String,
    uid: String,
    start: Option<String>,
    tz: String,
    cutoff: Option<String>,
}

fn item(i: &JsObject) -> Owned {
    Owned {
        ical: string(i.get_str("ical")),
        status: string(i.get_str("status")),
        kind: string(i.get_str("kind")),
        uid: string(i.get_str("uid")),
        start: opt(i.get_str("start")),
        tz: string(i.get_str("timeZone")),
        cutoff: opt(i.get_str("cutoff")),
    }
}

fn export(items: &[Owned], native: bool) -> Option<String> {
    let items: Vec<ExportItem> = items
        .iter()
        .map(|o| ExportItem {
            ical: &o.ical,
            status: &o.status,
            deleted: false,
            kind: &o.kind,
            uid: &o.uid,
            start: o.start.as_deref(),
            time_zone: &o.tz,
            cutoff: o.cutoff.as_deref(),
        })
        .collect();
    export_calendar(&items, native)
}

fn main() {
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    for line in std::io::stdin().lock().lines() {
        let case = json_parse(&line.expect("stdin")).expect("json");
        let JsValue::Object(o) = &case else {
            panic!("object")
        };
        let native = matches!(o.get_str("native"), Some(JsValue::Bool(true)));
        let r = if let Some(JsValue::Object(t)) = o.get_str("task") {
            let updated = match t.get_str("updated") {
                Some(JsValue::Number(n)) => *n as i64,
                _ => panic!("updated"),
            };
            let (id, status, due) = (
                string(t.get_str("id")),
                string(t.get_str("status")),
                string(t.get_str("due")),
            );
            task_calendar(
                &id,
                &string(t.get_str("title")),
                &string(t.get_str("description")),
                &due,
                updated,
                &status,
            )
            .and_then(|ical| {
                export(
                    &[Owned {
                        ical,
                        status,
                        kind: "deadline".into(),
                        uid: format!("task-{id}@legalwork"),
                        start: Some(due),
                        tz: "Europe/Berlin".into(),
                        cutoff: None,
                    }],
                    native,
                )
            })
        } else if let Some(JsValue::Array(items)) = o.get_str("items") {
            let owned: Vec<Owned> = items
                .iter()
                .map(|i| match i {
                    JsValue::Object(i) => item(i),
                    _ => panic!("item"),
                })
                .collect();
            export(&owned, native)
        } else {
            parse(&string(o.get_str("text")))
                .and_then(|c| reparse(&c))
                .and_then(|c| serialize(&c))
        };
        let v = JsValue::String(r.unwrap_or_else(|| "defer".into()).encode_utf16().collect());
        writeln!(out, "{}", json_stringify(&v)).expect("stdout");
    }
}
