//! Stage 1 of the iCalendar expansion port (apps/server/src/calendar/ical.ts `occurrences` on top
//! of ical.js 2.x): parsing plus the non-recurring masters (`due` and `single`).
//!
//! One-sided like the rest of the store: `None` whenever ical.js could parse differently, throw, or
//! take a path not ported yet — RRULE/RDATE series, embedded VTIMEZONE definitions, quoted or
//! multi-valued parameters, VALUE types other than DATE/DATE-TIME, non-canonical date-times,
//! DST gaps/folds, the ical.js built-in zone aliases (Z, UTC, GMT). The caller then defers.
use jiff::civil::{Date, DateTime, Time as CivilTime};
use jiff::tz::TimeZone;
use lawoss_core::jsonc::{JsObject, JsValue};

#[derive(Debug, Clone)]
pub struct Property {
    pub name: String,
    pub params: Vec<(String, String)>,
    pub value: String,
}

impl Property {
    fn param(&self, name: &str) -> Option<&str> {
        self.params
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }
}

#[derive(Debug, Clone)]
pub struct Component {
    pub name: String,
    pub props: Vec<Property>,
    pub subs: Vec<Component>,
}

impl Component {
    fn first(&self, name: &str) -> Option<&Property> {
        self.props.iter().find(|p| p.name == name)
    }
    fn has(&self, name: &str) -> bool {
        self.first(name).is_some()
    }
}

/// RFC 5545 content lines the way ical.js reads them: unfold `CRLF`/`LF` + space or tab.
pub fn parse(text: &str) -> Option<Component> {
    let mut lines: Vec<String> = Vec::new();
    for raw in text.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if let Some(rest) = line.strip_prefix(' ').or_else(|| line.strip_prefix('\t')) {
            lines.last_mut()?.push_str(rest);
        } else {
            lines.push(line.to_owned());
        }
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    let mut stack: Vec<Component> = Vec::new();
    let mut root: Option<Component> = None;
    for line in lines {
        if root.is_some() || line.is_empty() || line.contains('"') {
            return None;
        }
        let colon = line.find(':')?;
        let (head, value) = (&line[..colon], &line[colon + 1..]);
        let mut parts = head.split(';');
        let name = parts.next()?.to_ascii_lowercase();
        if name.is_empty() || !name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-') {
            return None;
        }
        let mut params = Vec::new();
        for p in parts {
            let (k, v) = p.split_once('=')?;
            if k.is_empty()
                || !k.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
                || v.contains(',')
            {
                return None;
            }
            params.push((k.to_ascii_lowercase(), v.to_owned()));
        }
        match name.as_str() {
            "begin" => {
                if !params.is_empty() {
                    return None;
                }
                stack.push(Component {
                    name: value.to_ascii_lowercase(),
                    props: Vec::new(),
                    subs: Vec::new(),
                });
            }
            "end" => {
                let done = stack.pop()?;
                if done.name != value.to_ascii_lowercase() || !params.is_empty() {
                    return None;
                }
                match stack.last_mut() {
                    Some(parent) => parent.subs.push(done),
                    None => root = Some(done),
                }
            }
            _ => stack.last_mut()?.props.push(Property {
                name,
                params,
                value: value.to_owned(),
            }),
        }
    }
    if !stack.is_empty() {
        return None;
    }
    root
}

/// ical.js TEXT `fromICAL` (`\\`, `\;`, `\,`, `\n`, `\N`).
fn text_value(v: &str) -> String {
    let mut out = String::with_capacity(v.len());
    let mut it = v.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\\' {
            match it.peek() {
                Some('\\') => out.push('\\'),
                Some(';') => out.push(';'),
                Some(',') => out.push(','),
                Some('n') | Some('N') => out.push('\n'),
                _ => {
                    out.push('\\');
                    continue;
                }
            }
            it.next();
        } else {
            out.push(c);
        }
    }
    out
}

