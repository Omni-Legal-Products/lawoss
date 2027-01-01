//! iCalendar serialisation the way ical.js 2.2.1 does it: `ICAL.parse` (content lines →
//! jCal with per-type `fromICAL`) and `Component.toString()` (`stringify` with per-type
//! `toICAL`), plus the 75-octet refolding of `serializeCalendar` (apps/server/src/calendar/ical.ts).
//!
//! Strings are UTF-16 code units, like JS, because ical.js derives the start of a property value
//! from JS string lengths of the (already decoded) last parameter value. One-sided: `None`
//! whenever ical.js would throw or this port does not cover a construct (multi-valued
//! parameters, FLOAT, GEO, REQUEST-STATUS, property groups, odd BEGIN/END nesting).

type U = Vec<u16>;

fn u(s: &str) -> U {
    s.encode_utf16().collect()
}

fn index_of1(h: &[u16], c: char, from: usize) -> Option<usize> {
    let c = c as u16;
    (from..h.len()).find(|&i| h[i] == c)
}

/// `String.prototype.slice` with clamping.
fn sl(s: &[u16], a: usize, b: usize) -> &[u16] {
    let b = b.min(s.len());
    let a = a.min(b);
    &s[a..b]
}

fn lower_ascii(s: &[u16]) -> Option<U> {
    s.iter()
        .map(|&c| (c < 128).then(|| (c as u8).to_ascii_lowercase() as u16))
        .collect()
}

