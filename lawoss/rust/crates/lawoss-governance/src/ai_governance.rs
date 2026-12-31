//! AI governance policy evaluation (WP 1.4), ported from
//! `apps/server/src/lawoss/{ai-governance,ai-governance-engine,ai-boundaries}.ts` and the zod schemas in
//! `packages/types/src/ai-governance.ts`. Storage is injected: callers pass the stored „AI hranice“
//! row text, the device environment value, the governance profiles and the current time.

use lawoss_core::jsonc::{json_parse, JsValue};
use regex::Regex;
use serde_json::{json, Map, Value};
use std::sync::OnceLock;

pub const TRANSFER_KINDS: [&str; 12] = [
    "chat",
    "attachment",
    "compaction",
    "title",
    "subagent",
    "fusion",
    "worker",
    "voice",
    "ocr",
    "systemone",
    "embedding",
    "external-tool",
];
pub const AI_BOUNDARIES_DENIAL_SOURCE: &str = "ai-boundaries";
pub const AI_BOUNDARIES_DEVICE_ENV: &str = "LAWOSS_AI_BOUNDARIES_ENFORCED";
pub const DENIED_MESSAGE: &str =
    "Protected AI processing is unavailable. Continue manually without a model.";

// ---------------------------------------------------------------- governed engine routes

struct Route {
    methods: &'static [&'static str],
    pattern: Regex,
    kind: &'static str,
}

const SESSION: &str = r"(?:/api)?(?:/experimental)?/session/[^/]+";

fn routes() -> &'static [Route] {
    static R: OnceLock<Vec<Route>> = OnceLock::new();
    R.get_or_init(|| {
        let r = |m: &'static [&'static str], p: String, kind| Route { methods: m, pattern: Regex::new(&p).expect("route regex"), kind };
        vec![
            r(&["POST"], format!(r"{SESSION}/(?:message|prompt_async|prompt|command|shell|synthetic|generate|init|skill|background)/?$"), "chat"),
            r(&["POST"], format!(r"{SESSION}/(?:summarize|compact)/?$"), "compaction"),
            r(&["POST"], format!(r"{SESSION}/(?:permissions?|form)/[^/]+(?:/reply)?/?$"), "chat"),
            r(&["PATCH"], format!(r"{SESSION}/inbox/[^/]+/?$"), "chat"),
            r(&["POST"], r"/(?:tui|question)(?:/|$)".into(), "chat"),
            r(&["POST"], r"(?:/api)?/rpc/legalwork\.legalmemory/reply/?$".into(), "chat"),
            r(&["POST"], r"(?:/api)?/experimental/generate/?$|/experimental/project/[^/]+/copy/generate-name/?$".into(), "title"),
            r(&["POST"], r"(?:/api)?/experimental/voice/session(?:/|$)".into(), "voice"),
            r(&["POST"], r"(?:/api)?/websearch/?$".into(), "external-tool"),
        ]
    })
}

fn interrupt() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| Regex::new(&format!(r"{SESSION}/interrupt/?$")).expect("interrupt regex"))
}

fn hex_val(b: u8) -> Option<u8> {
    (b as char).to_digit(16).map(|d| d as u8)
}

/// WHATWG `application/x-www-form-urlencoded` percent-decoding with `+` → space.
fn form_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < b.len() => match (hex_val(b[i + 1]), hex_val(b[i + 2])) {
                (Some(h), Some(l)) => {
                    out.push(h * 16 + l);
                    i += 3;
                    continue;
                }
                _ => out.push(b'%'),
            },
            c => out.push(c),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `new URLSearchParams(query).get(name)`.
fn search_get(query: &str, name: &str) -> Option<String> {
    let query = query.strip_prefix('?').unwrap_or(query);
    query.split('&').filter(|p| !p.is_empty()).find_map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (form_decode(k) == name).then(|| form_decode(v))
    })
}

