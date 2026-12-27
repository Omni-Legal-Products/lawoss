//! Port of `apps/server/src/calendar/deadline-rules.test.ts` plus the recorded oracle fixtures.
use lawoss_deadlines::{calculate_deadline_json, deadline_skills, DeadlineError};
use serde_json::{json, Map, Value};

const ORACLES: &str =
    include_str!("../../../../../apps/server/src/calendar/fixtures/deadline-oracles.json");

fn merge(base: &Value, extra: Value) -> Value {
    let mut out: Map<String, Value> = base.as_object().unwrap().clone();
    for (k, v) in extra.as_object().unwrap() {
        if v.is_null() {
            out.remove(k);
        } else {
            out.insert(k.clone(), v.clone());
        }
    }
    Value::Object(out)
}
fn day(input: Value) -> String {
    match calculate_deadline_json(&input) {
        Ok(r) => r.deadline_day,
        Err(e) => panic!("{input} -> {e:?}"),
    }
}
fn de() -> Value {
    json!({ "rule": "de-zpo-period", "region": "NW", "duration": 1, "unit": "months", "source": "Confirmed service record and applicable period" })
}
fn ew() -> Value {
    json!({ "endIsEvent": false, "rule": "ew-cpr-clear-days", "filing": "service", "cutoffTime": "16:00", "source": "Confirmed event and applicable CPR period" })
}
fn us() -> Value {
    json!({ "triggerType": "service", "serviceMethod": "electronic", "rule": "us-frcp-6-days", "court": "SDNY", "courtCalendarConfirmed": true, "holidaySource": "Court holiday calendar checked", "timeZone": "America/New_York", "filing": "electronic", "source": "Confirmed trigger and FRCP period" })
}

#[test]
fn recorded_lto_and_portal_oracles() {
    let fixtures: Value = serde_json::from_str(ORACLES).unwrap();
    let cases = fixtures["cases"].as_array().unwrap();
    assert!(cases.len() >= 10);
    for case in cases {
        let actual = day(merge(
            &case["input"],
            json!({ "rule": "de-zpo-period", "source": "Synthetic comparison fixture" }),
        ));
        assert_eq!(actual, case["ltoDate"].as_str().unwrap(), "{case}");
        assert_eq!(actual, case["portalDate"].as_str().unwrap(), "{case}");
    }
}

#[test]
fn german_event_months() {
    for (t, e) in [
        ("2026-01-31", "2026-03-02"),
        ("2024-01-31", "2024-02-29"),
        ("2025-01-31", "2025-02-28"),
        ("2026-03-31", "2026-04-30"),
        ("2026-07-31", "2026-08-31"),
        ("2026-11-30", "2026-12-30"),
    ] {
        assert_eq!(day(merge(&de(), json!({ "triggerDate": t }))), e, "{t}");
    }
    assert_eq!(
        day(merge(
            &de(),
            json!({ "rule": "de-bgb-event", "appliesFinalDayAdjustment": true, "triggerDate": "2026-01-31" })
        )),
        "2026-03-02"
    );
}

#[test]
fn section_188_branches() {
    for (rule, t, e) in [
        ("de-bgb-event", "2026-07-01", "2026-08-01"),
        ("de-bgb-beginning", "2026-07-01", "2026-07-31"),
        ("de-bgb-event", "2024-01-29", "2024-02-29"),
        ("de-bgb-beginning", "2024-01-29", "2024-02-28"),
        ("de-bgb-event", "2025-01-31", "2025-02-28"),
        ("de-bgb-beginning", "2025-01-31", "2025-02-28"),
    ] {
        assert_eq!(
            day(merge(
                &de(),
                json!({ "rule": rule, "triggerDate": t, "appliesFinalDayAdjustment": false })
            )),
            e,
            "{rule} {t}"
        );
    }
}