/// An `ICAL.Time` as the expansion sees it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Time {
    pub is_date: bool,
    pub utc: bool,
    pub dt: DateTime,
}

impl Time {
    /// `Time.toString()` (jCal form; ical.js does not pad the year, so years stay 1000–9999).
    fn to_js_string(self) -> String {
        let d = self.dt.date();
        let mut s = format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day());
        if !self.is_date {
            let t = self.dt.time();
            s.push_str(&format!(
                "T{:02}:{:02}:{:02}",
                t.hour(),
                t.minute(),
                t.second()
            ));
            if self.utc {
                s.push('Z');
            }
        }
        s
    }
}

fn digits(s: &str, r: std::ops::Range<usize>) -> Option<i64> {
    let t = s.get(r)?;
    t.bytes()
        .all(|c| c.is_ascii_digit())
        .then(|| t.parse().ok())?
}

/// The DATE / DATE-TIME value of `prop`, strictly canonical; `None` for anything else.
fn time_of(prop: &Property) -> Option<Time> {
    let kind = prop.param("value").map(str::to_ascii_lowercase);
    let v = prop.value.as_str();
    let date = |v: &str| -> Option<Date> {
        let y = digits(v, 0..4)?;
        if !(1000..=9999).contains(&y) {
            return None;
        }
        Date::new(y as i16, digits(v, 4..6)? as i8, digits(v, 6..8)? as i8).ok()
    };
    match kind.as_deref() {
        Some("date") => {
            if v.len() != 8 {
                return None;
            }
            Some(Time {
                is_date: true,
                utc: false,
                dt: date(v)?.to_datetime(CivilTime::midnight()),
            })
        }
        None | Some("date-time") => {
            let utc = v.len() == 16 && v.ends_with('Z');
            if !(v.len() == 15 || utc) || v.as_bytes()[8] != b'T' {
                return None;
            }
            let (h, m, s) = (digits(v, 9..11)?, digits(v, 11..13)?, digits(v, 13..15)?);
            if h > 23 || m > 59 || s > 59 {
                return None;
            }
            let time = CivilTime::new(h as i8, m as i8, s as i8, 0).ok()?;
            Some(Time {
                is_date: false,
                utc,
                dt: date(v)?.to_datetime(time),
            })
        }
        _ => None,
    }
}

/// `zoneValid` for the names Rust resolves the same way as Intl: exact IANA spelling in jiff's
/// bundled database. ical.js aliases (Z, UTC, GMT) resolve through its own service: defer.
fn zone(name: &str) -> Option<TimeZone> {
    if matches!(name, "Z" | "UTC" | "GMT") {
        return None;
    }
    let tz = TimeZone::get(name).ok()?;
    (tz.iana_name() == Some(name)).then_some(tz)
}

fn iso_z(ts: jiff::Timestamp) -> Option<String> {
    let z = ts.to_zoned(TimeZone::UTC);
    (1000..=9999).contains(&z.year()).then(|| {
        format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
            z.year(),
            z.month(),
            z.day(),
            z.hour(),
            z.minute(),
            z.second(),
            z.millisecond()
        )
    })
}

/// `zonedInstant(local, zone)` for a wall time; gaps and folds (Node throws) are `None`.
pub fn zoned_instant_local(dt: DateTime, zone_name: &str) -> Option<String> {
    let tz = zone(zone_name)?;
    let amb = tz.to_ambiguous_timestamp(dt);
    if amb.is_ambiguous() {
        return None;
    }
    iso_z(amb.unambiguous().ok()?)
}

/// `dayInZone(isoZ, zone)`.
pub fn day_in_zone(iso: &str, zone_name: &str) -> Option<String> {
    let ts: jiff::Timestamp = iso.parse().ok()?;
    let d = ts.to_zoned(zone(zone_name)?).date();
    (1000..=9999)
        .contains(&d.year())
        .then(|| format!("{:04}-{:02}-{:02}", d.year(), d.month(), d.day()))
}

