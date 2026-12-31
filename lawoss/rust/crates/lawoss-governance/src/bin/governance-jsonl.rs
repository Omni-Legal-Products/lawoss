//! Parity driver for `ai_governance` (see `parity/ai-governance.ts`): one case per stdin line.
use lawoss_governance::ai_governance::*;
use serde_json::{json, Value};
use std::io::BufRead;

fn denied(r: Result<(), Denied>) -> Value {
    match r {
        Ok(()) => json!("ok"),
        Err(d) => {
            json!({ "status": d.status, "code": d.code, "message": d.message, "details": d.details })
        }
    }
}

fn main() {
    for line in std::io::stdin().lock().lines() {
        let line = line.expect("stdin");
        if line.trim().is_empty() {
            continue;
        }
        let c: Value = serde_json::from_str(&line).expect("json");
        let s = |k: &str| c[k].as_str();
        let out = match s("op") {
            Some("route") => json!(governed_engine_transfer(
                s("method").unwrap_or(""),
                s("target").unwrap_or("")
            )),
            Some("boundaries") => {
                let b = read_ai_boundaries(s("env"), s("stored"));
                let ws = s("ws");
                json!({
                    "b": { "enforced": b.enforced, "locked": b.locked, "source": b.source },
                    "admission": denied(require_ai_boundaries_admission(&b, s("kind").unwrap_or("chat"), ws)),
                    "dispatch": denied(require_governed_engine_dispatch(&b, ws, s("method").unwrap_or(""), s("target").unwrap_or(""))),
                    "capabilities": governed_capabilities(b.enforced),
                })
            }
            Some("profile") => {
                let v = &c["value"];
                let exp = v["expiresAt"]
                    .as_str()
                    .filter(|e| iso_datetime_valid(e))
                    .map(iso_datetime_ms);
                json!({ "valid": governance_profile_valid(v), "exp": exp })
            }
            Some("evaluate") => {
                let profiles = c["profiles"].as_array().cloned().unwrap_or_default();
                let now = c["now"].as_f64().unwrap_or(0.0);
                let elig = match eligible_governance_profiles(&c["intent"], &profiles, now) {
                    Ok(p) => json!({ "profiles": p }),
                    Err(r) => json!({ "allowed": false, "reason": r }),
                };
                json!({ "valid": transfer_intent_valid(&c["intent"]), "eligible": elig, "decision": evaluate_transfer(&c["intent"], &profiles, now) })
            }
            Some("orgPolicy") => {
                use lawoss_governance::org_policy::*;
                let input = lawoss_core::jsonc::json_parse(s("text").unwrap_or("null"))
                    .unwrap_or(lawoss_core::jsonc::JsValue::Null);
                let entries = parse_entries(&input);
                json!({
                    "entries": lawoss_core::jsonc::json_stringify(&lawoss_core::jsonc::JsValue::Object(entries.clone())),
                    "issues": issues(&input),
                    "refs": secret_refs(&entries),
                })
            }
            _ => Value::Null,
        };
        println!("{out}");
    }
}
