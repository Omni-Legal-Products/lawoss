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
            Some("jsoncParse") => {
                let units: Vec<u16> = case["units"]
                    .as_array()
                    .map(|a| a.iter().map(|u| u.as_u64().unwrap_or(0) as u16).collect())
                    .unwrap_or_else(|| s("text").encode_utf16().collect());
                match lawoss_core::jsonc::parse_utf16(
                    &units,
                    lawoss_core::jsonc::ParseOptions::READ_JSONC_FILE,
                ) {
                    Ok(p) => serde_json::json!({
                        "value": p.value.map(|v| v.canonical()),
                        "errors": p.errors.iter().map(|e| serde_json::json!({
                            "code": lawoss_core::jsonc::print_parse_error_code(u32::from(e.error.code())),
                            "error": e.error.code(), "offset": e.offset, "length": e.length,
                        })).collect::<Vec<_>>(),
                    }),
                    Err(_) => serde_json::json!({ "tooDeep": true }),
                }
            }
            _ => serde_json::json!({ "error": "unknown op" }),
        };
        writeln!(out, "{result}").expect("stdout");
    }
}