fn upper_ascii(s: &[u16]) -> Option<U> {
    s.iter()
        .map(|&c| (c < 128).then(|| (c as u8).to_ascii_uppercase() as u16))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prop {
    pub name: U,
    /// In `Object.entries` order (first insertion position, last value).
    pub params: Vec<(U, U)>,
    pub vtype: U,
    /// jCal values (after `fromICAL`); several for multi-valued properties.
    pub values: Vec<JVal>,
}

/// A jCal value as ical.js keeps it between `fromICAL` and `toICAL`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JVal {
    Str(U),
    /// integer (`parseInt`) as its `String()` form.
    Num(U),
    Bool(bool),
    /// recur data dict in key order: (lower-case key, value).
    Recur(Vec<(U, RecurVal)>),
    /// period parts.
    Period(Vec<U>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecurVal {
    Str(U),
    Num(i64),
    List(Vec<RecurVal>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Comp {
    pub name: U,
    pub props: Vec<Prop>,
    pub subs: Vec<Comp>,
}

impl Comp {
    pub fn new(name: &str) -> Comp {
        Comp {
            name: u(name),
            props: Vec::new(),
            subs: Vec::new(),
        }
    }
    pub fn first(&self, name: &str) -> Option<&Prop> {
        let n = u(name);
        self.props.iter().find(|p| p.name == n)
    }
    pub fn name_str(&self) -> String {
        String::from_utf16_lossy(&self.name)
    }
}

struct PropDesign {
    default_type: &'static str,
    multi: bool,
}

fn prop_design(name: &str) -> Option<Option<PropDesign>> {
    let d = |t, multi| {
        Some(Some(PropDesign {
            default_type: t,
            multi,
        }))
    };
    match name {
        "categories" | "resources" => d("text", true),
        "url" | "attach" | "tzurl" => d("uri", false),
        "version" | "uid" | "action" | "calscale" | "class" | "comment" | "contact"
        | "description" | "location" | "method" | "prodid" | "related-to" | "status"
        | "summary" | "transp" | "tzid" | "tzname" => d("text", false),
        "attendee" | "organizer" => d("cal-address", false),
        "completed" | "created" | "dtstamp" | "last-modified" => d("date-time", false),
        "dtend" | "dtstart" | "due" | "recurrence-id" => d("date-time", false),
        "duration" => d("duration", false),
        "exdate" => d("date-time", true),
        "rdate" => d("date-time", true),
        "exrule" | "rrule" => d("recur", false),
        "freebusy" => d("period", true),
        "percent-complete" | "priority" | "repeat" | "sequence" => d("integer", false),
        "trigger" => d("duration", false),
        "tzoffsetfrom" | "tzoffsetto" => d("utc-offset", false),
        // structured values (geo: float;float, request-status: text;text) are not ported
        "geo" | "request-status" => None,
        _ => Some(None),
    }
}

// ---------------------------------------------------------------- value types

fn text_from(v: &[u16]) -> U {
    if !v.contains(&(b'\\' as u16)) {
        return v.to_vec();
    }
    let mut out = Vec::with_capacity(v.len());
    let mut i = 0;
    while i < v.len() {
        if v[i] == b'\\' as u16 && i + 1 < v.len() {
            let n = v[i + 1];
            let rep = match n {
                0x5c => Some(0x5c),
                0x3b => Some(0x3b),
                0x2c => Some(0x2c),
                0x6e | 0x4e => Some(0x0a),
                _ => None,
            };
            if let Some(r) = rep {
                out.push(r);
                i += 2;
                continue;
            }
        }
        out.push(v[i]);
        i += 1;
    }
    out
}

fn text_to(v: &[u16]) -> U {
    let mut out = Vec::with_capacity(v.len());
    for &c in v {
        match c {
            0x5c => out.extend([0x5c, 0x5c]),
            0x3b => out.extend([0x5c, 0x3b]),
            0x2c => out.extend([0x5c, 0x2c]),
            0x0a => out.extend([0x5c, 0x6e]),
            _ => out.push(c),
        }
    }
    out
}

fn cat(parts: &[&[u16]]) -> U {
    parts.concat()
}

fn date_from(v: &[u16]) -> U {
    // design.strict is true in ical.js 2.2.1: no date-time detour.
    cat(&[sl(v, 0, 4), &u("-"), sl(v, 4, 6), &u("-"), sl(v, 6, 8)])
}

fn datetime_from(v: &[u16]) -> U {
    let mut r = cat(&[
        sl(v, 0, 4),
        &u("-"),
        sl(v, 4, 6),
        &u("-"),
        sl(v, 6, 8),
        &u("T"),
        sl(v, 9, 11),
        &u(":"),
        sl(v, 11, 13),
        &u(":"),
        sl(v, 13, 15),
    ]);
    if v.get(15) == Some(&(b'Z' as u16)) {
        r.push(b'Z' as u16);
    }
    r
}

fn date_to(v: &[u16]) -> U {
    match v.len() {
        10 => cat(&[sl(v, 0, 4), sl(v, 5, 7), sl(v, 8, 10)]),
        n if n >= 19 => datetime_to(v),
        _ => v.to_vec(),
    }
}

fn datetime_to(v: &[u16]) -> U {
    match v.len() {
        n if n >= 19 => {
            let mut r = cat(&[
                sl(v, 0, 4),
                sl(v, 5, 7),
                sl(v, 8, 13),
                sl(v, 14, 16),
                sl(v, 17, 19),
            ]);
            if v.get(19) == Some(&(b'Z' as u16)) {
                r.push(b'Z' as u16);
            }
            r
        }
        _ => v.to_vec(),
    }
}

fn is_duration_string(s: &[u16]) -> bool {
    s.first() == Some(&(b'P' as u16)) || s.get(1) == Some(&(b'P' as u16))
}

/// `parseInt(s)` (radix 10 unless a hex prefix, which defers) → `String(n)`.
fn parse_int(s: &[u16]) -> Option<U> {
    let t = String::from_utf16(s).ok()?;
    let t = t.trim_start_matches([' ', '\t', '\n', '\r', '\u{b}', '\u{c}']);
    if t.chars().next().is_some_and(|c| !c.is_ascii()) {
        return None; // other JS whitespace
    }
    let (neg, rest) = match t.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, t.strip_prefix('+').unwrap_or(t)),
    };
    if rest.starts_with("0x") || rest.starts_with("0X") {
        return None;
    }
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return Some(u("0")); // NaN → 0
    }
    if digits.len() > 15 {
        return None;
    }
    let n: i64 = digits.parse().ok()?;
    Some(u(&if neg && n != 0 { -n } else { n }.to_string()))
}

fn utc_offset_from(v: &[u16]) -> U {
    if v.len() < 6 {
        cat(&[sl(v, 0, 3), &u(":"), sl(v, 3, 5)])
    } else {
        cat(&[sl(v, 0, 3), &u(":"), sl(v, 3, 5), &u(":"), sl(v, 5, 7)])
    }
}

fn utc_offset_to(v: &[u16]) -> U {
    if v.len() < 7 {
        cat(&[sl(v, 0, 3), sl(v, 4, 6)])
    } else {
        cat(&[sl(v, 0, 3), sl(v, 4, 6), sl(v, 7, 9)])
    }
}

fn time_from(v: &[u16]) -> U {
    if v.len() < 6 {
        return v.to_vec();
    }
    let mut r = cat(&[sl(v, 0, 2), &u(":"), sl(v, 2, 4), &u(":"), sl(v, 4, 6)]);
    if v.get(6) == Some(&(b'Z' as u16)) {
        r.push(b'Z' as u16);
    }
    r
}

fn time_to(v: &[u16]) -> U {
    if v.len() < 8 {
        return v.to_vec();
    }
    let mut r = cat(&[sl(v, 0, 2), sl(v, 3, 5), sl(v, 6, 8)]);
    if v.get(8) == Some(&(b'Z' as u16)) {
        r.push(b'Z' as u16);
    }
    r
}

const DAYS: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

fn valid_byday(s: &str) -> bool {
    // /^([+-])?(5[0-3]|[1-4][0-9]|[1-9])?(SU|MO|TU|WE|TH|FR|SA)$/
    if s.len() < 2 || !DAYS.contains(&&s[s.len() - 2..]) {
        return false;
    }
    let p = &s[..s.len() - 2];
    let p = p.strip_prefix(['+', '-']).unwrap_or(p);
    match p.len() {
        0 => true,
        1 => matches!(p.as_bytes()[0], b'1'..=b'9'),
        2 => {
            let b = p.as_bytes();
            (b[0] == b'5' && matches!(b[1], b'0'..=b'3'))
                || (matches!(b[0], b'1'..=b'4') && b[1].is_ascii_digit())
        }
        _ => false,
    }
}

/// `strictParseInt` = `parseInt(s, 10)`, NaN throws.
fn strict_int(s: &str) -> Option<i64> {
    let t = s.trim_start_matches([' ', '\t', '\n', '\r', '\u{b}', '\u{c}']);
    if t.chars().next().is_some_and(|c| !c.is_ascii()) {
        return None;
    }
    let (neg, rest) = match t.strip_prefix('-') {
        Some(r) => (true, r),
        None => (false, t.strip_prefix('+').unwrap_or(t)),
    };
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() || digits.len() > 15 {
        return None;
    }
    let n: i64 = digits.parse().ok()?;
    Some(if neg { -n } else { n })
}

/// `Recur._stringToData(string, true)`.
fn recur_from(v: &[u16]) -> Option<JVal> {
    let s = String::from_utf16(v).ok()?;
    let mut dict: Vec<(U, RecurVal)> = Vec::new();
    let mut put = |k: &str, val: RecurVal| {
        let k = u(k);
        match dict.iter_mut().find(|(x, _)| *x == k) {
            Some(e) => e.1 = val,
            None => dict.push((k, val)),
        }
    };
    for part in s.split(';') {
        let mut it = part.split('=');
        let key = it.next()?;
        let value = it.next();
        if !key.is_ascii() || key.is_empty() || key.bytes().all(|b| b.is_ascii_digit()) {
            return None; // integer-like keys reorder JS objects
        }
        let uc = key.to_ascii_uppercase();
        let lc = key.to_ascii_lowercase();
        match uc.as_str() {
            "BYSECOND" | "BYMINUTE" | "BYHOUR" | "BYMONTHDAY" | "BYYEARDAY" | "BYWEEKNO"
            | "BYMONTH" | "BYSETPOS" | "BYDAY" => {
                let value = value?;
                let mut set: Vec<RecurVal> = Vec::new();
                for p in value.split(',') {
                    let item = if uc == "BYDAY" {
                        if !valid_byday(p) {
                            return None;
                        }
                        RecurVal::Str(u(p))
                    } else {
                        let (min, max) = match uc.as_str() {
                            "BYSECOND" => (0, 60),
                            "BYMINUTE" => (0, 59),
                            "BYHOUR" => (0, 23),
                            "BYMONTHDAY" => (-31, 31),
                            "BYYEARDAY" => (-366, 366),
                            "BYWEEKNO" => (-53, 53),
                            "BYMONTH" => (1, 12),
                            _ => (-366, 366),
                        };
                        let n = strict_int(p.strip_prefix('+').unwrap_or(p))?;
                        // the range check compares the original string coerced to a number
                        if let Ok(f) = p.trim().parse::<f64>() {
                            if f < min as f64 || f > max as f64 {
                                return None;
                            }
                        } else if !p
                            .bytes()
                            .all(|b| b.is_ascii_digit() || b == b'+' || b == b'-')
                        {
                            return None; // NaN coercions: keep out of scope
                        }
                        RecurVal::Num(n)
                    };
                    if !set.contains(&item) {
                        set.push(item);
                    }
                }
                let val = if set.len() == 1 {
                    set.remove(0)
                } else {
                    RecurVal::List(set)
                };
                put(&lc, val);
            }
            "FREQ" => {
                let value = value?;
                if ![
                    "SECONDLY", "MINUTELY", "HOURLY", "DAILY", "WEEKLY", "MONTHLY", "YEARLY",
                ]
                .contains(&value)
                {
                    return None;
                }
                put("freq", RecurVal::Str(u(value)));
            }
            "COUNT" => put("count", RecurVal::Num(strict_int(value?)?)),
            "INTERVAL" => put("interval", RecurVal::Num(strict_int(value?)?.max(1))),
            "UNTIL" => {
                let value = value?;
                let w = u(value);
                let v = if w.len() > 10 {
                    datetime_from(&w)
                } else {
                    date_from(&w)
                };
                put("until", RecurVal::Str(v));
            }
            "WKST" => {
                let value = value?;
                let i = DAYS.iter().position(|d| *d == value)?;
                put("wkst", RecurVal::Num(i as i64 + 1));
            }
            _ => put(&lc, RecurVal::Str(u(value?))),
        }
    }
    Some(JVal::Recur(dict))
}

fn recur_val_str(v: &RecurVal) -> U {
    match v {
        RecurVal::Str(s) => s.clone(),
        RecurVal::Num(n) => u(&n.to_string()),
        RecurVal::List(l) => {
            let parts: Vec<U> = l.iter().map(recur_val_str).collect();
            parts.join(&(b',' as u16))
        }
    }
}

fn recur_to(dict: &[(U, RecurVal)]) -> Option<U> {
    let mut out = U::new();
    for (k, val) in dict {
        let v = if *k == u("until") {
            let s = recur_val_str(val);
            if s.len() > 10 {
                datetime_to(&s)
            } else {
                date_to(&s)
            }
        } else if *k == u("wkst") {
            match val {
                RecurVal::Num(n) => u(DAYS.get((*n - 1) as usize)?),
                other => recur_val_str(other),
            }
        } else {
            recur_val_str(val)
        };
        out.extend(upper_ascii(k)?);
        out.push(b'=' as u16);
        out.extend(v);
        out.push(b';' as u16);
    }
    out.pop();
    Some(out)
}

/// `parse._parseValue(value, type)`.
fn from_ical(v: &[u16], t: &str) -> Option<JVal> {
    Some(match t {
        "text" => JVal::Str(text_from(v)),
        "date" => JVal::Str(date_from(v)),
        "date-time" => JVal::Str(datetime_from(v)),
        "integer" => JVal::Num(parse_int(v)?),
        "boolean" => JVal::Bool(v == u("TRUE").as_slice()),
        "utc-offset" => JVal::Str(utc_offset_from(v)),
        "time" => JVal::Str(time_from(v)),
        "recur" => recur_from(v)?,
        "period" => {
            let mut parts: Vec<U> = v
                .split(|&c| c == b'/' as u16)
                .map(<[u16]>::to_vec)
                .collect();
            parts[0] = datetime_from(&parts[0]);
            if parts.len() < 2 {
                return None; // parts[1] undefined: isValueString throws
            }
            if !is_duration_string(&parts[1]) {
                parts[1] = datetime_from(&parts[1]);
            }
            JVal::Period(parts)
        }
        "float" => return None,
        _ => JVal::Str(v.to_vec()), // uri, cal-address, binary, duration, unknown, x-types
    })
}

/// `stringify.value(value, type)`.
fn to_ical(v: &JVal, t: &str) -> Option<U> {
    Some(match (v, t) {
        (JVal::Str(s), "text") => text_to(s),
        (JVal::Str(s), "date") => date_to(s),
        (JVal::Str(s), "date-time") => datetime_to(s),
        (JVal::Str(s), "utc-offset") => utc_offset_to(s),
        (JVal::Str(s), "time") => time_to(s),
        (JVal::Num(n), _) => n.clone(),
        (JVal::Bool(b), _) => u(if *b { "TRUE" } else { "FALSE" }),
        (JVal::Recur(d), _) => recur_to(d)?,
        (JVal::Period(parts), _) => {
            let mut p = parts.clone();
            p[0] = datetime_to(&p[0]);
            if !is_duration_string(&p[1]) {
                p[1] = datetime_to(&p[1]);
            }
            p.join(&(b'/' as u16))
        }
        (JVal::Str(s), _) => s.clone(),
    })
}

// ---------------------------------------------------------------- parser

fn rfc6868_escape(v: &[u16]) -> U {
    let mut out = Vec::with_capacity(v.len());
    let mut i = 0;
    while i < v.len() {
        if v[i] == b'^' as u16 && i + 1 < v.len() {
            let r = match v[i + 1] {
                0x27 => Some(b'"' as u16),
                0x6e => Some(0x0a),
                0x5e => Some(b'^' as u16),
                _ => None,
            };
            if let Some(r) = r {
                out.push(r);
                i += 2;
                continue;
            }
        }
        out.push(v[i]);
        i += 1;
    }
    out
}

/// `parse._parseParameters(line, 0)` → (params, last value, last valuePos).
#[allow(clippy::type_complexity)]
fn parse_params(line: &[u16]) -> Option<(Vec<(U, U)>, Option<U>, i64)> {
    let mut last_param = 0usize;
    let mut pos: Option<usize> = Some(0);
    let mut result: Vec<(U, U)> = Vec::new();
    let mut value: Option<U> = None;
    let mut value_pos: i64 = -1;
    while let Some(p0) = pos {
        let Some(p) = index_of1(line, '=', p0 + 1) else {
            break;
        };
        let mut p = p;
        let name = sl(line, last_param + 1, p);
        if name.is_empty() {
            return None;
        }
        let lc = lower_ascii(name)?;
        let lcs = String::from_utf16(&lc).ok()?;
        if matches!(lcs.as_str(), "delegated-from" | "delegated-to" | "member") {
            return None; // multi-valued parameters
        }
        let raw: U;
        if line.get(p + 1) == Some(&(b'"' as u16)) {
            let vp = p + 2;
            value_pos = vp as i64;
            p = index_of1(line, '"', vp)?;
            raw = sl(line, vp, p).to_vec();
            let lp = index_of1(line, ';', p);
            let pv = index_of1(line, ':', p);
            match lp {
                None => pos = None,
                Some(l) if pv.is_some_and(|v| l > v) => pos = None,
                Some(l) => {
                    last_param = l;
                    pos = Some(p);
                }
            }
            if lp.is_none() || pos.is_none() {
                if let Some(l) = lp {
                    last_param = l;
                }
            }
        } else {
            let vp = p + 1;
            value_pos = vp as i64;
            let next = index_of1(line, ';', vp);
            let pv = index_of1(line, ':', vp);
            let end = match (next, pv) {
                (Some(n), Some(v)) if n > v => {
                    pos = None;
                    v
                }
                (None, v) => {
                    pos = None;
                    v.unwrap_or(line.len())
                }
                (Some(n), _) => {
                    last_param = n;
                    pos = Some(n);
                    n
                }
            };
            raw = sl(line, vp, end).to_vec();
        }
        let before = raw.len() as i64;
        let esc = rfc6868_escape(&raw);
        value_pos += before - esc.len() as i64;
        let v = if lcs == "sent-by" {
            esc
        } else {
            text_from(&esc)
        };
        match result.iter_mut().find(|(k, _)| *k == lc) {
            Some(e) => e.1 = v.clone(),
            None => result.push((lc, v.clone())),
        }
        value = Some(v);
    }
    Some((result, value, value_pos))
}

fn unescaped_index_of(buf: &[u16], delim: u16, from: usize) -> Option<usize> {
    let mut pos = from;
    loop {
        let p = index_of1(buf, delim as u8 as char, pos)?;
        if p > 0 && buf[p - 1] == b'\\' as u16 {
            pos = p + 1;
        } else {
            return Some(p);
        }
    }
}

fn handle_line(line: &[u16], stack: &mut Vec<Comp>, roots: &mut Vec<Comp>) -> Option<()> {
    let value_pos = index_of1(line, ':', 0);
    let mut param_pos = index_of1(line, ';', 0);
    if let (Some(p), Some(v)) = (param_pos, value_pos) {
        if p > v {
            param_pos = None;
        }
    }
    let (name, mut params, value): (U, Vec<(U, U)>, U);
    if let Some(pp) = param_pos {
        name = lower_ascii(&line[..pp])?;
        if name == u("begin") || name == u("end") {
            return None;
        }
        let (ps, last, vpos) = parse_params(&line[pp..])?;
        if vpos == -1 {
            return None;
        }
        let len = last.map_or(0, |v| v.len()) as i64;
        let last_index = len + vpos + pp as i64;
        if last_index < 0 {
            return None; // JS slice(negative) counts from the end: defer
        }
        let last_index = last_index as usize;
        let rel = index_of1(line, ':', last_index.min(line.len()))?;
        value = line[rel + 1..].to_vec();
        params = ps;
    } else {
        let vp = value_pos?;
        name = lower_ascii(&line[..vp])?;
        value = line[vp + 1..].to_vec();
        if name == u("begin") {
            let comp = Comp {
                name: lower_ascii(&value)?,
                props: Vec::new(),
                subs: Vec::new(),
            };
            stack.push(comp);
            return Some(());
        }
        if name == u("end") {
            let done = stack.pop()?;
            match stack.last_mut() {
                Some(parent) => parent.subs.push(done),
                None => roots.push(done),
            }
            return Some(());
        }
        params = Vec::new();
    }
    let comp = stack.last_mut()?; // a property outside any component: defer
    let ns = String::from_utf16(&name).ok()?;
    let design = prop_design(&ns)?;
    let mut vtype: Option<String> = None;
    if ns == "rdate" && !value.is_empty() {
        vtype = Some(
            if value.contains(&(b'/' as u16)) {
                "period"
            } else if value.contains(&(b'T' as u16)) {
                "date-time"
            } else {
                "date"
            }
            .to_owned(),
        );
    }
    let value_param = params.iter().position(|(k, _)| *k == u("value"));
    if vtype.is_none() {
        vtype = Some(match value_param {
            None => design
                .as_ref()
                .map_or("unknown", |d| d.default_type)
                .to_owned(),
            Some(i) => String::from_utf16(&lower_ascii(&params[i].1)?).ok()?,
        });
    }
    if let Some(i) = value_param {
        params.remove(i);
    }
    let vtype = vtype?;
    let multi = design.as_ref().is_some_and(|d| d.multi);
    let mut values = Vec::new();
    if multi {
        let mut last = 0;
        while let Some(p) = unescaped_index_of(&value, b',' as u16, last) {
            values.push(from_ical(&value[last..p], &vtype)?);
            last = p + 1;
        }
        values.push(from_ical(&value[last..], &vtype)?);
    } else {
        values.push(from_ical(&value, &vtype)?);
    }
    comp.props.push(Prop {
        name,
        params,
        vtype: u(&vtype),
        values,
    });
    Some(())
}

/// `ICAL.parse(text)` for one top-level component.
pub fn parse(text: &str) -> Option<Comp> {
    let buf = u(text);
    let is_blank = |c: u16| c == b' ' as u16 || c == b'\t' as u16;
    let mut last_pos = buf.iter().position(|&c| !is_blank(c))?;
    let len = buf.len();
    let mut line: Option<U> = None;
    let mut lines: Vec<U> = Vec::new();
    loop {
        let (pos, off) = match index_of1(&buf, '\n', last_pos) {
            Some(p) => {
                let pos = p + 1;
                (
                    pos,
                    if pos > 1 && buf[pos - 2] == b'\r' as u16 {
                        2
                    } else {
                        1
                    },
                )
            }
            None => (len, 0),
        };
        let first = buf.get(last_pos).copied();
        let end = pos.saturating_sub(off).max(last_pos.min(pos));
        if first.is_some_and(is_blank) {
            line.as_mut()?
                .extend_from_slice(sl(&buf, last_pos + 1, end));
        } else {
            if let Some(l) = line.take() {
                if !l.is_empty() {
                    lines.push(l);
                }
            }
            line = Some(sl(&buf, last_pos, end).to_vec());
        }
        last_pos = pos;
        if pos == len {
            break;
        }
    }
    let last = line?;
    let s = String::from_utf16(&last).ok()?;
    if s.chars().next().is_some_and(|c| !c.is_ascii())
        || s.chars().last().is_some_and(|c| !c.is_ascii())
    {
        return None; // JS trim() whitespace differs from Rust for non-ASCII
    }
    let t = u(s.trim_matches([' ', '\t', '\n', '\r', '\u{b}', '\u{c}']));
    if !t.is_empty() {
        lines.push(t);
    }
    let mut stack: Vec<Comp> = Vec::new();
    let mut roots: Vec<Comp> = Vec::new();
    for l in &lines {
        handle_line(l, &mut stack, &mut roots)?;
    }
    if !stack.is_empty() || roots.len() != 1 {
        return None;
    }
    roots.pop()
}

// ---------------------------------------------------------------- stringify

fn rfc6868_unescape(v: &[u16]) -> U {
    let mut out = Vec::with_capacity(v.len());
    for &c in v {
        match c {
            0x0a => out.extend(u("^n")),
            0x5e => out.extend(u("^^")),
            0x22 => out.extend(u("^'")),
            _ => out.push(c),
        }
    }
    out
}

fn prop_line(p: &Prop) -> Option<U> {
    let mut line = upper_ascii(&p.name)?;
    for (k, v) in &p.params {
        let mut val = rfc6868_unescape(v);
        if val
            .iter()
            .any(|&c| c == b',' as u16 || c == b':' as u16 || c == b';' as u16)
        {
            val = cat(&[&u("\""), &val, &u("\"")]);
        }
        line.push(b';' as u16);
        line.extend(upper_ascii(k)?);
        line.push(b'=' as u16);
        line.extend(val);
    }
    let ns = String::from_utf16(&p.name).ok()?;
    let vt = String::from_utf16(&p.vtype).ok()?;
    let design = prop_design(&ns)?;
    let default = design.as_ref().map_or("unknown", |d| d.default_type);
    if vt != default {
        line.extend(u(";VALUE="));
        line.extend(upper_ascii(&p.vtype)?);
    }
    line.push(b':' as u16);
    let parts = p
        .values
        .iter()
        .map(|v| to_ical(v, &vt))
        .collect::<Option<Vec<U>>>()?;
    line.extend(parts.join(&(b',' as u16)));
    Some(line)
}

/// `stringify.component` as unfolded lines.
pub fn lines(c: &Comp, out: &mut Vec<U>) -> Option<()> {
    let name = upper_ascii(&c.name)?;
    out.push(cat(&[&u("BEGIN:"), &name]));
    for p in &c.props {
        out.push(prop_line(p)?);
    }
    for s in &c.subs {
        lines(s, out)?;
    }
    out.push(cat(&[&u("END:"), &name]));
    Some(())
}

/// `ICAL.Component.fromString(c.toString())`: stringify, then parse again.
pub fn reparse(c: &Comp) -> Option<Comp> {
    let mut out = Vec::new();
    lines(c, &mut out)?;
    let text: U = out.join(&[13u16, 10][..]);
    parse(&String::from_utf16(&text).ok()?)
}

/// `serializeCalendar(root)`: unfolded lines refolded at 75 UTF-8 octets, CRLF, trailing CRLF.
pub fn serialize(root: &Comp) -> Option<String> {
    let mut out = Vec::new();
    lines(root, &mut out)?;
    let mut text = String::new();
    for l in out {
        let s = String::from_utf16(&l).ok()?;
        if s.contains(['\r', '\n']) {
            return None; // a raw line break (VALUE=…^n…): Node's unfold/split regexes apply
        }
        let (mut current, mut bytes) = (String::new(), 0usize);
        let mut parts: Vec<String> = Vec::new();
        for ch in s.chars() {
            let n = ch.len_utf8();
            if bytes + n > 75 {
                parts.push(std::mem::take(&mut current));
                current.push(' ');
                bytes = 1;
            }
            current.push(ch);
            bytes += n;
        }
        parts.push(current);
        text.push_str(&parts.join("\r\n"));
        text.push_str("\r\n");
    }
    Some(text)
}

pub fn text_prop(name: &str, value: &str) -> Prop {
    let design_type = match prop_design(name) {
        Some(Some(d)) => d.default_type,
        _ => "unknown",
    };
    Prop {
        name: u(name),
        params: Vec::new(),
        vtype: u(design_type),
        values: vec![JVal::Str(u(value))],
    }
}

// ---------------------------------------------------------------- export

const ITEM_COMPONENTS: [&str; 4] = ["vevent", "vtodo", "vjournal", "vfreebusy"];

fn first_prop<'a>(c: &'a Comp, name: &str) -> Option<&'a Prop> {
    let n = u(name);
    c.props.iter().find(|p| p.name == n)
}

