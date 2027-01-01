//! Read path of the calendar store (apps/server/src/calendar/store.ts `list`, `conflicts`) and the
//! output of `CalendarItemSchema.parse` (packages/types/src/calendar.ts, zod 4.6.7).
//!
//! The parser is deliberately one-sided: `Some(item)` only when zod would accept the stored JSON,
//! with zod's output (shape key order, unknown keys stripped, defaults filled). Anything else is
//! `None` and the route defers to Node, which then answers exactly as before (including its 500 on
//! a damaged row). Being stricter than zod is therefore safe; being looser is not.
use lawoss_core::jsonc::{json_parse, JsObject, JsValue};
use regex::Regex;
use rusqlite::{Connection, OptionalExtension};
use std::sync::OnceLock;

const DATE: &str = r"(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))";
const HHMM: &str = r"(?:[01]\d|2[0-3]):[0-5]\d";
const OFFSET: &str = r"(?:Z|([+-](?:[01]\d|2[0-3]):[0-5]\d))";

struct Patterns {
    uuid: Regex,
    date: Regex,
    /// `z.iso.datetime()`: seconds required, `Z` only.
    datetime_z: Regex,
    /// `z.iso.datetime({ offset: true })`.
    datetime_offset: Regex,
    /// `z.iso.datetime({ offset: true, precision: -1 })`.
    datetime_minutes: Regex,
    local: Regex,
    attachment_bad: Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| {
        let secs = format!(r"{HHMM}:[0-5]\d(?:\.\d+)?");
        Patterns {
            uuid: Regex::new(r"^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$").unwrap(),
            date: Regex::new(&format!("^{DATE}$")).unwrap(),
            datetime_z: Regex::new(&format!("^{DATE}T(?:{secs}(?:Z))$")).unwrap(),
            datetime_offset: Regex::new(&format!("^{DATE}T(?:{secs}{OFFSET})$")).unwrap(),
            datetime_minutes: Regex::new(&format!("^{DATE}T(?:{HHMM}{OFFSET})$")).unwrap(),
            local: Regex::new(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$").unwrap(),
            attachment_bad: Regex::new(r"[\\:\x00-\x1f\x7f]").unwrap(),
        }
    })
}

fn u16s(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// A JS string as Rust text; lone surrogates defer (regexes would run on replacement chars).
fn text(v: &JsValue) -> Option<String> {
    match v {
        JsValue::String(s) => String::from_utf16(s).ok(),
        _ => None,
    }
}

fn string_max(v: &JsValue, min: usize, max: usize) -> Option<JsValue> {
    match v {
        JsValue::String(s) if (min..=max).contains(&s.len()) => Some(v.clone()),
        _ => None,
    }
}

fn matching(v: &JsValue, re: &Regex) -> Option<JsValue> {
    re.is_match(&text(v)?).then(|| v.clone())
}

/// `z.number().int()` (safe integer) with bounds.
fn int(v: &JsValue, min: f64, max: f64) -> Option<JsValue> {
    match v {
        JsValue::Number(n)
            if n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0 && *n >= min && *n <= max =>
        {
            // -0 passes zod's int check and serializes as 0.
            Some(JsValue::Number(if *n == 0.0 { 0.0 } else { *n }))
        }
        _ => None,
    }
}

fn array(v: &JsValue, max: usize, item: impl Fn(&JsValue) -> Option<JsValue>) -> Option<JsValue> {
    match v {
        JsValue::Array(a) if a.len() <= max => {
            Some(JsValue::Array(a.iter().map(item).collect::<Option<_>>()?))
        }
        _ => None,
    }
}

fn nullable(v: &JsValue, inner: impl Fn(&JsValue) -> Option<JsValue>) -> Option<JsValue> {
    match v {
        JsValue::Null => Some(JsValue::Null),
        v => inner(v),
    }
}

fn calendar_value(v: &JsValue) -> Option<JsValue> {
    let p = patterns();
    let s = text(v)?;
    (p.date.is_match(&s)
        || p.datetime_offset.is_match(&s)
        || p.datetime_minutes.is_match(&s)
        || p.local.is_match(&s))
    .then(|| v.clone())
}

fn any_string(v: &JsValue) -> Option<JsValue> {
    matches!(v, JsValue::String(_)).then(|| v.clone())
}

/// Builds the zod output object in shape order. `fields`: key, parser, default when missing.
struct Shape<'a> {
    input: &'a JsObject,
    out: JsObject,
}

