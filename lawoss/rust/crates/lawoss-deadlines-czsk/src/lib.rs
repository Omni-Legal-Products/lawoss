//! Czech and Slovak deadline calculation.
//!
//! Port of `apps/server/src/lawoss/deadlines/{compute,rules}.ts`. **The legal gate is unchanged:**
//! [`select_rule`] only returns a profile whose `status` is `approved` and that names a reviewer and a
//! review time. The bundled CZ/SK profiles are `synthetic_only` and have no reviewer, so production
//! never computes a confirmable deadline from them until a responsible lawyer approves an exact rule
//! (see `lawoss/deadlines/README.md`). Rule packs are read from the TS sources (single source of truth)
//! and their checksums are verified exactly like `rules.ts`.

pub mod fingerprint;

use fingerprint::{fingerprint, legal_fingerprint};
use jiff::{civil::Date, tz::TimeZone, Timestamp};
use lawoss_dates::{add_days, parse_day, weekday};
use serde_json::{json, Value};

const CZ: &str = include_str!("../../../../../apps/server/src/lawoss/deadlines/rule-packs/cz.json");
const SK: &str = include_str!("../../../../../apps/server/src/lawoss/deadlines/rule-packs/sk.json");
const CZ_2027: &str =
    include_str!("../../../../../apps/server/src/lawoss/deadlines/rule-packs/cz-2027-2033.json");
const SK_2027: &str =
    include_str!("../../../../../apps/server/src/lawoss/deadlines/rule-packs/sk-2027-2033.json");
const HOLIDAYS: &str =
    include_str!("../../../../../apps/server/src/lawoss/deadlines/rule-packs/holidays-2026.json");
const HOLIDAYS_2027: &str = include_str!(
    "../../../../../apps/server/src/lawoss/deadlines/rule-packs/holidays-2027-2033.json"
);

#[derive(Debug)]
pub struct Catalogue {
    pub rules: Vec<Value>,
    pub holidays: Vec<Value>,
}

fn without(value: &Value, key: &str) -> Value {
    let mut v = value.clone();
    if let Some(m) = v.as_object_mut() {
        m.remove(key);
    }
    v
}

/// The bundled (proposed, `synthetic_only`) catalogue with verified checksums.
pub fn proposed_catalogue() -> Result<Catalogue, String> {
    let mut rules = Vec::new();
    for text in [CZ, SK, CZ_2027, SK_2027] {
        let rule: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
        if fingerprint(&without(&rule, "sha256")) != rule["sha256"].as_str().unwrap_or_default() {
            return Err("RulePack checksum mismatch.".into());
        }
        rules.push(rule);
    }
    let mut holidays: Vec<Value> = serde_json::from_str(HOLIDAYS).map_err(|e| e.to_string())?;
    let later: Vec<Value> = serde_json::from_str(HOLIDAYS_2027).map_err(|e| e.to_string())?;
    holidays.extend(later);
    for set in &holidays {
        if fingerprint(&without(set, "hash")) != set["hash"].as_str().unwrap_or_default() {
            return Err("Holiday catalogue checksum mismatch.".into());
        }
    }
    Ok(Catalogue { rules, holidays })
}

/// `uncertainty(code, detail)`; key order as produced by the TS object literal.
pub fn uncertainty(code: &str, detail: &str) -> Value {
    json!({ "code": code, "detail": detail, "evidenceIds": [], "blocking": true })
}
fn indeterminate(code: &str, detail: &str) -> Value {
    json!({ "kind": "indeterminate", "uncertainties": [uncertainty(code, detail)] })
}

/// `selectRule`: the legal gate. Returns the rule, or an `unverified_rule` uncertainty.
pub fn select_rule<'a>(input: &Value, catalogue: &'a [Value]) -> Result<&'a Value, Value> {
    let rule = catalogue.iter().find(|r| {
        r["id"] == input["ruleId"]
            && r["version"] == input["ruleVersion"]
            && r["jurisdiction"] == input["jurisdiction"]
    });
    match rule {
        Some(r)
            if r["status"] == "approved"
                && r["reviewedAt"].is_string()
                && r["reviewedBy"].as_array().is_some_and(|a| !a.is_empty()) =>
        {
            Ok(r)
        }
        _ => Err(uncertainty(
            "unverified_rule",
            "No legally approved profile is available for this jurisdiction and version.",
        )),
    }
}

fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or_default()
}
fn day_in_zone(instant: &str, zone: &str) -> Option<String> {
    let ts: Timestamp = instant.parse().ok()?;
    Some(ts.to_zoned(TimeZone::get(zone).ok()?).date().to_string())
}
fn year(day: Date) -> i64 {
    i64::from(day.year())
}
fn contains_num(list: &Value, n: i64) -> bool {
    list.as_array().is_some_and(|a| {
        a.iter()
            .any(|x| x.as_i64() == Some(n) || x.as_f64() == Some(n as f64))
    })
}
fn contains_str(list: &Value, d: &str) -> bool {
    list.as_array()
        .is_some_and(|a| a.iter().any(|x| x.as_str() == Some(d)))
}