/// `parseCalendar(text)` when it accepts; every rejection (Node answers 4xx) defers.
fn parse_calendar(text: &str) -> Option<Comp> {
    if text.len() > 2_000_000 {
        return None;
    }
    let root = parse(text)?;
    if root.name != u("vcalendar") {
        return None;
    }
    let version = first_prop(&root, "version")?;
    if version.vtype != u("text") || version.values.first() != Some(&JVal::Str(u("2.0"))) {
        return None;
    }
    if root.subs.len() > 2000 {
        return None;
    }
    // getTimeZoneByID walks the VTIMEZONEs reading each first TZID; one without a text TZID can
    // throw (TypeError) or compare a non-string: defer those calendars.
    let mut zone_ids: Vec<&U> = Vec::new();
    for c in root.subs.iter().filter(|c| c.name == u("vtimezone")) {
        let p = first_prop(c, "tzid")?;
        let Some(JVal::Str(id)) = p.values.first() else {
            return None;
        };
        if p.vtype != u("text") {
            return None;
        }
        zone_ids.push(id);
    }
    for c in &root.subs {
        if c.name == u("vtimezone") {
            continue;
        }
        let name = String::from_utf16(&c.name).ok()?;
        if !ITEM_COMPONENTS.contains(&name.as_str()) {
            return None;
        }
        let uid = first_prop(c, "uid")?;
        let t = String::from_utf16(&uid.vtype).ok()?;
        if !(t == "text" || t == "unknown") || !matches!(uid.values.first(), Some(JVal::Str(_))) {
            return None;
        }
        for pn in ["dtstart", "dtend", "due", "recurrence-id"] {
            let Some(p) = first_prop(c, pn) else { continue };
            let t = String::from_utf16(&p.vtype).ok()?;
            if p.values.is_empty() || !(t == "date" || t == "date-time") {
                continue;
            }
            // getFirstValue() decorates (Time.fromDateTimeString); only well-formed values are safe.
            let JVal::Str(v) = &p.values[0] else {
                return None;
            };
            let v = String::from_utf16(v).ok()?;
            let shape = if t == "date" {
                "dddd-dd-dd"
            } else {
                "dddd-dd-ddTdd:dd:dd"
            };
            let body = v
                .strip_suffix('Z')
                .filter(|_| t == "date-time")
                .unwrap_or(&v);
            if body.len() != shape.len()
                || !body.bytes().zip(shape.bytes()).all(|(c, m)| {
                    if m == b'd' {
                        c.is_ascii_digit()
                    } else {
                        c == m
                    }
                })
            {
                return None;
            }
            if let Some((_, tz)) = p.params.iter().find(|(k, _)| *k == u("tzid")) {
                if !zone_ids.contains(&tz) {
                    crate::ical::zone(&String::from_utf16(tz).ok()?)?;
                }
            }
        }
    }
    Some(root)
}