/// `wireTime(time, c, fallback, property)` without embedded VTIMEZONEs (those defer earlier).
fn wire_time(t: Time, c: &Component, fallback: &str, property: &str) -> Option<String> {
    if t.is_date {
        return Some(t.to_js_string());
    }
    if let Some(tzid) = c.first(property).and_then(|p| p.param("tzid")) {
        return if t.utc {
            iso_z(t.dt.to_zoned(TimeZone::UTC).ok()?.timestamp())
        } else {
            zoned_instant_local(t.dt, tzid)
        };
    }
    if t.utc {
        iso_z(t.dt.to_zoned(TimeZone::UTC).ok()?.timestamp())
    } else {
        zoned_instant_local(t.dt, fallback)
    }
}

/// `Time.addDuration` for `P[n]W` and `P[nD][T[nH][nM][nS]]` (positive, no sign).
fn add_duration(t: Time, v: &str) -> Option<Time> {
    let rest = v.strip_prefix('P')?;
    let (mut days, mut secs) = (0i64, 0i64);
    if let Some(w) = rest.strip_suffix('W') {
        days = 7 * w
            .parse::<i64>()
            .ok()
            .filter(|_| w.bytes().all(|c| c.is_ascii_digit()))?;
    } else {
        let (date_part, time_part) = match rest.split_once('T') {
            Some((d, t)) => (d, Some(t)),
            None => (rest, None),
        };
        if !date_part.is_empty() {
            let d = date_part.strip_suffix('D')?;
            days = d
                .parse()
                .ok()
                .filter(|_| !d.is_empty() && d.bytes().all(|c| c.is_ascii_digit()))?;
        }
        if let Some(tp) = time_part {
            if tp.is_empty() || t.is_date {
                return None;
            }
            let mut num = String::new();
            let mut seen = 0u8;
            for c in tp.chars() {
                match c {
                    '0'..='9' => num.push(c),
                    'H' | 'M' | 'S' => {
                        let order = match c {
                            'H' => 1,
                            'M' => 2,
                            _ => 3,
                        };
                        if num.is_empty() || order <= seen {
                            return None;
                        }
                        seen = order;
                        let n: i64 = num.parse().ok()?;
                        secs += n * match c {
                            'H' => 3600,
                            'M' => 60,
                            _ => 1,
                        };
                        num.clear();
                    }
                    _ => return None,
                }
            }
            if !num.is_empty() {
                return None;
            }
        } else if date_part.is_empty() {
            return None;
        }
    }
    let span = jiff::Span::new()
        .try_days(days)
        .ok()?
        .try_seconds(secs)
        .ok()?;
    let dt = t.dt.checked_add(span).ok()?;
    (1000..=9999)
        .contains(&dt.year())
        .then_some(Time { dt, ..t })
}

/// `ICAL.Event` start/end of a component with DTSTART.
fn event_times(c: &Component) -> Option<(Time, Time)> {
    let start = time_of(c.first("dtstart")?)?;
    let end = match c.first("dtend") {
        Some(p) => time_of(p)?,
        None => match c.first("duration") {
            Some(d) => add_duration(start, &d.value)?,
            None if start.is_date => {
                let dt = start.dt.checked_add(jiff::Span::new().days(1)).ok()?;
                Time { dt, ..start }
            }
            None => start,
        },
    };
    Some((start, end))
}

const COMPONENTS: [&str; 4] = ["vevent", "vtodo", "vjournal", "vfreebusy"];

fn js(s: &str) -> JsValue {
    JsValue::String(s.encode_utf16().collect())
}
fn js_str(v: &JsValue) -> Option<String> {
    match v {
        JsValue::String(s) => String::from_utf16(s).ok(),
        _ => None,
    }
}
fn u16s(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}
fn add_days(day: &str, n: i64) -> Option<String> {
    let d: Date = day.parse().ok()?;
    let r = d.checked_add(jiff::Span::new().days(n)).ok()?;
    Some(format!("{:04}-{:02}-{:02}", r.year(), r.month(), r.day()))
}

