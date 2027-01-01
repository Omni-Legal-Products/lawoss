//! Read path of the task store used by the calendar (apps/server/src/task-store.ts `listTasks`
//! via `datedTasks` in calendar/service.ts) and the task part of `calendarOccurrences`.
//!
//! Only the fields the calendar reads are decoded, with the same fallbacks as `rowsToTasks`
//! (`text`, `nullableText`, `toStatus`). Firm services off: `orgId` is null, so no org filter.
use lawoss_core::jsonc::{JsObject, JsValue};
use lawoss_core::locale_compare::locale_compare;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatedTask {
    pub id: String,
    pub title: String,
    pub status: &'static str,
    pub due_date: Option<String>,
    pub assignee_user_id: Option<String>,
    /// `text(row.description)`.
    pub description: String,
    /// `updated_at` in ms: an integer, `0` for a non-number (`new Date(0)`), `None` for a REAL
    /// (truncation corner cases stay in Node).
    pub updated_ms: Option<i64>,
}

fn text(v: ValueRef<'_>) -> String {
    match v {
        ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned(),
        _ => String::new(),
    }
}

fn nullable_text(v: ValueRef<'_>) -> Option<String> {
    Some(text(v)).filter(|s| !s.is_empty())
}

fn to_status(v: ValueRef<'_>) -> &'static str {
    match v {
        ValueRef::Text(b"open") => "open",
        ValueRef::Text(b"in_progress") => "in_progress",
        ValueRef::Text(b"done") => "done",
        ValueRef::Text(b"cancelled") => "cancelled",
        _ => "open",
    }
}

/// `datedTasks(config, projectId)`: every live task of the project, newest first
/// (`created_at DESC, id DESC`, the order of the 200-row keyset pages concatenated).
pub fn dated_tasks(db: &Connection, project_id: &str) -> rusqlite::Result<Vec<DatedTask>> {
    let exists = db
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks'",
            [],
            |_| Ok(()),
        )
        .optional()?
        .is_some();
    if !exists {
        return Ok(Vec::new());
    }
    let mut st = db.prepare(
        "SELECT t.id, t.title, t.status, t.due_date, t.assignee_user_id, t.description, t.updated_at FROM tasks AS t
         WHERE EXISTS (SELECT 1 FROM task_projects p WHERE p.task_id = t.id AND p.project_id = ?)
           AND t.deleted_at IS NULL
         ORDER BY t.created_at DESC, t.id DESC",
    )?;
    let rows = st.query_map([project_id], |r| {
        Ok(DatedTask {
            id: text(r.get_ref(0)?),
            title: text(r.get_ref(1)?),
            status: to_status(r.get_ref(2)?),
            due_date: nullable_text(r.get_ref(3)?),
            assignee_user_id: nullable_text(r.get_ref(4)?),
            description: text(r.get_ref(5)?),
            updated_ms: match r.get_ref(6)? {
                ValueRef::Integer(n) => Some(n),
                ValueRef::Real(_) => None,
                _ => Some(0),
            },
        })
    })?;
    rows.collect()
}

/// `dayInZone(instant, "Europe/Berlin")` for the ISO forms every engine parses alike:
/// `YYYY-MM-DDTHH:MM[:SS[.sss]](Z|±HH:MM)`, years 1000–9999, real calendar days. Anything else
/// (local times, other precisions, `24:00`) is `None`, and the caller defers to Node.
pub fn day_in_berlin(instant: &str) -> Option<String> {
    let ts = parse_instant(instant)?;
    let local = ts
        .to_zoned(jiff::tz::TimeZone::get("Europe/Berlin").ok()?)
        .date();
    (1000..=9999).contains(&local.year()).then(|| {
        format!(
            "{:04}-{:02}-{:02}",
            local.year(),
            local.month(),
            local.day()
        )
    })
}

/// `new Date(instant)` for the strict ISO forms of `day_in_berlin`; anything else is `None`.
pub fn parse_instant(instant: &str) -> Option<jiff::Timestamp> {
    let b = instant.as_bytes();
    let num = |r: std::ops::Range<usize>| -> Option<i64> {
        let s = instant.get(r)?;
        s.bytes()
            .all(|c| c.is_ascii_digit())
            .then(|| s.parse().ok())
            .flatten()
    };
    if !instant.is_ascii()
        || b.len() < 17
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
    {
        return None;
    }
    let (year, month, day, hour, minute) = (
        num(0..4)?,
        num(5..7)?,
        num(8..10)?,
        num(11..13)?,
        num(14..16)?,
    );
    let mut i = 16;
    let mut second = 0;
    let mut millis = 0;
    if b.get(i) == Some(&b':') {
        second = num(17..19)?;
        i = 19;
        if b.get(i) == Some(&b'.') {
            millis = num(20..23)?;
            i = 23;
        }
    }
    let offset_minutes = match &instant[i..] {
        "Z" => 0,
        rest if rest.len() == 6
            && (rest.starts_with('+') || rest.starts_with('-'))
            && &rest[3..4] == ":" =>
        {
            let h = num(i + 1..i + 3)?;
            let m = num(i + 4..i + 6)?;
            if h > 23 || m > 59 {
                return None;
            }
            let v = h * 60 + m;
            if rest.starts_with('-') {
                -v
            } else {
                v
            }
        }
        _ => return None,
    };
    if !(1000..=9999).contains(&year) || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let date = jiff::civil::Date::new(year as i16, month as i8, day as i8).ok()?;
    let time = jiff::civil::Time::new(
        hour as i8,
        minute as i8,
        second as i8,
        (millis * 1_000_000) as i32,
    )
    .ok()?;
    let offset = jiff::tz::Offset::from_seconds((offset_minutes * 60) as i32).ok()?;
    offset.to_timestamp(date.to_datetime(time)).ok()
}

