//! Deadline rule engine.
//!
//! Faithful port of `apps/server/src/calendar/deadline-rules.ts` (rule version
//! [`DEADLINE_RULE_VERSION`]). The TypeScript implementation remains the oracle until the
//! parity harness described in `docs/rust/PLAN.md` signs this port off. Keep trace strings
//! byte-identical to the TS version.

use jiff::civil::{Date, Time};
use lawoss_dates::{
    add_days, easter, last_weekday, nth_weekday, parse_day, weekday, zone_valid, zoned_instant,
    DateError,
};
use serde::{Deserialize, Serialize};

pub const DEADLINE_RULE_VERSION: &str = "2026.10.04.1";

const DE_SOURCE: &str = "https://www.gesetze-im-internet.de/";

#[derive(Debug, Clone, Serialize)]
pub struct DeadlineSkill {
    pub name: &'static str,
    pub jurisdiction: &'static str,
    pub rules: &'static [&'static str],
    #[serde(rename = "timeZone")]
    pub time_zone: Option<&'static str>,
    pub sources: Vec<String>,
}

pub fn deadline_skills() -> Vec<DeadlineSkill> {
    let de = |p: &str| format!("{DE_SOURCE}{p}");
    vec![
        DeadlineSkill {
            name: "de-civil-deadlines",
            jurisdiction: "DE",
            rules: &["de-zpo-period", "de-bgb-event", "de-bgb-beginning", "de-zpo-517", "de-zpo-520"],
            time_zone: Some("Europe/Berlin"),
            sources: vec![
                de("bgb/__187.html"),
                de("bgb/__188.html"),
                de("bgb/__193.html"),
                de("zpo/__222.html"),
                de("zpo/__517.html"),
                de("zpo/__520.html"),
                "https://www.gesetze-bayern.de/Content/Document/BayFTG/true".into(),
                "https://gesetze.berlin.de/bsbe/document/jlr-FeiertGBEV9P1".into(),
            ],
        },
        DeadlineSkill {
            name: "ew-civil-deadlines",
            jurisdiction: "GB-EW",
            rules: &["ew-cpr-clear-days"],
            time_zone: Some("Europe/London"),
            sources: vec![
                "https://www.justice.gov.uk/courts/procedure-rules/civil/rules/part02".into(),
                "https://www.legislation.gov.uk/uksi/2025/893/pdfs/uksi_20250893_en.pdf".into(),
                "https://www.gov.uk/bank-holidays".into(),
            ],
        },
        DeadlineSkill {
            name: "us-federal-civil-deadlines",
            jurisdiction: "US-FED",
            rules: &["us-frcp-6-days"],
            time_zone: None,
            sources: vec![
                "https://www.uscourts.gov/sites/default/files/document/federal-rules-of-civil-procedure.pdf".into(),
                "https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/".into(),
            ],
        },
    ]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Unit {
    Days,
    Weeks,
    Months,
    Years,
}
impl Unit {
    fn as_str(self) -> &'static str {
        match self {
            Unit::Days => "days",
            Unit::Weeks => "weeks",
            Unit::Months => "months",
            Unit::Years => "years",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Direction {
    #[default]
    After,
    Before,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Filing {
    Electronic,
    CourtOffice,
    Service,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum TriggerType {
    Event,
    Service,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ServiceMethod {
    Electronic,
    Personal,
    Mail,
    Clerk,
    ConsentedOther,
}

/// Input contract; mirrors the zod `DeadlineInputSchema` (strict object, same defaults).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeadlineInput {
    pub rule: String,
    pub trigger_date: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        serialize_with = "integer_duration"
    )]
    pub duration: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<Unit>,
    #[serde(default)]
    pub direction: Direction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub region: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub municipality: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub catholic_municipality: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_corpus_christi: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub applies_final_day_adjustment: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pronouncement_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub judgment_complete: Option<bool>,
    #[serde(default)]
    pub supplementary_judgment: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_granted_date: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filing: Option<Filing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cutoff_time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trigger_type: Option<TriggerType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end_is_event: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub service_method: Option<ServiceMethod>,
    #[serde(default)]
    pub additional_holidays: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub holiday_source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub court: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub court_calendar_confirmed: Option<bool>,
    #[serde(default)]
    pub state_holidays: Vec<String>,
    #[serde(default)]
    pub court_closed_dates: Vec<String>,
    #[serde(default)]
    pub special_rule_or_order: bool,
    pub source: String,
}

/// JSON numbers are untyped in TS; echo validated whole durations as integers (`1`, not `1.0`).
fn integer_duration<S: serde::Serializer>(value: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match value {
        Some(v) if v.fract() == 0.0 => s.serialize_i64(*v as i64),
        Some(v) => s.serialize_f64(*v),
        None => s.serialize_none(),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadlineResult {
    pub skill: String,
    pub version: String,
    pub rule: String,
    pub input: DeadlineInput,
    pub deadline_day: String,
    pub cutoff: String,
    pub time_zone: String,
    pub trace: Vec<String>,
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefusalCode {
    MissingInputs,
    UnsupportedRule,
    UnsupportedScenario,
    OutsideCoverage,
}

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum DeadlineError {
    /// Schema validation failure (zod would throw a ZodError).
    #[error("invalid input: {0}")]
    InvalidInput(String),
    /// HTTP 422 refusals (`ApiError(422, code, text)` in TS).
    #[error("{message}")]
    Refused { code: RefusalCode, message: String },
    /// HTTP 400 date/zone errors from `dates.ts`.
    #[error(transparent)]
    Date(#[from] DateError),
}

type R<T> = Result<T, DeadlineError>;

fn refuse<T>(code: RefusalCode, text: &str) -> R<T> {
    Err(DeadlineError::Refused {
        code,
        message: text.to_owned(),
    })
}
fn required<T: Clone>(value: &Option<T>, name: &str) -> R<T> {
    match value {
        Some(v) => Ok(v.clone()),
        None => refuse(
            RefusalCode::MissingInputs,
            &format!("Provide {name} from the user or source evidence."),
        ),
    }
}

/// Parsed, validated view of the input with real dates.
struct Facts {
    input: DeadlineInput,
    trigger: Date,
    pronouncement: Option<Date>,
    extension: Option<Date>,
    additional: Vec<Date>,
    state: Vec<Date>,
    closed: Vec<Date>,
    cutoff: Option<Time>,
}

fn invalid<T>(text: impl Into<String>) -> R<T> {
    Err(DeadlineError::InvalidInput(text.into()))
}
fn max_len(field: &str, value: &Option<String>, max: usize) -> R<()> {
    match value {
        Some(v) if v.chars().count() > max => {
            invalid(format!("{field} is longer than {max} characters"))
        }
        _ => Ok(()),
    }
}
fn iso(field: &str, text: &str) -> R<Date> {
    parse_day(text).or_else(|_| invalid(format!("{field} must be an ISO date")))
}
fn iso_list(field: &str, list: &[String]) -> R<Vec<Date>> {
    if list.len() > 1000 {
        return invalid(format!("{field} has more than 1000 entries"));
    }
    list.iter().map(|d| iso(field, d)).collect()
}
fn cutoff_time(text: &str) -> Option<Time> {
    let b = text.as_bytes();
    if b.len() != 5
        || b[2] != b':'
        || !b
            .iter()
            .enumerate()
            .all(|(i, c)| i == 2 || c.is_ascii_digit())
    {
        return None;
    }
    let (h, m): (i8, i8) = (text[0..2].parse().ok()?, text[3..5].parse().ok()?);
    (h <= 23 && m <= 59)
        .then(|| Time::new(h, m, 0, 0).ok())
        .flatten()
}

fn validate(input: DeadlineInput) -> R<Facts> {
    if input.rule.is_empty() {
        return invalid("rule must not be empty");
    }
    if let Some(d) = input.duration {
        if d.fract() != 0.0 || !(1.0..=3650.0).contains(&d) {
            return invalid("duration must be an integer between 1 and 3650");
        }
    }
    max_len("timeZone", &input.time_zone, 100)?;
    max_len("region", &input.region, 100)?;
    max_len("municipality", &input.municipality, 200)?;
    max_len("extensionSource", &input.extension_source, 4000)?;
    max_len("holidaySource", &input.holiday_source, 4000)?;
    max_len("court", &input.court, 255)?;
    let n = input.source.chars().count();
    if n == 0 || n > 4000 {
        return invalid("source must have 1–4000 characters");
    }
    let cutoff = match &input.cutoff_time {
        Some(t) => Some(
            cutoff_time(t)
                .ok_or_else(|| DeadlineError::InvalidInput("cutoffTime must be HH:MM".into()))?,
        ),
        None => None,
    };
    Ok(Facts {
        trigger: iso("triggerDate", &input.trigger_date)?,
        pronouncement: input
            .pronouncement_date
            .as_deref()
            .map(|d| iso("pronouncementDate", d))
            .transpose()?,
        extension: input
            .extension_granted_date
            .as_deref()
            .map(|d| iso("extensionGrantedDate", d))
            .transpose()?,
        additional: iso_list("additionalHolidays", &input.additional_holidays)?,
        state: iso_list("stateHolidays", &input.state_holidays)?,
        closed: iso_list("courtClosedDates", &input.court_closed_dates)?,
        cutoff,
        input,
    })
}

fn year_checked(day: Date) -> R<i16> {
    let year = day.year();
    if !(2020..=2035).contains(&year) {
        return refuse(
            RefusalCode::OutsideCoverage,
            "The installed holiday rules cover 2020–2035 only.",
        );
    }
    Ok(year)
}

const DE_REGIONS: [&str; 16] = [
    "BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH", "TH",
];

fn md(day: Date) -> (i8, i8) {
    (day.month(), day.day())
}

fn de_holiday(day: Date, f: &Facts) -> R<bool> {
    let input = &f.input;
    let year = year_checked(day)?;
    let region = required(&input.region, "the German Bundesland code")?;
    let region = region.as_str();
    let md = md(day);
    let e = easter(year);
    if !DE_REGIONS.contains(&region) {
        return refuse(RefusalCode::OutsideCoverage, "Unknown German Bundesland.");
    }
    let is = |r: &[&str]| r.contains(&region);
    if [(1, 1), (5, 1), (10, 3), (12, 25), (12, 26)].contains(&md)
        || [-2, 1, 39, 50].iter().any(|n| add_days(e, *n) == day)
    {
        return Ok(true);
    }
    if md == (1, 6) && is(&["BW", "BY", "ST"]) {
        return Ok(true);
    }
    if region == "BE"
        && [(2020, 5, 8), (2025, 5, 8), (2028, 6, 17)]
            .iter()
            .any(|&(y, m, d)| day == jiff::civil::date(y, m, d))
    {
        return Ok(true);
    }
    if md == (3, 8) && (region == "BE" || (region == "MV" && year >= 2023)) {
        return Ok(true);
    }
    if day == add_days(e, 60) {
        if is(&["BW", "BY", "HE", "NW", "RP", "SL"]) {
            return Ok(true);
        }
        if is(&["SN", "TH"]) {
            return required(
                &input.local_corpus_christi,
                "whether Corpus Christi is a statutory holiday at this municipality",
            );
        }
    }
    if region == "BY" && md == (8, 8) {
        let municipality = required(&input.municipality, "the court/receiving municipality")?;
        return Ok(municipality.trim().to_lowercase() == "augsburg");
    }
    if md == (8, 15) {
        if region == "SL" {
            return Ok(true);
        }
        if region == "BY" {
            required(&input.municipality, "the municipality")?;
            return required(
                &input.catholic_municipality,
                "the official Assumption Day municipality classification for this year",
            );
        }
    }
    if md == (9, 20) && region == "TH" {
        return Ok(true);
    }
    if md == (10, 31) && is(&["BB", "HB", "HH", "MV", "NI", "SN", "ST", "SH", "TH"]) {
        return Ok(true);
    }
    if md == (11, 1) && is(&["BW", "BY", "NW", "RP", "SL"]) {
        return Ok(true);
    }
    if region == "SN" {
        let mut repentance = jiff::civil::date(year, 11, 22);
        while weekday(repentance) != 3 {
            repentance = add_days(repentance, -1);
        }
        if day == repentance {
            return Ok(true);
        }
    }
    Ok(false)
}

fn observed(day: Date) -> Date {
    match weekday(day) {
        6 => add_days(day, -1),
        0 => add_days(day, 1),
        _ => day,
    }
}

fn uk_holidays(year: i16) -> Vec<Date> {
    let d = |m, dd| jiff::civil::date(year, m, dd);
    let e = easter(year);
    let mut dates = vec![
        d(1, 1),
        add_days(e, -2),
        add_days(e, 1),
        nth_weekday(year, 5, 1, 1),
        last_weekday(year, 5, 1),
        last_weekday(year, 8, 1),
        d(12, 25),
        d(12, 26),
    ];
    for (m, dd) in [(1, 1), (12, 25), (12, 26)] {
        let date = d(m, dd);
        if ![0, 6].contains(&weekday(date)) {
            continue;
        }
        let mut substitute = add_days(date, 1);
        while [0, 6].contains(&weekday(substitute)) || dates.contains(&substitute) {
            substitute = add_days(substitute, 1);
        }
        dates.push(substitute);
    }
    if year == 2020 {
        let early_may = nth_weekday(year, 5, 1, 1);
        dates.retain(|x| *x != early_may);
        dates.push(d(5, 8));
    }
    if year == 2022 {
        let spring = last_weekday(year, 5, 1);
        dates.retain(|x| *x != spring);
        dates.extend([d(6, 2), d(6, 3), d(9, 19)]);
    }
    if year == 2023 {
        dates.push(d(5, 8));
    }
    dates
}

fn us_holidays(year: i16) -> Vec<Date> {
    let mut dates = vec![
        nth_weekday(year, 1, 1, 3),
        nth_weekday(year, 2, 1, 3),
        last_weekday(year, 5, 1),
        nth_weekday(year, 9, 1, 1),
        nth_weekday(year, 10, 1, 2),
        nth_weekday(year, 11, 4, 4),
    ];
    let mut fixed = vec![(1, 1), (7, 4), (11, 11), (12, 25)];
    if year >= 2021 {
        fixed.push((6, 19));
    }
    for (m, d) in fixed {
        let day = jiff::civil::date(year, m, d);
        dates.push(day);
        dates.push(observed(day));
    }
    dates.push(observed(jiff::civil::date(year + 1, 1, 1)));
    dates
}

fn nonworking(day: Date, f: &Facts, jurisdiction: &str) -> R<bool> {
    let year = year_checked(day)?;
    if [0, 6].contains(&weekday(day)) || f.additional.contains(&day) {
        return Ok(true);
    }
    if jurisdiction == "US-FED"
        && (f.closed.contains(&day)
            || (f.input.direction == Direction::After && f.state.contains(&day)))
    {
        return Ok(true);
    }
    Ok(match jurisdiction {
        "DE" => de_holiday(day, f)?,
        "GB-EW" => uk_holidays(year).contains(&day),
        _ => us_holidays(year).contains(&day),
    })
}

/// §188 applies distinct branches; a missing corresponding day ends on month end.
fn period_end(trigger: Date, count: i64, unit: Unit, beginning: bool) -> Date {
    if matches!(unit, Unit::Days | Unit::Weeks) {
        let mult = if unit == Unit::Weeks { 7 } else { 1 };
        return add_days(trigger, count * mult - i64::from(beginning));
    }
    let months = count * if unit == Unit::Years { 12 } else { 1 };
    let total = i64::from(trigger.year()) * 12 + i64::from(trigger.month() - 1) + months;
    let first = jiff::civil::date(
        total.div_euclid(12) as i16,
        (total.rem_euclid(12) + 1) as i8,
        1,
    );
    let last = first.last_of_month();
    if trigger.day() > last.day() {
        return last;
    }
    let target = jiff::civil::date(first.year(), first.month(), trigger.day());
    if beginning {
        add_days(target, -1)
    } else {
        target
    }
}

/// Parse JSON (as received over HTTP) and calculate.
pub fn calculate_deadline_json(raw: &serde_json::Value) -> R<DeadlineResult> {
    let input: DeadlineInput = serde_json::from_value(raw.clone())
        .map_err(|e| DeadlineError::InvalidInput(e.to_string()))?;
    calculate_deadline(input)
}

pub fn calculate_deadline(input: DeadlineInput) -> R<DeadlineResult> {
    use RefusalCode::*;
    let f = validate(input)?;
    let input = &f.input;
    let skills = deadline_skills();
    let Some(skill) = skills
        .iter()
        .find(|s| s.rules.contains(&input.rule.as_str()))
    else {
        return refuse(
            UnsupportedRule,
            "No installed calculation rule supports this deadline.",
        );
    };
    year_checked(f.trigger)?;
    if input.special_rule_or_order {
        return refuse(
            UnsupportedScenario,
            "A special rule or court order needs a separately supported calculation profile.",
        );
    }
    if !f.additional.is_empty() || !f.state.is_empty() || !f.closed.is_empty() {
        required(
            &input.holiday_source,
            "the official holiday/court-closure source",
        )?;
    }
    let zone = match skill.time_zone {
        Some(z) => z.to_owned(),
        None => required(&input.time_zone, "the court's IANA time zone")?,
    };
    if let (Some(skill_zone), Some(given)) = (skill.time_zone, &input.time_zone) {
        if given != skill_zone {
            return refuse(
                UnsupportedScenario,
                "This skill requires its jurisdiction time zone.",
            );
        }
    }
    if !zone_valid(&zone) {
        return refuse(MissingInputs, "Provide a valid court time zone.");
    }
    let mut trace: Vec<String> = Vec::new();
    let jurisdiction = skill.jurisdiction;
    let direction: i64 = if input.direction == Direction::Before {
        -1
    } else {
        1
    };
    let direction_text = if input.direction == Direction::Before {
        "before"
    } else {
        "after"
    };
    let mut end: Date;

    if jurisdiction == "DE" {
        if direction < 0 {
            return refuse(
                UnsupportedScenario,
                "These German profiles support periods running after the trigger only.",
            );
        }
        required(
            &input.region,
            "the relevant receiving court/location's Bundesland",
        )?;
        if !f.closed.is_empty() {
            return refuse(UnsupportedScenario, "Court closures do not automatically extend a German procedural deadline; this requires a separately reviewed rule.");
        }
        let appeal = input.rule == "de-zpo-517" || input.rule == "de-zpo-520";
        let mut count = input.duration.unwrap_or(1.0) as i64;
        let mut unit = input.unit.unwrap_or(Unit::Months);
        let mut trigger = f.trigger;
        if !appeal {
            count = required(&input.duration, "the established period duration")? as i64;
            unit = required(&input.unit, "the period unit")?;
        }
        if appeal {
            if input.judgment_complete != Some(true) || input.supplementary_judgment {
                return refuse(
                    UnsupportedScenario,
                    "This profile requires a complete judgment without a supplementary judgment.",
                );
            }
            let pronounced = match f.pronouncement {
                Some(p) => p,
                None => return refuse(
                    MissingInputs,
                    "Provide the judgment's pronouncement date from the user or source evidence.",
                ),
            };
            let latest = period_end(pronounced, 5, Unit::Months, false);
            if f.trigger < pronounced || f.trigger >= latest {
                return refuse(UnsupportedScenario, "Service outside the ordinary five-month window requires a separately reviewed latest-commencement profile.");
            }
            trigger = f.trigger;
            count = if input.rule == "de-zpo-517" { 1 } else { 2 };
            unit = Unit::Months;
            trace.push(format!("Complete judgment served {}; latest commencement {latest}; governing trigger {trigger}.", f.trigger));
        }
        let beginning = input.rule == "de-bgb-beginning";
        end = period_end(trigger, count, unit, beginning);
        trace.push(if beginning {
            format!("Start on {trigger}, including the beginning day (§187(2)).")
        } else {
            format!(
                "Start on {}, excluding the event day (§187(1)).",
                add_days(trigger, 1)
            )
        });
        trace.push(format!(
            "{count} {} from {trigger}; nominal end {end} (§188).",
            unit.as_str()
        ));
        if let Some(extension) = f.extension {
            let Some(source) = input
                .extension_source
                .as_deref()
                .filter(|_| input.rule == "de-zpo-520")
            else {
                return refuse(UnsupportedScenario, "Only a documented granted §520 extension with an explicit end date is supported.");
            };
            if source.is_empty() {
                return refuse(UnsupportedScenario, "Only a documented granted §520 extension with an explicit end date is supported.");
            }
            if extension < end {
                return refuse(
                    UnsupportedScenario,
                    "The stated extension date precedes the ordinary period end.",
                );
            }
            end = extension;
            trace.push(format!(
                "Use the explicit date granted by the court: {end}; source: {source}."
            ));
        }
        let adjust = input.rule.starts_with("de-zpo-")
            || required(
                &input.applies_final_day_adjustment,
                "whether §193 applies to this BGB period",
            )?;
        if adjust {
            while nonworking(end, &f, jurisdiction)? {
                trace.push(format!("{end} is not a working day; advance one day."));
                end = add_days(end, 1);
            }
            let municipality = match input.municipality.as_deref() {
                Some(m) if !m.is_empty() => format!(", {m}"),
                _ => String::new(),
            };
            trace.push(format!(
                "Weekend and statutory-holiday check passed for {end} ({}{municipality}).",
                input.region.as_deref().unwrap_or("undefined")
            ));
        } else {
            trace.push("No final-day adjustment applies, as specified in the inputs.".into());
        }
    } else {
        if input.unit.is_some_and(|u| u != Unit::Days) {
            return refuse(
                UnsupportedScenario,
                "This installed profile supports days only.",
            );
        }
        let count = required(&input.duration, "the established number of days")? as i64;
        if jurisdiction == "US-FED" {
            required(&input.court, "the district court")?;
            if !f.closed.is_empty() && input.filing != Some(Filing::CourtOffice) {
                return refuse(UnsupportedScenario, "A court-office closure does not establish electronic filing-system inaccessibility or extend service. This scenario needs a separately reviewed profile.");
            }
            let trigger_type = required(
                &input.trigger_type,
                "whether the period runs after service or another event",
            )?;
            if trigger_type == TriggerType::Service {
                required(&input.service_method, "the confirmed service method")?;
            }
            if trigger_type == TriggerType::Event && input.service_method.is_some() {
                return refuse(
                    UnsupportedScenario,
                    "Service additions cannot be applied to a period triggered by another event.",
                );
            }
            if input.court_calendar_confirmed != Some(true)
                || input.holiday_source.as_deref().is_none_or(str::is_empty)
            {
                return refuse(MissingInputs, "Confirm the court/state holiday and closure calendar and supply its source; federal holidays alone are insufficient.");
            }
        }
        let clear = jurisdiction == "GB-EW" && count <= 5;
        end = f.trigger;
        let mut remaining = count;
        while remaining > 0 {
            end = add_days(end, direction);
            if clear && nonworking(end, &f, jurisdiction)? {
                continue;
            }
            remaining -= 1;
        }
        if jurisdiction == "GB-EW" {
            if direction < 0 {
                end = add_days(end, -1);
            } else if required(
                &input.end_is_event,
                "whether the end is defined by an event (CPR 2.8(3))",
            )? {
                end = add_days(end, 1);
            }
        }
        trace.push(format!(
            "Exclude the trigger day; count {count} {} days {direction_text}; nominal end {end}.",
            if clear { "working clear" } else { "calendar" }
        ));
        if jurisdiction == "US-FED" || input.filing == Some(Filing::CourtOffice) {
            let roll = if jurisdiction == "GB-EW" {
                1
            } else {
                direction
            };
            while nonworking(end, &f, jurisdiction)?
                || (jurisdiction == "GB-EW" && f.closed.contains(&end))
            {
                trace.push(format!("{end} is nonworking; continue to an open day."));
                end = add_days(end, roll);
            }
        }
        if jurisdiction == "GB-EW"
            && input.filing == Some(Filing::Service)
            && nonworking(end, &f, jurisdiction)?
        {
            return refuse(UnsupportedScenario, "Service on a nonworking day needs a supported deemed-service profile; enter a confirmed date manually.");
        }
        if jurisdiction == "US-FED"
            && matches!(
                input.service_method,
                Some(ServiceMethod::Mail | ServiceMethod::Clerk | ServiceMethod::ConsentedOther)
            )
        {
            if direction < 0 {
                return refuse(UnsupportedScenario, "Rule 6(d) service additions are supported only for periods running after service.");
            }
            end = add_days(end, 3);
            trace.push("Add three days after ordinary expiration for the specified Rule 6(d) service method.".into());
            while nonworking(end, &f, jurisdiction)? {
                trace.push(format!(
                    "{end} after the service addition is nonworking; advance one day."
                ));
                end = add_days(end, 1);
            }
        }
        let Some(filing) = input.filing else {
            return refuse(
                MissingInputs,
                "Specify electronic filing, court-office filing, or service.",
            );
        };
        if filing != Filing::Electronic {
            required(
                &input.cutoff_time,
                "the established filing/service cutoff time",
            )?;
        }
        if jurisdiction == "GB-EW" && filing == Filing::Electronic {
            return refuse(UnsupportedScenario, "Electronic CPR filings require a specific PD5C/court-system profile; this clear-day skill does not guess that cutoff.");
        }
    }
    year_checked(end)?;
    let (cutoff, note) = match (&input.cutoff_time, f.cutoff) {
        (Some(text), Some(time)) => (
            zoned_instant(end.to_datetime(time), &zone)?,
            format!("Cutoff {text} on {end} ({zone})."),
        ),
        _ => {
            let next = add_days(end, 1);
            (
                zoned_instant(next.to_datetime(Time::midnight()), &zone)?,
                format!("End of day {end} ({zone}); exclusive boundary at midnight on {next}."),
            )
        }
    };
    trace.push(note);
    Ok(DeadlineResult {
        skill: skill.name.into(),
        version: DEADLINE_RULE_VERSION.into(),
        rule: input.rule.clone(),
        input: f.input.clone(),
        deadline_day: end.to_string(),
        cutoff,
        time_zone: zone,
        trace,
        sources: skill.sources.clone(),
    })
}
