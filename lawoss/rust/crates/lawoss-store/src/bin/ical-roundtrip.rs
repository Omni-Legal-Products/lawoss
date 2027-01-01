//! Parity driver for `lawoss_store::ical_write` (parity/ical-roundtrip.ts). One JSON object per line:
//! `{ "text": … }` prints `serialize(reparse(parse(text)))`; `{ "items": [{ ical, status }] }` prints
//! `export_calendar(items)`; `{ "task": { id, title, description, due, updated, status } }` prints the
//! export of that one dated task (`task_calendar`). `"defer"` when Rust declines.
use lawoss_core::jsonc::{json_parse, json_stringify, JsValue};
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

fn main() {
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    for line in std::io::stdin().lock().lines() {
        let case = json_parse(&line.expect("stdin")).expect("json");
        let JsValue::Object(o) = &case else {
            panic!("object")
        };
        let r = if let Some(JsValue::Object(t)) = o.get_str("task") {
            let updated = match t.get_str("updated") {
                Some(JsValue::Number(n)) => *n as i64,
                _ => panic!("updated"),
            };
            let status = string(t.get_str("status"));
            task_calendar(
                &string(t.get_str("id")),
                &string(t.get_str("title")),
                &string(t.get_str("description")),
                &string(t.get_str("due")),
                updated,
                &status,
            )
            .and_then(|ical| {
                export_calendar(&[ExportItem {
                    ical: &ical,
                    status: &status,
                    deleted: false,
                }])
            })
        } else if let Some(JsValue::Array(items)) = o.get_str("items") {
            let owned: Vec<(String, String)> = items
                .iter()
                .map(|i| {
                    let JsValue::Object(i) = i else {
                        panic!("item")
                    };
                    (string(i.get_str("ical")), string(i.get_str("status")))
                })
                .collect();
            let items: Vec<ExportItem> = owned
                .iter()
                .map(|(ical, status)| ExportItem {
                    ical,
                    status,
                    deleted: false,
                })
                .collect();
            export_calendar(&items)
        } else {
            parse(&string(o.get_str("text")))
                .and_then(|c| reparse(&c))
                .and_then(|c| serialize(&c))
        };
        let v = match r {
            Some(s) => JsValue::String(s.encode_utf16().collect()),
            None => JsValue::String("defer".encode_utf16().collect()),
        };
        writeln!(out, "{}", json_stringify(&v)).expect("stdout");
    }
}