#[test]
fn regional_holidays() {
    let cases = [
        ("BE", "2020-05-07", json!({}), "2020-05-11"),
        ("BE", "2025-05-07", json!({}), "2025-05-09"),
        ("BE", "2028-06-16", json!({}), "2028-06-19"),
        ("NW", "2025-06-18", json!({}), "2025-06-20"),
        (
            "SN",
            "2025-06-18",
            json!({ "localCorpusChristi": false }),
            "2025-06-19",
        ),
        (
            "SN",
            "2025-06-18",
            json!({ "localCorpusChristi": true }),
            "2025-06-20",
        ),
        ("TH", "2024-09-19", json!({}), "2024-09-23"),
        ("BE", "2024-03-07", json!({}), "2024-03-11"),
        ("NW", "2024-03-07", json!({}), "2024-03-08"),
        ("MV", "2021-03-07", json!({}), "2021-03-08"),
        ("MV", "2024-03-07", json!({}), "2024-03-11"),
        ("SN", "2025-11-18", json!({}), "2025-11-20"),
        (
            "BY",
            "2025-08-07",
            json!({ "municipality": "Augsburg" }),
            "2025-08-11",
        ),
        (
            "BY",
            "2025-08-07",
            json!({ "municipality": "München" }),
            "2025-08-08",
        ),
        (
            "BY",
            "2025-08-14",
            json!({ "municipality": "München", "catholicMunicipality": true }),
            "2025-08-18",
        ),
        (
            "BY",
            "2025-08-14",
            json!({ "municipality": "Nürnberg", "catholicMunicipality": false }),
            "2025-08-15",
        ),
    ];
    for (region, t, facts, e) in cases {
        let input = merge(
            &merge(
                &de(),
                json!({ "duration": 1, "unit": "days", "region": region, "triggerDate": t }),
            ),
            facts,
        );
        assert_eq!(day(input), e, "{region} {t}");
    }
}

#[test]
fn easter_chain_every_land() {
    for region in [
        "BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH",
        "TH",
    ] {
        assert_eq!(
            day(merge(
                &de(),
                json!({ "region": region, "unit": "days", "triggerDate": "2026-04-02" })
            )),
            "2026-04-07",
            "{region}"
        );
    }
}

#[test]
fn appeal_and_extension() {
    let facts = merge(
        &de(),
        json!({ "triggerDate": "2026-02-10", "pronouncementDate": "2026-01-10", "judgmentComplete": true }),
    );
    assert_eq!(
        day(merge(&facts, json!({ "rule": "de-zpo-517" }))),
        "2026-03-10"
    );
    assert_eq!(
        day(merge(
            &facts,
            json!({ "rule": "de-zpo-520", "extensionGrantedDate": "2026-05-11", "extensionSource": "Court order granting extension to 11 May" })
        )),
        "2026-05-11"
    );
}

#[test]
fn cpr_clear_days() {
    for (t, d, dir, e) in [
        ("2023-10-20", 3, "before", "2023-10-16"),
        ("2025-10-20", 3, "before", "2025-10-14"),
        ("2026-10-02", 14, "after", "2026-10-16"),
        ("2026-04-01", 3, "after", "2026-04-08"),
        ("2022-06-01", 2, "after", "2022-06-07"),
        ("2023-05-05", 1, "after", "2023-05-09"),
    ] {
        assert_eq!(
            day(merge(
                &ew(),
                json!({ "triggerDate": t, "duration": d, "direction": dir })
            )),
            e,
            "{t}"
        );
    }
    assert_eq!(
        day(merge(
            &ew(),
            json!({ "triggerDate": "2026-10-01", "duration": 28, "endIsEvent": true })
        )),
        "2026-10-30"
    );
    let closed = merge(
        &ew(),
        json!({ "triggerDate": "2026-09-01", "duration": 1, "courtClosedDates": ["2026-09-02"], "holidaySource": "Court notice" }),
    );
    assert_eq!(day(closed.clone()), "2026-09-02");
    assert_eq!(
        day(merge(&closed, json!({ "filing": "court-office" }))),
        "2026-09-03"
    );
}

#[test]
fn frcp_6() {
    for (t, d, dir, m, e) in [
        ("2026-07-02", 1, "after", "electronic", "2026-07-06"),
        ("2026-07-01", 1, "after", "mail", "2026-07-06"),
        ("2026-07-01", 1, "after", "electronic", "2026-07-02"),
        ("2026-07-05", 2, "before", "personal", "2026-07-02"),
        ("2026-06-18", 1, "after", "personal", "2026-06-22"),
        ("2020-06-18", 1, "after", "personal", "2020-06-19"),
    ] {
        assert_eq!(
            day(merge(
                &us(),
                json!({ "triggerDate": t, "duration": d, "direction": dir, "serviceMethod": m })
            )),
            e,
            "{t} {m}"
        );
    }
    let facts = merge(
        &us(),
        json!({ "duration": 1, "stateHolidays": ["2026-02-12"] }),
    );
    assert_eq!(
        day(merge(&facts, json!({ "triggerDate": "2026-02-11" }))),
        "2026-02-13"
    );
    assert_eq!(
        day(merge(
            &facts,
            json!({ "triggerDate": "2026-02-13", "direction": "before" })
        )),
        "2026-02-12"
    );
    let r = calculate_deadline_json(&merge(
        &us(),
        json!({ "triggerDate": "2026-07-01", "duration": 1 }),
    ))
    .unwrap();
    assert_eq!(r.cutoff, "2026-07-03T04:00:00.000Z");
    assert_eq!(deadline_skills().len(), 3);
}

