//! Parity driver for `lawoss_store::ical::item_occurrences` (parity/ical-occurrences.ts): one
//! `{ item, name, from, to }` per line; prints the occurrences array or `"defer"`.
use lawoss_core::jsonc::{json_parse, json_stringify, JsValue};
use std::io::{BufRead, Write};

fn main() {
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    for line in std::io::stdin().lock().lines() {
        let case = json_parse(&line.expect("stdin")).expect("json");
        let JsValue::Object(o) = &case else {
            panic!("object")
        };
        let s = |k: &str| match o.get_str(k) {
            Some(JsValue::String(v)) => String::from_utf16(v).expect("utf16"),
            _ => panic!("{k}"),
        };
        let r = lawoss_store::ical::item_occurrences(
            o.get_str("item").expect("item"),
            &s("name"),
            &s("from"),
            &s("to"),
        );
        match r {
            Some(v) => writeln!(out, "{}", json_stringify(&JsValue::Array(v))),
            None => writeln!(out, "\"defer\""),
        }
        .expect("stdout");
    }
}
