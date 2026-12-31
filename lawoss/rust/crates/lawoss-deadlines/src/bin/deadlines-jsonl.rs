//! Reads one JSON deadline input per line on stdin and writes one JSON outcome per line.
//! Used by `lawoss/rust/parity/deadlines.ts` to compare against the TypeScript oracle.
use lawoss_deadlines::{calculate_deadline_json, DeadlineError};
use serde_json::{json, Value};
use std::io::{BufRead, BufWriter, Write};

fn main() -> std::io::Result<()> {
    let stdin = std::io::stdin();
    let mut out = BufWriter::new(std::io::stdout().lock());
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim().is_empty() {
            continue;
        }
        let outcome = match serde_json::from_str::<Value>(&line) {
            Err(e) => json!({ "error": { "kind": "invalid", "message": e.to_string() } }),
            Ok(input) => match calculate_deadline_json(&input) {
                Ok(result) => json!({ "ok": result }),
                Err(DeadlineError::InvalidInput(m)) => {
                    json!({ "error": { "kind": "invalid", "message": m } })
                }
                Err(DeadlineError::Refused { code, message }) => {
                    json!({ "error": { "kind": "refused", "code": code, "message": message } })
                }
                Err(DeadlineError::Date(e)) => {
                    json!({ "error": { "kind": "date", "message": e.to_string() } })
                }
            },
        };
        serde_json::to_writer(&mut out, &outcome)?;
        out.write_all(b"\n")?;
    }
    out.flush()
}