/// `governedEngineTransfer(method, target)`: the content transfer kind of one engine request.
pub fn governed_engine_transfer(method: &str, target: &str) -> Option<&'static str> {
    let verb = method.to_uppercase();
    let (path, query) = match target.find('?') {
        Some(q) => (&target[..q], &target[q + 1..]),
        None => (target, ""),
    };
    if !matches!(verb.as_str(), "POST" | "PATCH" | "PUT") {
        return None;
    }
    if path.contains('%') || path.contains('\\') {
        return Some("chat");
    }
    if verb == "POST" && interrupt().is_match(path) {
        let resume = search_get(query, "resume").unwrap_or_default();
        return (resume.eq_ignore_ascii_case("true") || resume == "1").then_some("chat");
    }
    routes()
        .iter()
        .find(|r| r.methods.contains(&verb.as_str()) && r.pattern.is_match(path))
        .map(|r| r.kind)
}

// ---------------------------------------------------------------- „AI hranice“

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiBoundaries {
    pub enforced: bool,
    pub locked: bool,
    pub source: &'static str,
}

const INVALID: AiBoundaries = AiBoundaries {
    enforced: true,
    locked: false,
    source: "invalid",
};
const DEFAULT: AiBoundaries = AiBoundaries {
    enforced: false,
    locked: false,
    source: "default",
};

/// `storedBoundaries(text)`.
pub fn stored_boundaries(text: Option<&str>) -> AiBoundaries {
    let Some(text) = text else { return DEFAULT };
    let Some(JsValue::Object(row)) = json_parse(text) else {
        return INVALID;
    };
    if !matches!(row.get_str("configurationVersion"), Some(JsValue::Number(n)) if *n == 2.0) {
        return INVALID;
    }
    match row.get_str("aiBoundaries") {
        None => DEFAULT,
        Some(JsValue::Object(v)) if v.len() == 1 => match v.get_str("enforced") {
            Some(JsValue::Bool(b)) => AiBoundaries {
                enforced: *b,
                locked: false,
                source: "user",
            },
            _ => INVALID,
        },
        Some(_) => INVALID,
    }
}

/// `readAiBoundaries(config)` with the device environment value and the stored row injected.
pub fn read_ai_boundaries(device_env: Option<&str>, stored: Option<&str>) -> AiBoundaries {
    if device_env.map(|v| v.trim_matches(lawoss_core::text_merge::js_whitespace)) == Some("1") {
        return AiBoundaries {
            enforced: true,
            locked: true,
            source: "device",
        };
    }
    stored_boundaries(stored)
}

// ---------------------------------------------------------------- schemas

fn len16(s: &str) -> usize {
    s.encode_utf16().count()
}

fn non_empty(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.is_empty())
}

fn strict<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a Map<String, Value>> {
    let o = v.as_object()?;
    (o.keys().all(|k| keys.contains(&k.as_str())) && keys.iter().all(|k| o.contains_key(*k)))
        .then_some(o)
}

/// `GovernanceScopeSchema`.
fn scope_valid(v: &Value) -> bool {
    let Some(o) = strict(v, &["workspaceId", "matterId", "jurisdictions"]) else {
        return false;
    };
    let id_ok = |x: &Value| x.is_null() || non_empty(x).is_some();
    let j = o["jurisdictions"].as_array();
    id_ok(&o["workspaceId"])
        && id_ok(&o["matterId"])
        && j.is_some_and(|a| {
            (1..=2).contains(&a.len()) && a.iter().all(|x| matches!(x.as_str(), Some("CZ" | "SK")))
        })
}

/// `TransferIntentSchema.safeParse(intent).success`.
pub fn transfer_intent_valid(v: &Value) -> bool {
    let Some(o) = strict(
        v,
        &[
            "operationId",
            "kind",
            "scope",
            "targetFingerprint",
            "dataClasses",
            "purpose",
        ],
    ) else {
        return false;
    };
    non_empty(&o["operationId"]).is_some()
        && o["kind"]
            .as_str()
            .is_some_and(|k| TRANSFER_KINDS.contains(&k))
        && scope_valid(&o["scope"])
        && o["targetFingerprint"].is_string()
        && o["dataClasses"]
            .as_array()
            .is_some_and(|a| !a.is_empty() && a.iter().all(|x| non_empty(x).is_some()))
        && non_empty(&o["purpose"]).is_some()
}