/// One stored calendar item for `exportCalendar` (profile `calendar`).
pub struct ExportItem<'a> {
    pub ical: &'a str,
    pub status: &'a str,
    pub deleted: bool,
    /// Fields the `native` profile reads: `kind`, `uid`, `start`, `timeZone` and, for a
    /// calculated provenance, `calculation.cutoff`.
    pub kind: &'a str,
    pub uid: &'a str,
    pub start: Option<&'a str>,
    pub time_zone: &'a str,
    pub cutoff: Option<&'a str>,
}

/// `valueTime(value, zone)` after `zonedInstant` where Node applies it: a real day stays a DATE;
/// an instant with Z/offset or a wall time (`YYYY-MM-DDTHH:MM:SS`, gaps and folds defer) in
/// `zone` becomes a UTC DATE-TIME with truncated seconds.
fn value_time_in(value: &str, zone: &str) -> Option<(&'static str, U)> {
    if value.len() == 10 {
        return value_time(value);
    }
    crate::ical::zone(zone)?; // zonedInstant checks the zone first
    if let Some(ts) = crate::tasks::parse_instant(value) {
        return Some(("date-time", utc_jcal(ts)?));
    }
    let b = value.as_bytes();
    // Only `YYYY-MM-DDTHH:MM:SS`: zonedInstant compares the formatted wall clock (with seconds)
    // to the input, so a shorter wall time never matches and Node answers 400.
    let shape = "dddd-dd-ddTdd:dd:dd";
    if b.len() != shape.len() {
        return None;
    }
    if !b.iter().zip(shape.bytes()).all(|(&c, m)| {
        if m == b'd' {
            c.is_ascii_digit()
        } else {
            c == m
        }
    }) {
        return None;
    }
    let dt: jiff::civil::DateTime = value.parse().ok()?;
    if !(1000..=9999).contains(&dt.year()) {
        return None;
    }
    let iso = crate::ical::zoned_instant_local(dt, zone)?;
    Some(("date-time", utc_jcal(iso.parse().ok()?)?))
}