/// `occurrences(item, projectName, from, to)` for non-recurring items. `None` = defer.
pub fn item_occurrences(
    item: &JsValue,
    project_name: &str,
    from: &str,
    to: &str,
) -> Option<Vec<JsValue>> {
    let JsValue::Object(o) = item else {
        return None;
    };
    let get = |k: &str| o.get_str(k);
    if !matches!(get("deletedAt")?, JsValue::Null) || js_str(get("status")?)? == "cancelled" {
        return Some(Vec::new());
    }
    let ical = js_str(get("ical")?)?;
    let zone_name = js_str(get("timeZone")?)?;
    let uid = js_str(get("uid")?)?;
    if ical.len() > 2_000_000 {
        return None;
    }
    // parseCalendar
    let root = parse(&ical)?;
    if root.name != "vcalendar"
        || root
            .first("version")
            .map(|p| text_value(&p.value))
            .as_deref()
            != Some("2.0")
    {
        return None;
    }
    if root.subs.len() > 2000 {
        return None;
    }
    for c in &root.subs {
        if !COMPONENTS.contains(&c.name.as_str()) {
            return None; // vtimezone (not ported yet) or an unsupported component (Node: 400)
        }
        c.first("uid")?;
        // Series and exceptions are stage 2; ical.js relates every RECURRENCE-ID component to
        // the masters of the same kind (and throws for a foreign UID), so any of them defers.
        if c.has("rrule") || c.has("rdate") || c.has("exdate") || c.has("recurrence-id") {
            return None;
        }
        for name in ["dtstart", "dtend", "due", "duration"] {
            if c.props.iter().filter(|p| p.name == name).count() > 1 {
                return None;
            }
        }
        for p in &c.props {
            if matches!(
                p.name.as_str(),
                "dtstart" | "dtend" | "due" | "dtstamp" | "created" | "last-modified" | "completed"
            ) {
                time_of(p)?;
                if let Some(tz) = p.param("tzid") {
                    zone(tz)?;
                }
                if p.params.iter().any(|(k, _)| k != "tzid" && k != "value") {
                    return None;
                }
            }
        }
        // Alarms are the only nested components the first stage accepts.
        for sub in &c.subs {
            if sub.name != "valarm" {
                return None;
            }
        }
    }
    // expandableCalendar: VTODO with DTSTART and DUE becomes a VEVENT whose DUE is DTEND.
    let mut todos = Vec::new();
    let mut comps = Vec::new();
    for c in &root.subs {
        if c.name == "vtodo" && c.has("dtstart") && c.has("due") {
            todos.push(text_value(&c.first("uid")?.value));
            let mut e = c.clone();
            e.name = "vevent".into();
            for p in &mut e.props {
                if p.name == "due" {
                    p.name = "dtend".into();
                }
            }
            comps.push(e);
        } else {
            comps.push(c.clone());
        }
    }
    let todo = todos.contains(&uid);
    let earliest = add_days(from, -2)?;
    let latest = add_days(to, 2)?;
    let mut window_start: Option<String> = None;
    let mut result = Vec::new();
    for c in &comps {
        if c.has("recurrence-id") {
            continue;
        }
        if !c.has("dtstart") {
            if let Some(due) = c.first("due") {
                let t = time_of(due)?;
                emit(
                    o,
                    project_name,
                    c,
                    t,
                    None,
                    &t.to_js_string(),
                    "due",
                    &zone_name,
                    from,
                    to,
                    &earliest,
                    &latest,
                    &mut window_start,
                    &mut result,
                )?;
            }
            continue;
        }
        let (start, end) = event_times(c)?;
        if todo {
            emit(
                o,
                project_name,
                c,
                end,
                None,
                &start.to_js_string(),
                "dtend",
                &zone_name,
                from,
                to,
                &earliest,
                &latest,
                &mut window_start,
                &mut result,
            )?;
        } else {
            emit(
                o,
                project_name,
                c,
                start,
                Some(end),
                &start.to_js_string(),
                "dtstart",
                &zone_name,
                from,
                to,
                &earliest,
                &latest,
                &mut window_start,
                &mut result,
            )?;
        }
    }
    Some(result)
}