fn date_time_regex() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        let d = "[0-9]";
        let date = format!(
            "(?:(?:{d}{d}[2468][048]|{d}{d}[13579][26]|{d}{d}0[48]|[02468][048]00|[13579][26]00)-02-29|{d}{{4}}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]{d}|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]{d}|30)|(?:02)-(?:0[1-9]|1{d}|2[0-8])))"
        );
        Regex::new(&format!("^{date}T(?:(?:[01]{d}|2[0-3]):[0-5]{d}:[0-5]{d}(?:\\.{d}+)?(?:Z))$")).expect("datetime regex")
    })
}

/// `z.iso.datetime()` (zod 4: seconds required, `Z` only, any fraction).
pub fn iso_datetime_valid(s: &str) -> bool {
    date_time_regex().is_match(s)
}

/// `Date.parse` of a string accepted by [`iso_datetime_valid`] (fraction truncated to milliseconds).
pub fn iso_datetime_ms(s: &str) -> f64 {
    let n = |a: usize, b: usize| s[a..b].parse::<i64>().unwrap_or(0);
    let (y, m, d, hh, mm, ss) = (n(0, 4), n(5, 7), n(8, 10), n(11, 13), n(14, 16), n(17, 19));
    let frac = s[19..s.len() - 1].strip_prefix('.').map_or(0, |f| {
        let f3: String = f.chars().chain("000".chars()).take(3).collect();
        f3.parse::<i64>().unwrap_or(0)
    });
    let (y2, m2) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * m2 + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    ((days * 86_400 + hh * 3600 + mm * 60 + ss) * 1000 + frac) as f64
}

