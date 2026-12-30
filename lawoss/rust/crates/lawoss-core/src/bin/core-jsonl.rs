//! Parity driver: one JSON case per stdin line (`{"op":"mergeText","base","mine","theirs"}` or
//! `{"op":"mergeableText","path"}`), one JSON result per stdout line.
use std::io::{BufRead, Write};

fn main() {
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in stdin.lock().lines() {
        let line = line.expect("stdin");
        let case: serde_json::Value = serde_json::from_str(&line).expect("json case");
        let s = |k: &str| case[k].as_str().unwrap_or_default().to_owned();
        let result = match case["op"].as_str() {
            Some("mergeText") => serde_json::json!(lawoss_core::text_merge::merge_text(
                &s("base"),
                &s("mine"),
                &s("theirs")
            )),
            Some("mergeableText") => {
                serde_json::json!(lawoss_core::text_merge::mergeable_text(&s("path")))
            }
            _ => serde_json::json!({ "error": "unknown op" }),
        };
        writeln!(out, "{result}").expect("stdout");
    }
}