/// `calculate(input, rule, holidays)`. `input` must already satisfy the zod `inputSchema`.
pub fn calculate(input: &Value, rule: &Value, holidays: &Value) -> Value {
    if input["uncertainties"]
        .as_array()
        .is_some_and(|u| !u.is_empty())
    {
        return json!({ "kind": "indeterminate", "uncertainties": input["uncertainties"] });
    }
    let delivery = &input["delivery"];
    if delivery.is_null() {
        return indeterminate("missing_delivery", "Proof of actual service is required.");
    }
    let zone = if s(input, "jurisdiction") == "cz" {
        "Europe/Prague"
    } else {
        "Europe/Bratislava"
    };
    if input
        .get("scenario")
        .is_some_and(|v| v.is_string() && v != "ordinary_actual_service")
    {
        return indeterminate(
            "unsupported_scenario",
            "This service/appeal scenario requires separate legal review.",
        );
    }
    if s(delivery, "timeZone") != zone
        || day_in_zone(s(delivery, "occurredAt"), zone).as_deref() != Some(s(delivery, "localDate"))
        || s(input, "ruleEffectiveOn") != s(delivery, "localDate")
    {
        return indeterminate(
            "conflicting_trigger",
            "Service instant, local date and rule selection date must agree.",
        );
    }
    if rule["id"] != input["ruleId"]
        || rule["version"] != input["ruleVersion"]
        || rule["jurisdiction"] != input["jurisdiction"]
        || holidays["jurisdiction"] != input["jurisdiction"]
        || holidays["id"] != rule["holidaySetId"]
        || holidays["hash"] != rule["holidaySetHash"]
    {
        return indeterminate(
            "rule_outside_coverage",
            "Rule and holiday catalogue binding do not match.",
        );
    }
    let effective = s(input, "ruleEffectiveOn");
    if effective < s(rule, "effectiveFrom")
        || (!rule["effectiveTo"].is_null() && effective > s(rule, "effectiveTo"))
    {
        return indeterminate(
            "rule_outside_coverage",
            "The rule is not effective on the recorded service date.",
        );
    }
    let incomplete = |e: &Value| s(e, "completeness") != "complete";
    if input["evidence"]
        .as_array()
        .is_some_and(|a| a.iter().any(incomplete))
        || incomplete(&delivery["evidence"])
    {
        return indeterminate("partial_extraction", "Evidence is incomplete.");
    }
    let count = rule["duration"]["count"].as_i64().unwrap_or(0);
    if input
        .get("statedDuration")
        .is_some_and(|d| !d.is_null() && d.as_i64() != Some(count))
    {
        return indeterminate(
            "conflicting_duration",
            "The document's duration differs from the selected rule.",
        );
    }
    let Ok(local) = parse_day(s(delivery, "localDate")) else {
        // dayDate throws ApiError(400) in TS; inputs passing zod never reach this.
        return indeterminate("conflicting_trigger", "Use a valid calendar date.");
    };
    let exclude = rule["excludeTriggerDay"].as_bool().unwrap_or(false);
    let mut due = add_days(local, count - if exclude { 0 } else { 1 });
    let (rid, rver, hid) = (s(rule, "id"), s(rule, "version"), s(holidays, "id"));
    let mut trace = vec![
        json!({ "operation": "count_days", "input": local.to_string(), "output": due.to_string(), "basis": format!("{rid}@{rver}: {count} days; trigger excluded={exclude}") }),
    ];
    let covered = |d: Date| {
        contains_num(&holidays["years"], year(d)) && contains_num(&rule["coveredYears"], year(d))
    };
    if !covered(local) || !covered(due) {
        return indeterminate(
            "rule_outside_coverage",
            "The holiday catalogue does not cover every relevant year.",
        );
    }
    if rule["finalDayAdjustment"] == "next_eligible_day" {
        let holiday = |d: Date| contains_str(&holidays["dates"], &d.to_string());
        let mut shifts = 0;
        while weekday(due) == 0 || weekday(due) == 6 || holiday(due) {
            if shifts >= 366 {
                return indeterminate(
                    "rule_outside_coverage",
                    "Holiday adjustment exceeds bounded coverage.",
                );
            }
            let before = due;
            due = add_days(due, 1);
            let basis = if holiday(before) {
                format!("{hid}: holiday")
            } else {
                format!("{rid}: weekend")
            };
            trace.push(json!({ "operation": "next_eligible_day", "input": before.to_string(), "output": due.to_string(), "basis": basis }));
            if !covered(due) {
                return indeterminate(
                    "rule_outside_coverage",
                    "Adjustment crosses outside the approved holiday year.",
                );
            }
            shifts += 1;
        }
    }
    json!({ "kind": "determinate", "dueDate": due.to_string(), "timeZone": zone, "trace": trace, "inputHash": legal_fingerprint(input), "ruleSetHash": rule["sha256"], "holidaySetHash": holidays["hash"] })
}