impl<'a> Shape<'a> {
    fn of(v: &'a JsValue) -> Option<Shape<'a>> {
        match v {
            JsValue::Object(o) => Some(Shape {
                input: o,
                out: JsObject::default(),
            }),
            _ => None,
        }
    }
    fn req(mut self, key: &str, f: impl Fn(&JsValue) -> Option<JsValue>) -> Option<Self> {
        let v = f(self.input.get_str(key)?)?;
        self.out.set(u16s(key), v);
        Some(self)
    }
    fn default(
        mut self,
        key: &str,
        fallback: JsValue,
        f: impl Fn(&JsValue) -> Option<JsValue>,
    ) -> Option<Self> {
        let v = match self.input.get_str(key) {
            None => fallback,
            Some(v) => f(v)?,
        };
        self.out.set(u16s(key), v);
        Some(self)
    }
    fn done(self) -> Option<JsValue> {
        Some(JsValue::Object(self.out))
    }
}

fn record_unknown(v: &JsValue) -> Option<JsValue> {
    match v {
        // `__proto__` keys take a different path through zod's record; leave them to Node.
        JsValue::Object(o) if o.get_str("__proto__").is_none() => Some(v.clone()),
        _ => None,
    }
}

fn calculation(v: &JsValue) -> Option<JsValue> {
    let p = patterns();
    let strings = |v: &JsValue| array(v, usize::MAX, any_string);
    Shape::of(v)?
        .req("id", |v| matching(v, &p.uuid))?
        .req("skill", any_string)?
        .req("version", any_string)?
        .req("rule", any_string)?
        .req("input", record_unknown)?
        .req("inputHash", any_string)?
        .req("deadlineDay", |v| matching(v, &p.date))?
        .req("cutoff", any_string)?
        .req("timeZone", any_string)?
        .req("trace", strings)?
        .req("sources", strings)?
        .req("codeHash", any_string)?
        .req("createdAt", |v| matching(v, &p.datetime_z))?
        .done()
}

fn provenance(v: &JsValue) -> Option<JsValue> {
    let JsValue::Object(o) = v else { return None };
    let empty = || JsValue::String(Vec::new());
    let s4000 = |v: &JsValue| string_max(v, 0, 4000);
    match text(o.get_str("kind")?)?.as_str() {
        "manual" => Shape::of(v)?
            .req("kind", any_string)?
            .default("source", empty(), s4000)?
            .default("reason", empty(), s4000)?
            .done(),
        "imported" => Shape::of(v)?
            .req("kind", any_string)?
            .default("source", empty(), s4000)?
            .done(),
        "calculated" => Shape::of(v)?
            .req("kind", any_string)?
            .req("calculation", calculation)?
            .done(),
        _ => None,
    }
}

fn attachment_path(v: &JsValue) -> Option<JsValue> {
    let s = text(v)?;
    let len = s.encode_utf16().count();
    ((1..=2000).contains(&len)
        && !patterns().attachment_bad.is_match(&s)
        && s.split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.')))
    .then(|| v.clone())
}

/// `CalendarItemSchema.parse(value)`, or `None` when zod might reject it.
pub fn parse_item(v: &JsValue) -> Option<JsValue> {
    let p = patterns();
    let one_of = |opts: &'static [&'static str]| {
        move |v: &JsValue| {
            text(v)
                .filter(|s| opts.contains(&s.as_str()))
                .map(|_| v.clone())
        }
    };
    let boolean = |v: &JsValue| matches!(v, JsValue::Bool(_)).then(|| v.clone());
    let empty_array = || JsValue::Array(Vec::new());
    let iso = |v: &JsValue| matching(v, &p.datetime_z);
    Shape::of(v)?
        .req("id", |v| matching(v, &p.uuid))?
        .req("uid", |v| string_max(v, 1, 255))?
        .req("projectId", |v| string_max(v, 1, usize::MAX))?
        .req(
            "kind",
            one_of(&["event", "deadline", "journal", "freebusy"]),
        )?
        .req("title", |v| string_max(v, 0, 1000))?
        .req("description", |v| string_max(v, 0, 20000))?
        .req("start", |v| nullable(v, calendar_value))?
        .req("end", |v| nullable(v, calendar_value))?
        .req("timeZone", any_string)?
        .req("status", one_of(&["active", "completed", "cancelled"]))?
        .req("verified", boolean)?
        .req("assigneeUserId", |v| nullable(v, any_string))?
        .req("taskIds", |v| array(v, 100, any_string))?
        .default("attachmentPaths", empty_array(), |v| {
            array(v, 50, attachment_path)
        })?
        .default("sessionIds", empty_array(), |v| {
            array(v, 50, |s| string_max(s, 1, 255))
        })?
        .req("reminders", |v| array(v, 20, |n| int(n, 0.0, 525600.0)))?
        .req("provenance", provenance)?
        .req("ical", |v| string_max(v, 0, 2_000_000))?
        .req("revision", |v| int(v, 0.0, f64::INFINITY))?
        .req("createdAt", iso)?
        .req("updatedAt", iso)?
        .req("deletedAt", |v| nullable(v, iso))?
        .done()
}

fn table_exists(db: &Connection, name: &str) -> rusqlite::Result<bool> {
    Ok(db
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
            [name],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

/// Parses every row; `None` as soon as one would not parse identically (the route defers).
fn parse_rows(rows: Vec<String>) -> Option<Vec<JsValue>> {
    rows.iter()
        .map(|data| parse_item(&json_parse(data)?))
        .collect()
}

/// `{ items: list(projectId, deleted), conflicts: conflicts(projectId) }` of `GET …/calendar`.
/// `Ok(None)` = defer to Node; `Err` = database error (also defer).
pub fn list_with_conflicts(
    db: &Connection,
    project_id: &str,
    include_deleted: bool,
) -> rusqlite::Result<Option<JsValue>> {
    let mut items = Vec::new();
    let mut conflicts = Vec::new();
    if table_exists(db, "calendar_items")? {
        // Same statements as store.ts: the row order is SQLite's scan order in both.
        let mut st = db.prepare("SELECT data FROM calendar_items WHERE project_id = ?")?;
        let rows = st
            .query_map([project_id], |r| r.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        let Some(parsed) = parse_rows(rows) else {
            return Ok(None);
        };
        items = parsed
            .into_iter()
            // `deleted || !item.deletedAt`: after parsing, deletedAt is null or a non-empty string.
            .filter(|item| {
                include_deleted
                    || matches!(item, JsValue::Object(o) if matches!(o.get_str("deletedAt"), Some(JsValue::Null)))
            })
            .collect();
        if table_exists(db, "calendar_conflicts")? {
            let mut st = db.prepare("SELECT c.remote FROM calendar_conflicts c JOIN calendar_items i ON i.id = c.item_id WHERE i.project_id = ?")?;
            let rows = st
                .query_map([project_id], |r| r.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            let Some(parsed) = parse_rows(rows) else {
                return Ok(None);
            };
            conflicts = parsed;
        }
    }
    let mut out = JsObject::default();
    out.set(u16s("items"), JsValue::Array(items));
    out.set(u16s("conflicts"), JsValue::Array(conflicts));
    Ok(Some(JsValue::Object(out)))
}