/// The VTODO `exportCalendar(…, "native")` builds from a deadline item's VEVENT.
fn native_todo(item: &ExportItem, c: &Comp) -> Option<Comp> {
    let mut todo = Comp::new("vtodo");
    for p in &c.props {
        let n = String::from_utf16(&p.name).ok()?;
        if !["dtstart", "dtend", "status", "transp"].contains(&n.as_str()) {
            todo.props.push(p.clone());
        }
    }
    // updatePropertyWithValue: the first UID keeps its params and type, the value is replaced.
    match todo.props.iter_mut().find(|p| p.name == u("uid")) {
        Some(p) => p.values = vec![JVal::Str(u(item.uid))],
        None => todo.props.push(text_prop("uid", item.uid)),
    }
    // `else if (item.start)`: an empty start adds no DUE.
    let due = match (item.cutoff, item.start.filter(|s| !s.is_empty())) {
        (Some(cutoff), _) => Some(value_time_in(cutoff, item.time_zone)?),
        (None, Some(start)) if start.len() == 10 => {
            let d: jiff::civil::Date = start.parse().ok()?;
            let next = d.tomorrow().ok()?;
            let iso = crate::ical::zoned_instant_local(
                next.to_datetime(jiff::civil::Time::midnight()),
                item.time_zone,
            )?;
            Some(("date-time", utc_jcal(iso.parse().ok()?)?))
        }
        (None, Some(start)) => Some(value_time_in(start, item.time_zone)?),
        (None, None) => None,
    };
    if let Some((t, v)) = due {
        todo.props.push(time_prop("due", t, v));
    }
    todo.props.push(text_prop(
        "status",
        match item.status {
            "completed" => "COMPLETED",
            "cancelled" => "CANCELLED",
            _ => "NEEDS-ACTION",
        },
    ));
    for a in c.subs.iter().filter(|s| s.name == u("valarm")) {
        todo.subs.push(reparse(a)?);
    }
    Some(todo)
}

