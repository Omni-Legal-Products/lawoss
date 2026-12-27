//! The bundled CZ/SK catalogue verifies with the same checksums as rules.ts, and the gate holds.
use lawoss_deadlines_czsk::{calculate, proposed_catalogue, select_rule};
use serde_json::json;

fn input(j: &str, day: &str, rule: &serde_json::Value) -> serde_json::Value {
    let quote = format!("Service proof 1 day {day} synthetic-recipient");
    let ev = json!({ "sourceLineageId": "0".repeat(64), "documentId": "decision", "originalId": "decision", "relativePath": "source.txt", "sha256": "1".repeat(64), "parentChainHashes": [], "locator": { "locatorId": "appeal", "page": null, "start": 0, "end": quote.len(), "quote": quote, "quoteHash": "2".repeat(64), "preparationHash": null }, "retrievedAt": "2026-10-17T12:00:00Z", "completeness": "complete" });
    let zone = if j == "cz" {
        "Europe/Prague"
    } else {
        "Europe/Bratislava"
    };
    json!({ "jurisdiction": j, "ruleId": rule["id"], "ruleVersion": rule["version"], "ruleEffectiveOn": day, "delivery": { "kind": "actual_service", "evidence": ev, "occurredAt": format!("{day}T12:00:00+02:00"), "localDate": day, "timeZone": zone, "recipientRef": "synthetic-recipient", "documentIdentity": "decision", "method": "datová schránka" }, "evidence": [ev], "uncertainties": [] })
}

#[test]
fn checksums_verify_and_gate_refuses_unreviewed_profiles() {
    let cat = proposed_catalogue().expect("checksums as in rules.ts");
    for rule in &cat.rules {
        assert_eq!(rule["status"], "synthetic_only");
        let j = rule["jurisdiction"].as_str().unwrap();
        let err = select_rule(&input(j, "2026-10-13", rule), &cat.rules).unwrap_err();
        assert_eq!(err["code"], "unverified_rule");
    }
}

#[test]
fn oct13_oracle_cz_holiday_vs_sk_working_day() {
    // compute.test.ts: 15 days from 13 Oct 2026 → CZ 28 Oct is a holiday (→ 29 Oct), SK 28 Oct is a working day.
    let cat = proposed_catalogue().unwrap();
    for (j, expected) in [("cz", "2026-10-29"), ("sk", "2026-10-28")] {
        let rule = cat.rules.iter().find(|r| r["jurisdiction"] == j).unwrap();
        let holidays = cat
            .holidays
            .iter()
            .find(|h| h["jurisdiction"] == j)
            .unwrap();
        let result = calculate(&input(j, "2026-10-13", rule), rule, holidays);
        assert_eq!(result["kind"], "determinate", "{result}");
        assert_eq!(result["dueDate"], expected);
    }
}
