//! Stage 1 of the iCalendar expansion port (apps/server/src/calendar/ical.ts `occurrences` on top
//! of ical.js 2.x): parsing plus the non-recurring masters (`due` and `single`).
//!
//! One-sided like the rest of the store: `None` whenever ical.js could parse differently, throw, or
//! take a path not ported yet — RRULE/RDATE series, embedded VTIMEZONE definitions, quoted or
//! multi-valued parameters, VALUE types other than DATE/DATE-TIME, non-canonical date-times,
//! DST gaps/folds, the ical.js built-in zone aliases (Z, UTC, GMT). The caller then defers.
use crate::ical_recur::{days_in_month, parse_rule, Freq, LTime, RecurExpansion, Rule};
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
    /// Embedded VTIMEZONE of the TZID (`ical_zone` index, 1-based); 0 = offset 0.
    pub zone: u8,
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
                zone: 0,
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
            // fromDateTimeString: "Z" wins, else the component tree's definition of the TZID.
            let zone = if utc {
                0
            } else {
                prop.param("tzid").map_or(0, crate::ical_zone::zone_index)
            };
            Some(Time {
                is_date: false,
                utc,
                dt: date(v)?.to_datetime(time),
                zone,
            })
        }
        _ => None,
    }
}

/// `zoneValid` for the names Rust resolves the same way as Intl: exact IANA spelling in jiff's
/// bundled database. ical.js aliases (Z, UTC, GMT) resolve through its own service: defer.
pub(crate) fn zone(name: &str) -> Option<TimeZone> {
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

/// `Time.toUnixTime()` (zone-aware for embedded VTIMEZONEs).
fn unix_of(t: Time) -> i64 {
    to_lt(t).unix()
}

/// `wireTime(time, c, fallback, property)`.
fn wire_time(t: Time, c: &Component, fallback: &str, property: &str) -> Option<String> {
    if t.is_date {
        return Some(t.to_js_string());
    }
    if let Some(tzid) = c.first(property).and_then(|p| p.param("tzid")) {
        // `!c.parent?.getTimeZoneByID(zone)`: a TZID without definition goes through Intl.
        if crate::ical_zone::zone_index(tzid) == 0 {
            return if t.utc {
                iso_z(t.dt.to_zoned(TimeZone::UTC).ok()?.timestamp())
            } else {
                zoned_instant_local(t.dt, tzid)
            };
        }
    }
    if t.zone != 0 {
        // time.toJSDate().toISOString()
        return iso_z(jiff::Timestamp::from_second(unix_of(t)).ok()?);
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
    // Stage 3: embedded VTIMEZONEs. getTimeZoneByID reads each first TZID (a missing one throws).
    let mut defs = Vec::new();
    for c in root.subs.iter().filter(|c| c.name == "vtimezone") {
        let p = c.first("tzid")?;
        if !p.params.is_empty() {
            return None;
        }
        let id = text_value(&p.value);
        if id == "UTC" {
            return None; // convertToZone(utcTimezone) compares TZIDs
        }
        defs.push((id, crate::ical_zone::ZoneDef::from_component(c)?));
    }
    // Zone indexes are u8 (0 = offset 0), so at most 255 definitions fit; more defer to Node.
    if u8::try_from(defs.len()).is_err() {
        return None;
    }
    let scope = crate::ical_zone::ZoneScope::install(defs);
    for c in &root.subs {
        if c.name == "vtimezone" {
            continue;
        }
        if !COMPONENTS.contains(&c.name.as_str()) {
            return None; // an unsupported component (Node: 400)
        }
        c.first("uid")?;
        // Series and exceptions are stage 2; ical.js relates every RECURRENCE-ID component to
        // the masters of the same kind (and throws for a foreign UID), so any of them defers.
        // Stage 2 ports one RRULE plus EXDATEs; RDATE and exception components still defer.
        if c.has("rdate") && (!c.has("dtstart") || dates_of(c, "rdate").is_none()) {
            return None;
        }
        // Exceptions (stage 2b): one RECURRENCE-ID without RANGE, an own DTSTART, no rules.
        if c.has("recurrence-id")
            && (c.props.iter().filter(|p| p.name == "recurrence-id").count() > 1
                || !c.has("dtstart")
                || c.has("rrule")
                || c.has("exdate"))
        {
            return None;
        }
        let rrules = c.props.iter().filter(|p| p.name == "rrule").count();
        if rrules > 1 || (rrules == 1 && (!c.has("dtstart") || series_rule(c).is_none())) {
            return None;
        }
        if c.has("exdate") && ((rrules == 0 && !c.has("rdate")) || exdates(c).is_none()) {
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
                "dtstart"
                    | "dtend"
                    | "due"
                    | "recurrence-id"
                    | "dtstamp"
                    | "created"
                    | "last-modified"
                    | "completed"
            ) {
                time_of(p)?;
                if let Some(tz) = p.param("tzid") {
                    if crate::ical_zone::zone_index(tz) == 0 {
                        zone(tz)?;
                    }
                }
                if p.params.iter().any(|(k, _)| {
                    k != "tzid" && k != "value" && !(p.name == "recurrence-id" && k == "range")
                }) {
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
        if !COMPONENTS.contains(&c.name.as_str()) || c.has("recurrence-id") {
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
                    false,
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
        // new ICAL.Event(c, { exceptions, strictExceptions: true }) relates every exception of the
        // same component name and throws for a foreign UID.
        let master_uid = text_value(&c.first("uid")?.value);
        let exceptions: Vec<&Component> = comps
            .iter()
            .filter(|e| e.name == c.name && e.has("recurrence-id"))
            .collect();
        for e in &exceptions {
            if text_value(&e.first("uid")?.value) != master_uid {
                return None;
            }
        }
        let (start, end) = event_times(c)?;
        if c.has("rrule") || c.has("rdate") {
            expand_series(
                o,
                project_name,
                c,
                &exceptions,
                start,
                end,
                todo,
                &zone_name,
                from,
                to,
                &earliest,
                &latest,
                &mut window_start,
                &mut result,
            )?;
            continue;
        }
        if todo {
            emit(
                o,
                project_name,
                c,
                end,
                None,
                &start.to_js_string(),
                "dtend",
                false,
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
                false,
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
    (!scope.failed()).then_some(result)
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
    recurring: bool,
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
    put("recurring", JsValue::Bool(recurring));
    result.push(JsValue::Object(out));
    Some(())
}

fn to_lt(t: Time) -> LTime {
    let (d, tm) = (t.dt.date(), t.dt.time());
    let mut lt = LTime::new(
        d.year().into(),
        d.month().into(),
        d.day().into(),
        tm.hour().into(),
        tm.minute().into(),
        tm.second().into(),
        t.is_date,
    );
    lt.utc = t.utc;
    lt.zone = t.zone;
    lt
}

fn from_lt(mut lt: LTime, proto: Time) -> Option<Time> {
    let (y, mo, d, h, mi, s) = lt.fields();
    if !(1000..=9999).contains(&y) {
        return None;
    }
    let date = Date::new(y as i16, mo as i8, d as i8).ok()?;
    let time = CivilTime::new(h as i8, mi as i8, s as i8, 0).ok()?;
    Some(Time {
        dt: date.to_datetime(time),
        utc: lt.utc,
        zone: lt.zone,
        ..proto
    })
}

fn series_rule(c: &Component) -> Option<Rule> {
    let p = c.first("rrule")?;
    if !p.params.is_empty() {
        return None;
    }
    parse_rule(&p.value)
}

fn exdates(c: &Component) -> Option<Vec<LTime>> {
    dates_of(c, "exdate")
}

/// `_extractDates(component, name)` values (unsorted); PERIOD values defer.
fn dates_of(c: &Component, name: &str) -> Option<Vec<LTime>> {
    let mut out = Vec::new();
    for p in c.props.iter().filter(|p| p.name == name) {
        if p.params.iter().any(|(k, _)| k != "tzid" && k != "value") {
            return None;
        }
        for v in p.value.split(',') {
            let one = Property {
                value: v.to_owned(),
                ..p.clone()
            };
            out.push(to_lt(time_of(&one)?));
        }
    }
    Some(out)
}

fn seconds_of(dt: DateTime) -> Option<i64> {
    Some(dt.to_zoned(TimeZone::UTC).ok()?.timestamp().as_second())
}

/// `seriesStartBefore(component, start, day)` for the ported frequencies.
fn series_start_before(rule: &Rule, start: Time, day: &str) -> Option<Time> {
    // `fastForwardFrequencies` has no sub-daily frequency.
    if rule.count.is_some() || matches!(rule.freq, Freq::Hourly | Freq::Minutely) {
        return None;
    }
    let interval = rule.interval.max(1);
    let target: Date = day.parse().ok()?;
    let sd = start.dt.date();
    let start_day = format!("{:04}-{:02}-{:02}", sd.year(), sd.month(), sd.day());
    if start_day.as_str() >= day {
        return None;
    }
    let mut moved = to_lt(start);
    if matches!(rule.freq, Freq::Daily | Freq::Weekly) {
        let period = if rule.freq == Freq::Daily {
            interval
        } else {
            7 * interval
        };
        let days = (seconds_of(target.to_datetime(CivilTime::midnight()))?
            - seconds_of(sd.to_datetime(CivilTime::midnight()))?)
            / 86400;
        let periods = days.div_euclid(period);
        if periods < 1 {
            return None;
        }
        moved.fields();
        moved.adjust(periods * period);
        return from_lt(moved, start);
    }
    let months = if rule.freq == Freq::Yearly {
        12 * interval
    } else {
        interval
    };
    let (sy, sm, sdd) = (
        i64::from(sd.year()),
        i64::from(sd.month()),
        i64::from(sd.day()),
    );
    let elapsed = (i64::from(target.year()) - sy) * 12 + (i64::from(target.month()) - sm) - 1;
    let mut periods = elapsed.div_euclid(months);
    while periods >= 1 {
        let total = sm - 1 + periods * months;
        let (year, month) = (sy + total.div_euclid(12), total % 12 + 1);
        if sdd > days_in_month(month, year) {
            periods -= 1;
            continue;
        }
        let mut t = LTime::new(
            year,
            month,
            sdd,
            i64::from(start.dt.hour()),
            i64::from(start.dt.minute()),
            i64::from(start.dt.second()),
            start.is_date,
        );
        t.utc = start.utc;
        t.zone = start.zone;
        return from_lt(t, start);
    }
    None
}

/// The series loop of `occurrences` (no exceptions: backwardsDays 0, laterDays 0).
#[allow(clippy::too_many_arguments)]
fn expand_series(
    item: &JsObject,
    project_name: &str,
    c: &Component,
    exceptions: &[&Component],
    start: Time,
    end: Time,
    todo: bool,
    zone_name: &str,
    from: &str,
    to: &str,
    earliest: &str,
    latest: &str,
    window_start: &mut Option<String>,
    result: &mut Vec<JsValue>,
) -> Option<()> {
    if start.is_date != end.is_date {
        return None;
    }
    let rule = if c.has("rrule") {
        Some(series_rule(c)?)
    } else {
        None
    };
    // Event.duration = endDate.subtractDateTz(startDate): an instant difference.
    let duration = unix_of(end) - unix_of(start);
    let wall_days = (seconds_of(end.dt.date().to_datetime(CivilTime::midnight()))?
        - seconds_of(start.dt.date().to_datetime(CivilTime::midnight()))?)
        / 86400;
    let day_of = |t: Time| seconds_of(t.dt.date().to_datetime(CivilTime::midnight()));
    let instant_ms = |v: String| -> Option<i64> {
        let iso = if v.len() == 10 {
            zoned_instant_local(
                v.parse::<Date>().ok()?.to_datetime(CivilTime::midnight()),
                zone_name,
            )?
        } else {
            v
        };
        Some(iso.parse::<jiff::Timestamp>().ok()?.as_millisecond())
    };
    // zonedInstant validates the item zone even for instants that are already UTC (Node: 400).
    if !exceptions.is_empty() {
        zone(zone_name)?;
    }
    let (mut backwards_days, mut later_days) = (0i64, 0i64);
    let mut by_id: std::collections::HashMap<String, &Component> = Default::default();
    let mut ranges: Vec<(i64, String)> = Vec::new();
    for e in exceptions {
        let identity = time_of(e.first("recurrence-id")?)?;
        let moved = time_of(e.first("dtstart")?)?;
        let original_at = instant_ms(wire_time(identity, e, zone_name, "recurrence-id")?)?;
        let moved_at = instant_ms(wire_time(moved, e, zone_name, "dtstart")?)?;
        let diff = original_at - moved_at;
        backwards_days = backwards_days
            .max(diff.div_euclid(86_400_000) + i64::from(diff.rem_euclid(86_400_000) != 0));
        let (_, e_end) = event_times(e)?;
        later_days = later_days.max((day_of(e_end)? - day_of(identity)?) / 86400);
        let id = identity.to_js_string();
        by_id.insert(id.clone(), e);
        // relateException: RANGE=THISANDFUTURE goes into the sorted rangeExceptions list.
        if e.first("recurrence-id")?.param("range") == Some("THISANDFUTURE") {
            let key = unix_of(identity);
            let idx = range_insert(&ranges, key);
            ranges.insert(idx, (key, id));
        }
    }
    let reach_days = wall_days.max(later_days).max(0) + 3;
    let fast = match &rule {
        Some(r) if !c.has("rdate") => series_start_before(r, start, &add_days(from, -reach_days)?),
        _ => None,
    };
    let scan_until = add_days(to, backwards_days + 2)?;
    let mut expansion = RecurExpansion::new(
        rule,
        to_lt(fast.unwrap_or(start)),
        dates_of(c, "rdate")?,
        exdates(c)?,
    )
    .ok()?;
    let mut steps = 0u32;
    while let Some(next) = expansion.next_occurrence().ok()? {
        steps += 1;
        if steps > 200_000 {
            return None; // Node answers 422 calendar_expansion_limit
        }
        if next.is_date != start.is_date {
            return None; // a DATE rule date in a DATE-TIME series (or the reverse)
        }
        let occ = from_lt(next, start)?;
        // `Event.duration`: the DURATION property when present, else endDate - startDate.
        let occ_end = match c.first("duration") {
            Some(d) => add_duration(occ, &d.value)?,
            None => Time {
                dt: occ
                    .dt
                    .checked_add(jiff::Span::new().try_seconds(duration).ok()?)
                    .ok()?,
                ..occ
            },
        };
        if !(1000..=9999).contains(&occ_end.dt.year()) {
            return None;
        }
        let identity = occ.to_js_string();
        // getOccurrenceDetails: the exception by id, then by its UTC form (floating -> "Z";
        // an embedded zone converts through its offset first).
        let utc_id = if occ.is_date || occ.utc {
            None
        } else if occ.zone != 0 {
            let at = jiff::Timestamp::from_second(unix_of(occ)).ok()?;
            let dt = at.to_zoned(TimeZone::UTC).datetime();
            Some(
                Time {
                    dt,
                    utc: true,
                    zone: 0,
                    is_date: false,
                }
                .to_js_string(),
            )
        } else {
            Some(format!("{identity}Z"))
        };
        let exception = by_id
            .get(&identity)
            .copied()
            .or_else(|| utc_id.and_then(|k| by_id.get(&k).copied()));
        let (comp, occ, occ_end) = match exception {
            Some(e) => {
                let (es, ee) = event_times(e)?;
                (e, es, ee)
            }
            None => match find_range(&ranges, unix_of(occ)) {
                // A range exception shifts the occurrence by its own move and gives it its duration.
                Some(id) => {
                    let e = *by_id.get(id)?;
                    let original = time_of(e.first("recurrence-id")?)?;
                    let (new_start, new_end) = event_times(e)?;
                    let shift = seconds_of(new_start.dt)? - seconds_of(original.dt)?;
                    if occ.is_date != new_start.is_date || new_start.is_date != new_end.is_date {
                        return None;
                    }
                    let plus = |t: Time, secs: i64| -> Option<Time> {
                        Some(Time {
                            dt: t
                                .dt
                                .checked_add(jiff::Span::new().try_seconds(secs).ok()?)
                                .ok()?,
                            ..t
                        })
                    };
                    // start.zone = exception.startDate.zone
                    let shifted = plus(
                        Time {
                            utc: new_start.utc,
                            zone: new_start.zone,
                            ..occ
                        },
                        shift,
                    )?;
                    let shifted_end = match e.first("duration") {
                        Some(d) => add_duration(shifted, &d.value)?,
                        None => plus(shifted, unix_of(new_end) - unix_of(new_start))?,
                    };
                    if !(1000..=9999).contains(&shifted.dt.year())
                        || !(1000..=9999).contains(&shifted_end.dt.year())
                    {
                        return None;
                    }
                    (e, shifted, shifted_end)
                }
                None => (c, occ, occ_end),
            },
        };
        let (s, e, property) = if todo {
            (occ_end, None, "dtend")
        } else {
            (occ, Some(occ_end), "dtstart")
        };
        emit(
            item,
            project_name,
            comp,
            s,
            e,
            &identity,
            property,
            true,
            zone_name,
            from,
            to,
            earliest,
            latest,
            window_start,
            result,
        )?;
        if identity[..10] > *scan_until {
            break;
        }
    }
    Some(())
}

/// `binsearchInsert(rangeExceptions, [key], compareRangeException)`.
fn range_insert(list: &[(i64, String)], key: i64) -> usize {
    if list.is_empty() {
        return 0;
    }
    let (mut low, mut high) = (0i64, list.len() as i64 - 1);
    let (mut mid, mut cmp) = (0i64, 0i64);
    while low <= high {
        mid = low + (high - low) / 2;
        cmp = (key - list[mid as usize].0).signum();
        if cmp < 0 {
            high = mid - 1;
        } else if cmp > 0 {
            low = mid + 1;
        } else {
            break;
        }
    }
    if cmp > 0 {
        (mid + 1) as usize
    } else {
        mid as usize
    }
}

/// `findRangeException(time)`: the range exception before the insertion point.
fn find_range(list: &[(i64, String)], key: i64) -> Option<&str> {
    if list.is_empty() {
        return None;
    }
    let idx = range_insert(list, key).checked_sub(1)?;
    let item = &list[idx];
    (key >= item.0).then_some(item.1.as_str())
}

#[cfg(test)]
mod zone_limit_tests {
    use super::item_occurrences;
    use lawoss_core::jsonc::json_parse;

    fn item(zones: usize, tzid: &str) -> lawoss_core::jsonc::JsValue {
        let mut ical = String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\n");
        for i in 0..zones {
            ical.push_str(&format!(
                "BEGIN:VTIMEZONE\r\nTZID:Z{i}\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0{h}00\r\nTZOFFSETTO:+0{h}00\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n",
                h = i % 10
            ));
        }
        ical.push_str(&format!(
            "BEGIN:VEVENT\r\nUID:u1@test\r\nSUMMARY:S\r\nDTSTART;TZID={tzid}:20270105T100000\r\nDURATION:PT1H\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
        ));
        let body = serde_json::json!({
            "id": "3f2b6c1e-8d4a-4f7b-9c2e-1a2b3c4d5e6f", "uid": "u1@test", "projectId": "ws_a", "kind": "event",
            "title": "T", "description": "", "start": "2027-01-05", "end": null, "timeZone": "Europe/Prague",
            "status": "active", "verified": false, "assigneeUserId": null, "taskIds": [], "attachmentPaths": [],
            "sessionIds": [], "reminders": [], "provenance": { "kind": "manual", "source": "", "reason": "" },
            "revision": 1, "createdAt": "2027-01-01T08:00:00.000Z", "updatedAt": "2027-01-01T08:00:00.000Z",
            "deletedAt": null, "ical": ical
        });
        json_parse(&body.to_string()).expect("json")
    }

    #[test]
    fn more_zones_than_a_u8_index_defers_instead_of_using_another_zone() {
        // 255 definitions still fit (the last one is index 255) and are answered.
        assert!(item_occurrences(&item(255, "Z254"), "P", "2027-01-01", "2027-02-01").is_some());
        // 256 or more would wrap the index to "no zone" or another zone: defer to Node.
        assert!(item_occurrences(&item(256, "Z255"), "P", "2027-01-01", "2027-02-01").is_none());
        assert!(item_occurrences(&item(300, "Z1"), "P", "2027-01-01", "2027-02-01").is_none());
    }
}