/// `serializeCalendar(exportCalendar(items, profile))`; `None` defers to Node.
pub fn export_calendar(items: &[ExportItem], native: bool) -> Option<String> {
    let mut root = Comp::new("vcalendar");
    root.props.push(text_prop("version", "2.0"));
    root.props
        .push(text_prop("prodid", "-//Omni Legal Products//LAWOSS//EN"));
    let mut zones: Vec<(U, Vec<U>)> = Vec::new();
    for item in items.iter().filter(|i| !i.deleted) {
        let source = parse_calendar(item.ical)?;
        let series = source.subs.iter().any(|c| {
            c.name == u("vevent")
                && c.props
                    .iter()
                    .any(|p| p.name == u("rrule") || p.name == u("rdate"))
        });
        for c in &source.subs {
            if c.name == u("vtimezone") {
                let Some(JVal::Str(id)) = first_prop(c, "tzid").and_then(|p| p.values.first())
                else {
                    return None;
                };
                let mut definition = Vec::new();
                lines(c, &mut definition)?;
                if let Some((_, known)) = zones.iter().find(|(k, _)| k == id) {
                    if *known != definition {
                        return None; // 422 timezone_conflict stays in Node
                    }
                    continue;
                }
                zones.push((id.clone(), definition));
            }
            if native && item.kind == "deadline" && c.name == u("vevent") && !series {
                root.subs.push(native_todo(item, c)?);
            } else if !native && c.name == u("vtodo") {
                let mut event = Comp::new("vevent");
                let has_start = first_prop(c, "dtstart").is_some();
                for p in &c.props {
                    let n = String::from_utf16(&p.name).ok()?;
                    if ["completed", "percent-complete", "status"].contains(&n.as_str()) {
                        continue;
                    }
                    let mut q = p.clone();
                    if n == "due" {
                        q.name = u(if has_start { "dtend" } else { "dtstart" });
                    }
                    event.props.push(q);
                }
                event.props.push(text_prop("x-legalwork-kind", "deadline"));
                event
                    .props
                    .push(text_prop("x-legalwork-status", item.status));
                event.props.push(text_prop(
                    "status",
                    if item.status == "cancelled" {
                        "CANCELLED"
                    } else {
                        "CONFIRMED"
                    },
                ));
                for a in c.subs.iter().filter(|s| s.name == u("valarm")) {
                    event.subs.push(reparse(a)?);
                }
                root.subs.push(event);
            } else {
                root.subs.push(reparse(c)?);
            }
        }
    }
    if root.subs.is_empty() {
        root.subs.push(parse(
            "BEGIN:VTIMEZONE\r\nTZID:UTC\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\nTZOFFSETFROM:+0000\r\nTZOFFSETTO:+0000\r\nEND:STANDARD\r\nEND:VTIMEZONE",
        )?);
    }
    serialize(&root)
}

