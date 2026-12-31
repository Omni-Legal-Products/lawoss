//! `GET /workspace/:id/calendar/rules` (apps/server/src/routes/calendar.ts): client auth, viewer
//! scope, workspace resolution and calendar sharing, then `{ skills: DEADLINE_SKILLS, codeHash }`.
//!
//! `skills` is generated from `calendar/deadline-rules.ts` (`parity/calendar-rules.ts --write`).
//! `codeHash` is the SHA-256 of `DEADLINE_CODE`, read from the same generated TS module at compile
//! time, so a rebuilt calculator bundle cannot leave a stale hash behind.
use lawoss_core::jsonc::{json_parse, json_stringify, JsValue};
use std::sync::OnceLock;

const SKILLS_JSON: &str = include_str!("../data/calendar-skills.json");
const CALCULATOR_CODE_TS: &str =
    include_str!("../../../../../apps/server/src/calendar/calculator-code.ts");

/// The string literal of `export const DEADLINE_CODE = "…";` (written by `JSON.stringify`).
pub fn deadline_code() -> Option<String> {
    let line = CALCULATOR_CODE_TS
        .lines()
        .find_map(|l| l.strip_prefix("export const DEADLINE_CODE = "))?;
    match json_parse(line.trim_end().strip_suffix(';')?)? {
        JsValue::String(s) => String::from_utf16(&s).ok(),
        _ => None,
    }
}

/// Exact Node body bytes (`JSON.stringify({ skills, codeHash })`), or `None` when the embedded
/// sources cannot be read (the route then defers to Node).
pub fn rules_body() -> Option<&'static str> {
    static BODY: OnceLock<Option<String>> = OnceLock::new();
    BODY.get_or_init(|| {
        let skills = json_stringify(&json_parse(SKILLS_JSON)?);
        let hash = lawoss_core::hash::sha256_hex(deadline_code()?.as_bytes());
        Some(format!(r#"{{"skills":{skills},"codeHash":"{hash}"}}"#))
    })
    .as_deref()
}

#[cfg(test)]
mod tests {
    #[test]
    fn body_is_well_formed() {
        let body = super::rules_body().expect("embedded rules");
        let v: serde_json::Value = serde_json::from_str(body).unwrap();
        assert!(v["skills"].as_array().is_some_and(|a| !a.is_empty()));
        assert_eq!(v["codeHash"].as_str().unwrap().len(), 64);
    }
}
