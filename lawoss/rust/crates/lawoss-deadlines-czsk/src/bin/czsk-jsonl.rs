//! JSONL driver for the parity harness: each line `{"input", "rule", "holidays", "catalogue"?}`;
//! prints `{"selected": rule|uncertainty?, "calculation": …, "fingerprint": …}`.
use lawoss_deadlines_czsk::{calculate, fingerprint::fingerprint, select_rule};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
fn main() -> std::io::Result<()> {
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in std::io::stdin().lock().lines() {
        let case: Value = serde_json::from_str(&line?).expect("json");
        let mut result =
            json!({ "calculation": calculate(&case["input"], &case["rule"], &case["holidays"]) });
        result["calculationFingerprint"] = json!(fingerprint(&result["calculation"]));
        if let Some(cat) = case["catalogue"].as_array() {
            result["selected"] = match select_rule(&case["input"], cat) {
                Ok(r) => json!({ "id": r["id"] }),
                Err(u) => u,
            };
        }
        if let Some(keys) = case.get("keys") {
            result["stable"] = json!(lawoss_deadlines_czsk::fingerprint::stable_json(keys, None));
        }
        serde_json::to_writer(&mut out, &result)?;
        out.write_all(b"\n")?;
    }
    out.flush()
}