fn utc_jcal(ts: jiff::Timestamp) -> Option<U> {
    let z = ts.to_zoned(jiff::tz::TimeZone::UTC);
    (1000..=9999).contains(&z.year()).then(|| {
        u(&format!(
            "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
            z.year(),
            z.month(),
            z.day(),
            z.hour(),
            z.minute(),
            z.second()
        ))
    })
}

fn time_prop(name: &str, vtype: &str, value: U) -> Prop {
    Prop {
        name: u(name),
        params: Vec::new(),
        vtype: u(vtype),
        values: vec![JVal::Str(value)],
    }
}

/// `valueTime(value, "Europe/Berlin")` as (type, jCal value): a real `YYYY-MM-DD` day, or a strict
/// ISO instant with `Z`/offset (seconds truncated like `fromJSDate`). Local times defer.
fn value_time(value: &str) -> Option<(&'static str, U)> {
    if value.len() == 10 {
        let d: jiff::civil::Date = value.parse().ok()?;
        let b = value.as_bytes();
        if !(b[4] == b'-' && b[7] == b'-' && (1000..=9999).contains(&d.year())) {
            return None;
        }
        return Some(("date", u(value)));
    }
    Some(("date-time", utc_jcal(crate::tasks::parse_instant(value)?)?))
}