fn s(v: &str) -> JsValue {
    JsValue::String(v.encode_utf16().collect())
}

/// The task occurrences `calendarOccurrences` appends, in `datedTasks` order. `None` = defer.
pub fn task_occurrences(
    tasks: &[DatedTask],
    project_id: &str,
    project_name: &str,
    from: &str,
    to: &str,
) -> Option<Vec<JsValue>> {
    let mut out = Vec::new();
    for task in tasks {
        let Some(due) = &task.due_date else { continue };
        if task.status == "cancelled" {
            continue;
        }
        let due16: Vec<u16> = due.encode_utf16().collect();
        let all_day = due16.len() == 10;
        let day = if all_day {
            due.clone()
        } else {
            day_in_berlin(due)?
        };
        // JS string comparison: UTF-16 code units.
        let day16: Vec<u16> = day.encode_utf16().collect();
        let (f, t): (Vec<u16>, Vec<u16>) =
            (from.encode_utf16().collect(), to.encode_utf16().collect());
        if day16 < f || day16 >= t {
            continue;
        }
        let mut o = JsObject::default();
        let mut put = |k: &str, v: JsValue| o.set(k.encode_utf16().collect(), v);
        put("id", s(&format!("task:{}", task.id)));
        put("itemId", s(&task.id));
        put("uid", s(&format!("task-{}@legalwork", task.id)));
        put("projectId", s(project_id));
        put("projectName", s(project_name));
        put("kind", s("task"));
        put("title", s(&task.title));
        put("start", s(due));
        put("end", JsValue::Null);
        put("allDay", JsValue::Bool(all_day));
        put("timeZone", s("Europe/Berlin"));
        put("status", s(task.status));
        put(
            "assigneeUserId",
            task.assignee_user_id.as_deref().map_or(JsValue::Null, s),
        );
        put("provenance", JsValue::Null);
        put("verified", JsValue::Bool(true));
        put("recurring", JsValue::Bool(false));
        out.push(JsValue::Object(o));
    }
    Some(out)
}

/// `result.sort((a, b) => a.start.localeCompare(b.start))` (stable). `None` when a start is
/// outside the alphabet `locale_compare` answers for.
pub fn sort_by_start(items: &mut [JsValue]) -> Option<()> {
    let start = |v: &JsValue| -> Option<Vec<u16>> {
        match v {
            JsValue::Object(o) => match o.get_str("start") {
                Some(JsValue::String(s)) => Some(s.clone()),
                _ => None,
            },
            _ => None,
        }
    };
    let keys = items.iter().map(start).collect::<Option<Vec<_>>>()?;
    if !keys
        .iter()
        .all(|k| lawoss_core::locale_compare::supported(k))
    {
        return None;
    }
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by(|&a, &b| locale_compare(&keys[a], &keys[b]).expect("checked alphabet"));
    let sorted: Vec<JsValue> = order.iter().map(|&i| items[i].clone()).collect();
    items.clone_from_slice(&sorted);
    Some(())
}

#[cfg(test)]
mod tests {
    use super::day_in_berlin;
    #[test]
    fn berlin_days() {
        assert_eq!(
            day_in_berlin("2027-01-31T23:30:00Z").as_deref(),
            Some("2027-02-01")
        );
        assert_eq!(
            day_in_berlin("2027-07-31T22:30:00.000Z").as_deref(),
            Some("2027-08-01")
        );
        assert_eq!(
            day_in_berlin("2027-07-31T21:30Z").as_deref(),
            Some("2027-07-31")
        );
        assert_eq!(
            day_in_berlin("2027-02-01T01:00:00+05:00").as_deref(),
            Some("2027-01-31")
        );
        assert_eq!(day_in_berlin("2027-02-30T10:00:00Z"), None);
        assert_eq!(day_in_berlin("2027-02-01T10:00:00"), None);
        assert_eq!(day_in_berlin("2027-02-01T24:00:00Z"), None);
    }
}
