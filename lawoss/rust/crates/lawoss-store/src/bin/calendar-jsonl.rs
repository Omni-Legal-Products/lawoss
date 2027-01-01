//! Parity driver for `lawoss_store::calendar::parse_item` (parity/calendar-items.ts): one JSON
//! text per line (a JSON string literal), prints the zod-equivalent output or `null` (defer).
use lawoss_core::jsonc::{json_parse, json_parse_utf16, json_stringify, JsValue};
use std::io::{BufRead, Write};

fn main() {
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());
    for line in std::io::stdin().lock().lines() {
        let line = line.expect("stdin");
        let units = match json_parse(&line) {
            Some(JsValue::String(s)) => s,
            _ => panic!("expected a JSON string per line"),
        };
        let result = json_parse_utf16(&units).and_then(|v| lawoss_store::calendar::parse_item(&v));
        match result {
            Some(v) => writeln!(
                out,
                "{}",
                json_stringify(&JsValue::String(
                    json_stringify(&v).encode_utf16().collect()
                ))
            ),
            None => writeln!(out, "null"),
        }
        .expect("stdout");
    }
}