fn sha_ref(s: &str, prefix: &str) -> bool {
    s.strip_prefix(prefix).is_some_and(|h| {
        h.len() == 64
            && h.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

/// `GovernanceProfileSchema.safeParse(profile).success`.
pub fn governance_profile_valid(v: &Value) -> bool {
    let keys = [
        "id",
        "revision",
        "state",
        "scope",
        "targetFingerprint",
        "legalProfileId",
        "legalProfileVersion",
        "evidenceRefs",
        "expiresAt",
        "decidedBy",
        "decidedAt",
    ];
    let Some(o) = strict(v, &keys) else {
        return false;
    };
    let bounded = |x: &Value| x.as_str().is_some_and(|s| (1..=128).contains(&len16(s)));
    let revision_ok = o["revision"]
        .as_f64()
        .is_some_and(|r| r > 0.0 && r.fract() == 0.0 && r <= 9_007_199_254_740_991.0);
    bounded(&o["id"])
        && revision_ok
        && matches!(
            o["state"].as_str(),
            Some("draft" | "approved" | "rejected" | "suspended" | "reassessment-required")
        )
        && scope_valid(&o["scope"])
        && o["targetFingerprint"]
            .as_str()
            .is_some_and(|s| sha_ref(s, ""))
        && bounded(&o["legalProfileId"])
        && bounded(&o["legalProfileVersion"])
        && o["evidenceRefs"].as_array().is_some_and(|a| {
            a.len() <= 50
                && a.iter()
                    .all(|x| x.as_str().is_some_and(|s| sha_ref(s, "sha256:")))
        })
        && (o["expiresAt"].is_null() || o["expiresAt"].as_str().is_some_and(iso_datetime_valid))
        && non_empty(&o["decidedBy"]).is_some()
        && o["decidedAt"].as_str().is_some_and(iso_datetime_valid)
}

// ---------------------------------------------------------------- decisions

/// `eligibleGovernanceProfiles`: `Ok(profiles)` or the denial reason. `profiles` must be valid
/// (`readGovernanceProfiles` rejects a damaged row with 409 `governance_profile_invalid`).
pub fn eligible_governance_profiles<'a>(
    intent: &Value,
    profiles: &'a [Value],
    now_ms: f64,
) -> Result<Vec<&'a Value>, &'static str> {
    if !transfer_intent_valid(intent)
        || intent["scope"]["workspaceId"].is_null()
        || intent["scope"]["matterId"].is_null()
    {
        return Err("unknown-context");
    }
    if intent["targetFingerprint"].as_str() == Some("") {
        return Err("no-model");
    }
    let scope = &intent["scope"];
    let matching: Vec<&Value> = profiles
        .iter()
        .filter(|p| {
            p["targetFingerprint"] == intent["targetFingerprint"]
                && p["scope"]["workspaceId"] == scope["workspaceId"]
                && p["scope"]["matterId"] == scope["matterId"]
        })
        .collect();
    if matching.is_empty() {
        return Err("profile-missing");
    }
    for j in scope["jurisdictions"].as_array().into_iter().flatten() {
        let m: Vec<&&Value> = matching
            .iter()
            .filter(|p| {
                p["scope"]["jurisdictions"]
                    .as_array()
                    .is_some_and(|a| a.contains(j))
            })
            .collect();
        if m.is_empty() {
            return Err("profile-missing");
        }
        if m.iter().any(|p| p["state"] == "suspended") {
            return Err("suspended");
        }
        if m.iter().any(|p| {
            p["state"] != "approved"
                || p["evidenceRefs"].as_array().is_none_or(Vec::is_empty)
                || p["expiresAt"]
                    .as_str()
                    .is_some_and(|e| iso_datetime_ms(e) <= now_ms)
        }) {
            return Err("reassessment-required");
        }
    }
    Ok(matching)
}

/// `evaluateTransfer`: no wire policy is published yet, so an eligible intent is still
/// `unsupported-transport`.
pub fn evaluate_transfer(intent: &Value, profiles: &[Value], now_ms: f64) -> Value {
    match eligible_governance_profiles(intent, profiles, now_ms) {
        Err(reason) => json!({ "allowed": false, "reason": reason }),
        Ok(_) => json!({ "allowed": false, "reason": "unsupported-transport" }),
    }
}

/// An `ApiError` from the governance guards.
#[derive(Debug, Clone, PartialEq)]
pub struct Denied {
    pub status: u16,
    pub code: &'static str,
    pub message: &'static str,
    pub details: Value,
}

/// `requireTransferAllowed`: always an error while no wire policy exists.
pub fn require_transfer_allowed(intent: &Value, profiles: &[Value], now_ms: f64) -> Denied {
    let reason = evaluate_transfer(intent, profiles, now_ms)["reason"].clone();
    Denied {
        status: 403,
        code: "ai_transfer_denied",
        message: DENIED_MESSAGE,
        details: json!({ "reason": reason }),
    }
}

/// `requireAiBoundariesAdmission(config, kind, workspaceId)`: `Ok` while boundaries are off.
/// When on, the admission intent has no jurisdiction, so it is refused as `unknown-context`
/// (before any profile is read) with the `ai-boundaries` source marker.
pub fn require_ai_boundaries_admission(
    boundaries: &AiBoundaries,
    kind: &str,
    workspace_id: Option<&str>,
) -> Result<(), Denied> {
    if !boundaries.enforced {
        return Ok(());
    }
    let intent = json!({
        "operationId": "admission", "kind": kind,
        "scope": { "workspaceId": workspace_id, "matterId": null, "jurisdictions": [] },
        "targetFingerprint": "unresolved", "dataClasses": ["protected"], "purpose": "protected-runtime-execution",
    });
    let denied = require_transfer_allowed(&intent, &[], 0.0);
    Err(Denied {
        details: json!({ "reason": denied.details["reason"], "source": AI_BOUNDARIES_DENIAL_SOURCE }),
        ..denied
    })
}

/// `requireGovernedEngineDispatch`.
pub fn require_governed_engine_dispatch(
    boundaries: &AiBoundaries,
    workspace_id: Option<&str>,
    method: &str,
    path: &str,
) -> Result<(), Denied> {
    match governed_engine_transfer(method, path) {
        Some(kind) => require_ai_boundaries_admission(boundaries, kind, workspace_id),
        None => Ok(()),
    }
}

/// `readGovernedCapabilities`.
pub fn governed_capabilities(enforced: bool) -> Value {
    Value::Array(
        TRANSFER_KINDS
            .iter()
            .map(|k| {
                if enforced {
                    json!({ "kind": k, "state": "unsupported", "reason": "unsupported-transport" })
                } else {
                    json!({ "kind": k, "state": "available", "reason": null })
                }
            })
            .collect(),
    )
}