#[test]
fn trace_and_echo_match_typescript_shape() {
    let r = calculate_deadline_json(&merge(&de(), json!({ "triggerDate": "2026-01-31" }))).unwrap();
    assert_eq!(
        r.trace,
        [
            "Start on 2026-02-01, excluding the event day (§187(1)).",
            "1 months from 2026-01-31; nominal end 2026-02-28 (§188).",
            "2026-02-28 is not a working day; advance one day.",
            "2026-03-01 is not a working day; advance one day.",
            "Weekend and statutory-holiday check passed for 2026-03-02 (NW).",
            "End of day 2026-03-02 (Europe/Berlin); exclusive boundary at midnight on 2026-03-03.",
        ]
    );
    assert_eq!(r.cutoff, "2026-03-02T23:00:00.000Z");
    let echoed = serde_json::to_value(&r).unwrap();
    assert_eq!(echoed["input"]["duration"], json!(1));
    assert_eq!(echoed["input"]["direction"], json!("after"));
    assert_eq!(echoed["deadlineDay"], json!("2026-03-02"));
}

#[test]
fn refusals() {
    let cases = [
        merge(
            &de(),
            json!({ "rule": "de-ao-122", "triggerDate": "2026-01-01" }),
        ),
        merge(&de(), json!({ "triggerDate": "2036-01-01" })),
        merge(
            &de(),
            json!({ "triggerDate": "2026-01-01", "region": null }),
        ),
        merge(
            &de(),
            json!({ "triggerDate": "2025-08-07", "unit": "days", "region": "BY" }),
        ),
        merge(
            &de(),
            json!({ "triggerDate": "2025-08-14", "unit": "days", "region": "BY", "municipality": "München" }),
        ),
        merge(
            &de(),
            json!({ "rule": "de-bgb-event", "triggerDate": "2026-01-01" }),
        ),
        merge(
            &de(),
            json!({ "triggerDate": "2026-01-01", "specialRuleOrOrder": true }),
        ),
        merge(
            &de(),
            json!({ "rule": "de-zpo-517", "triggerDate": "2026-07-01", "pronouncementDate": "2026-01-01", "judgmentComplete": true }),
        ),
        merge(
            &de(),
            json!({ "rule": "de-zpo-517", "triggerDate": "2026-02-01", "pronouncementDate": "2026-01-01", "judgmentComplete": true, "supplementaryJudgment": true }),
        ),
        merge(
            &ew(),
            json!({ "triggerDate": "2026-01-01", "duration": 3, "filing": "electronic" }),
        ),
        merge(
            &ew(),
            json!({ "triggerDate": "2026-01-01", "duration": 3, "cutoffTime": null }),
        ),
        merge(
            &us(),
            json!({ "triggerDate": "2026-01-01", "duration": 3, "courtCalendarConfirmed": false }),
        ),
        merge(
            &us(),
            json!({ "triggerDate": "2026-01-01", "duration": 3, "unit": "weeks" }),
        ),
        merge(
            &us(),
            json!({ "triggerDate": "2026-01-01", "duration": 3, "courtClosedDates": ["2026-01-05"] }),
        ),
    ];
    for (i, input) in cases.iter().enumerate() {
        assert!(
            calculate_deadline_json(input).is_err(),
            "case {i} should be refused: {input}"
        );
    }
}

#[test]
fn strict_schema() {
    let unknown = merge(&de(), json!({ "triggerDate": "2026-01-01", "surprise": 1 }));
    assert!(matches!(
        calculate_deadline_json(&unknown),
        Err(DeadlineError::InvalidInput(_))
    ));
    for bad in [
        json!({ "triggerDate": "2026-02-30" }),
        json!({ "triggerDate": "2026-01-01", "duration": 1.5 }),
        json!({ "triggerDate": "2026-01-01", "cutoffTime": "24:00" }),
        json!({ "triggerDate": "2026-01-01", "source": "" }),
    ] {
        assert!(
            matches!(
                calculate_deadline_json(&merge(&de(), bad.clone())),
                Err(DeadlineError::InvalidInput(_))
            ),
            "{bad}"
        );
    }
}
