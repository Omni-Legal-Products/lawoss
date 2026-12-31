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
            Some("engine") => {
                use lawoss_core::jsonc::{json_parse, json_stringify, JsObject, JsValue};
                use lawoss_governance::org_policy_engine::*;
                let v = json_parse(s("text").unwrap_or("null")).unwrap_or(JsValue::Null);
                let f = |k: &str| match &v {
                    JsValue::Object(o) => o.get_str(k).cloned(),
                    _ => None,
                };
                let applied = f("applied").unwrap_or(JsValue::Null);
                let a = |k: &str| match &applied {
                    JsValue::Object(o) => o.get_str(k).cloned(),
                    _ => None,
                };
                let o = |k: &str| match f(k) {
                    Some(JsValue::Object(o)) => o,
                    _ => JsObject::default(),
                };
                let own = match f("own") {
                    Some(JsValue::Array(a)) => a,
                    _ => vec![],
                };
                let names: Vec<String> = o("mcp")
                    .entries()
                    .into_iter()
                    .map(|(k, _)| String::from_utf16_lossy(k))
                    .collect();
                let perms = org_policy_permissions(a("tools.permissions").as_ref(), &own);
                let layer = perms.as_ref().ok().map(|(_, enforced)| {
                    let enabled = org_enabled_providers(
                        a("ai.chat.allowCustom").as_ref(),
                        a("ai.chat.providers").as_ref(),
                    );
                    serialize_layer(&build_engine_layer(
                        enforced,
                        &o("providers"),
                        &o("connectors"),
                        enabled.as_deref(),
                    ))
                });
                let jarr = |x: &Vec<JsValue>| json_stringify(&JsValue::Array(x.clone()));
                let connector = match require_connector_allowed(
                    s("connector").unwrap_or(""),
                    a("extensions.builtIn").as_ref(),
                ) {
                    Ok(k) => json!({ "allows": k }),
                    Err((status, code, message, key)) => {
                        json!({ "status": status, "code": code, "message": message, "details": { "key": key } })
                    }
                };
                let pattern_input = s("input").unwrap_or("");
                let pattern = s("pattern").unwrap_or("");
                json!({
                    "permissions": perms.as_ref().map(|(p, e)| json!([jarr(p), jarr(e)])).unwrap_or_else(|e| json!(format!("throw:{e}"))),
                    "layer": layer,
                    "engineIds": org_chat_engine_ids(a("ai.chat.providers").as_ref()),
                    "selection": json_stringify(&JsValue::Object(org_chat_model_selection(&o("ownSelection"), a("ai.chat.providers").as_ref()))),
                    "ocr": json_stringify(&org_ocr(a("ai.ocr.engines").as_ref(), a("ai.ocr.defaultEngine").as_ref(), a("ai.ocr.allowCustom").as_ref())),
                    "connectors": allowed_member_connectors(&names, a("connectors.allowCustom").as_ref(), a("extensions.builtIn").as_ref()),
                    "connector": connector,
                    "hub": hub_install_policy_key(s("hub").unwrap_or("")),
                    "match": permission_pattern_matches(pattern_input, pattern),
                    "action": permission_action(&f("rules").unwrap_or(JsValue::Null), s("tool").unwrap_or(""), pattern_input, "allow"),
                })
            }
            _ => Value::Null,
        };
        println!("{out}");
    }
}