/// `itemCalendar(item)` for a dated task as `calendarExportItems` builds it (kind deadline,
/// Europe/Berlin, no reminders or attachments). `None` defers.
pub fn task_calendar(
    id: &str,
    title: &str,
    description: &str,
    due: &str,
    updated_ms: i64,
    item_status: &str,
) -> Option<String> {
    if updated_ms.unsigned_abs() > 8_640_000_000_000_000 {
        return None; // toISOString throws
    }
    let stamp = utc_jcal(jiff::Timestamp::from_millisecond(updated_ms).ok()?)?;
    let mut root = Comp::new("vcalendar");
    root.props.push(text_prop("version", "2.0"));
    root.props
        .push(text_prop("prodid", "-//Omni Legal Products//LAWOSS//EN"));
    let mut event = Comp::new("vevent");
    event
        .props
        .push(text_prop("uid", &format!("task-{id}@legalwork")));
    event.props.push(text_prop("summary", title));
    event.props.push(text_prop("description", description));
    event.props.push(Prop {
        name: u("sequence"),
        params: Vec::new(),
        vtype: u("integer"),
        values: vec![JVal::Num(u("0"))],
    });
    event
        .props
        .push(time_prop("dtstamp", "date-time", stamp.clone()));
    event
        .props
        .push(time_prop("last-modified", "date-time", stamp));
    let (t, v) = value_time(due)?;
    event.props.push(time_prop("dtstart", t, v));
    if due.len() == 10 {
        let d: jiff::civil::Date = due.parse().ok()?;
        let next = d.tomorrow().ok()?;
        if next.year() > 9999 {
            return None;
        }
        event.props.push(time_prop(
            "dtend",
            "date",
            u(&format!(
                "{:04}-{:02}-{:02}",
                next.year(),
                next.month(),
                next.day()
            )),
        ));
    }
    event.props.push(text_prop(
        "status",
        if item_status == "cancelled" {
            "CANCELLED"
        } else {
            "CONFIRMED"
        },
    ));
    event.props.push(text_prop("x-legalwork-kind", "deadline"));
    event
        .props
        .push(text_prop("x-legalwork-status", item_status));
    event
        .props
        .push(text_prop("x-legalwork-timezone", "Europe/Berlin"));
    root.subs.push(event);
    serialize(&root)
}