#[allow(clippy::too_many_arguments)]
fn emit(
    item: &JsObject,
    project_name: &str,
    c: &Component,
    start: Time,
    end: Option<Time>,
    identity: &str,
    property: &str,
    zone_name: &str,
    from: &str,
    to: &str,
    earliest: &str,
    latest: &str,
    window_start: &mut Option<String>,
    result: &mut Vec<JsValue>,
) -> Option<()> {
    if c.first("status").map(|p| text_value(&p.value)).as_deref() == Some("CANCELLED") {
        return Some(());
    }
    let wall = |t: Time| t.to_js_string()[..10].to_owned();
    if wall(start).as_str() > latest || wall(end.unwrap_or(start)).as_str() < earliest {
        return Some(());
    }
    let start_value = wire_time(start, c, zone_name, property)?;
    let end_value = match end {
        Some(e) => Some(wire_time(e, c, zone_name, "dtend")?),
        None => None,
    };
    let start_day = if start.is_date {
        start_value.clone()
    } else {
        day_in_zone(&start_value, zone_name)?
    };
    let end_day = match (end, &end_value) {
        (Some(e), Some(v)) if e.is_date => Some(v.clone()),
        (_, Some(v)) => Some(day_in_zone(v, zone_name)?),
        _ => Some(start_day.clone()),
    };
    // JS string comparisons are UTF-16 code unit order; these strings are ASCII.
    let mut skip = start_day.as_str() >= to
        || end_day
            .as_deref()
            .is_some_and(|d| !d.is_empty() && d < from)
        || (end_value.is_none() && start_day.as_str() < from);
    if !skip {
        if let (Some(ev), Some(e)) = (&end_value, end) {
            if ev.as_str() > start_value.as_str() {
                let bound = if e.is_date {
                    from.to_owned()
                } else {
                    if window_start.is_none() {
                        *window_start = Some(zoned_instant_local(
                            from.parse::<Date>()
                                .ok()?
                                .to_datetime(CivilTime::midnight()),
                            zone_name,
                        )?);
                    }
                    window_start.clone()?
                };
                skip = ev.as_str() <= bound.as_str();
            }
        }
    }
    if skip {
        return Some(());
    }
    if result.len() >= 10000 {
        return None; // Node answers 422 calendar_expansion_limit
    }
    let title = match c.first("summary") {
        Some(p) => js(&text_value(&p.value)),
        None => item.get_str("title")?.clone(),
    };
    let id = js_str(item.get_str("id")?)?;
    let mut out = JsObject::default();
    let mut put = |k: &str, v: JsValue| out.set(u16s(k), v);
    put("id", js(&format!("{id}:{identity}")));
    put("itemId", js(&id));
    for (k, src) in [("uid", "uid"), ("projectId", "projectId")] {
        put(k, item.get_str(src)?.clone());
    }
    put("projectName", js(project_name));
    put("kind", item.get_str("kind")?.clone());
    put("title", title);
    put("start", js(&start_value));
    put("end", end_value.as_deref().map_or(JsValue::Null, js));
    put("allDay", JsValue::Bool(start.is_date));
    for k in [
        "timeZone",
        "status",
        "assigneeUserId",
        "provenance",
        "verified",
    ] {
        put(k, item.get_str(k)?.clone());
    }
    put("recurring", JsValue::Bool(false));
    result.push(JsValue::Object(out));
    Some(())
}
