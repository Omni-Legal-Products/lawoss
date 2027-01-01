//! Stage 2 of the iCalendar expansion port: `ICAL.RecurIterator` and `ICAL.RecurExpansion`
//! (ical.js 2.2.1) for the rule subset calendars in the firm actually use. The port is faithful
//! to the JS statement order, including the lazy normalisation of `ICAL.Time`: every field setter
//! only marks the time as pending and the next getter runs `_normalize()` (so 32 January read back
//! is 1 February, and whether a read happens between two writes changes the result).
//!
//! Supported (everything else returns `None`, the caller defers to Node):
//! FREQ=DAILY|WEEKLY|MONTHLY with INTERVAL, COUNT, UNTIL, WKST; BYDAY without ordinals for
//! DAILY/WEEKLY; BYMONTHDAY (non-zero, |n| <= 31) for MONTHLY. All ical.js zones here have UTC
//! offset 0 (floating, UTC, TZID without VTIMEZONE), so `compare` is a field comparison; times in an
//! embedded VTIMEZONE (stage 3, `ical_zone`) compare by `toUnixTime`.

/// `ICAL.Time` with its raw `_time` fields and `_pendingNormalization`.
#[derive(Debug, Clone, Copy)]
pub struct LTime {
    y: i64,
    mo: i64,
    d: i64,
    h: i64,
    mi: i64,
    s: i64,
    pub is_date: bool,
    pending: bool,
    /// `zone === Timezone.utcTimezone` (only `toString` differs; the offset is 0 either way).
    pub utc: bool,
    /// An embedded VTIMEZONE (`ical_zone` registry index, 1-based); 0 = offset 0.
    pub zone: u8,
}

pub fn is_leap(year: i64) -> bool {
    if year <= 1752 {
        year % 4 == 0
    } else {
        (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
    }
}

pub fn days_in_month(month: i64, year: i64) -> i64 {
    const D: [i64; 13] = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if !(1..=12).contains(&month) {
        return 30;
    }
    D[month as usize] + i64::from(month == 2 && is_leap(year))
}

const DIYPM: [[i64; 13]; 2] = [
    [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365],
    [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335, 366],
];

/// `Time.fromDayOfYear` → (year, month, day).
fn from_day_of_year(doy: i64, year: i64) -> (i64, i64, i64) {
    let (mut doy, mut year) = (doy, year);
    loop {
        let leap = usize::from(is_leap(year));
        if doy < 1 {
            year -= 1;
            doy += DIYPM[usize::from(is_leap(year))][12];
            continue;
        }
        if doy > DIYPM[leap][12] {
            doy -= DIYPM[leap][12];
            year += 1;
            continue;
        }
        for month in (0..12).rev() {
            if doy > DIYPM[leap][month] {
                return (year, month as i64 + 1, doy - DIYPM[leap][month]);
            }
        }
        unreachable!("doy >= 1 exceeds DIYPM[_][0] = 0");
    }
}

impl LTime {
    pub fn new(y: i64, mo: i64, d: i64, h: i64, mi: i64, s: i64, is_date: bool) -> Self {
        // `new Time(data)`: every field through its setter, then `isDate` (adjust when true).
        let mut t = LTime {
            y,
            mo,
            d,
            h,
            mi,
            s,
            is_date: false,
            pending: true,
            utc: false,
            zone: 0,
        };
        if is_date {
            t.adjust(0);
            t.is_date = true;
        }
        t
    }
    fn norm(&mut self) {
        if self.pending {
            if self.is_date {
                self.h = 0;
                self.mi = 0;
                self.s = 0;
            }
            self.adjust(0);
            self.pending = false;
        }
    }
    /// `adjust(aExtraDays, 0, 0, 0)`.
    pub fn adjust(&mut self, extra_days: i64) {
        let mut days_overflow = 0;
        if !self.is_date {
            let second = self.s;
            self.s = second % 60;
            let mut minutes_overflow = second / 60;
            if self.s < 0 {
                self.s += 60;
                minutes_overflow -= 1;
            }
            let minute = self.mi + minutes_overflow;
            self.mi = minute % 60;
            let mut hours_overflow = minute / 60;
            if self.mi < 0 {
                self.mi += 60;
                hours_overflow -= 1;
            }
            let hour = self.h + hours_overflow;
            self.h = hour % 24;
            days_overflow = hour / 24;
            if self.h < 0 {
                self.h += 24;
                days_overflow -= 1;
            }
        }
        let years_overflow = if self.mo > 12 {
            (self.mo - 1) / 12
        } else if self.mo < 1 {
            self.mo / 12 - 1
        } else {
            0
        };
        self.y += years_overflow;
        self.mo -= 12 * years_overflow;
        let mut day = self.d + extra_days + days_overflow;
        if day > 0 {
            loop {
                let dim = days_in_month(self.mo, self.y);
                if day <= dim {
                    break;
                }
                self.mo += 1;
                if self.mo > 12 {
                    self.y += 1;
                    self.mo = 1;
                }
                day -= dim;
            }
        } else {
            while day <= 0 {
                if self.mo == 1 {
                    self.y -= 1;
                    self.mo = 12;
                } else {
                    self.mo -= 1;
                }
                day += days_in_month(self.mo, self.y);
            }
        }
        self.d = day;
    }
    pub fn year(&mut self) -> i64 {
        self.norm();
        self.y
    }
    pub fn month(&mut self) -> i64 {
        self.norm();
        self.mo
    }
    pub fn day(&mut self) -> i64 {
        self.norm();
        self.d
    }
    pub fn hour(&mut self) -> i64 {
        self.norm();
        self.h
    }
    pub fn minute(&mut self) -> i64 {
        self.norm();
        self.mi
    }
    pub fn second(&mut self) -> i64 {
        self.norm();
        self.s
    }
    fn set_year(&mut self, v: i64) {
        self.y = v;
        self.pending = true;
    }
    fn set_month(&mut self, v: i64) {
        self.mo = v;
        self.pending = true;
    }
    fn set_day(&mut self, v: i64) {
        self.d = v;
        self.pending = true;
    }
    fn set_hour(&mut self, v: i64) {
        self.h = v;
        self.pending = true;
    }
    fn set_minute(&mut self, v: i64) {
        self.mi = v;
        self.pending = true;
    }
    /// `isDate = true`: adjusts first when the time was not a date yet.
    fn set_is_date(&mut self) {
        if !self.is_date {
            self.adjust(0);
        }
        self.is_date = true;
        self.pending = true;
    }
    /// `nthWeekDay(aDayOfWeek, aPos)` (Sunday-based day numbers).
    pub fn nth_week_day(&mut self, a_dow: i64, a_pos: i64) -> i64 {
        let (m, y) = (self.month(), self.year());
        let dim = days_in_month(m, y);
        let mut pos = a_pos;
        let mut start = 0;
        let mut other = self.clone_js();
        let mut weekday;
        if pos >= 0 {
            other.set_day(1);
            if pos != 0 {
                pos -= 1;
            }
            start = other.day();
            let start_dow = other.day_of_week(0);
            let mut offset = a_dow - start_dow;
            if offset < 0 {
                offset += 7;
            }
            start += offset;
            start -= a_dow;
            weekday = a_dow;
        } else {
            other.set_day(dim);
            let end_dow = other.day_of_week(0);
            pos += 1;
            weekday = end_dow - a_dow;
            if weekday < 0 {
                weekday += 7;
            }
            weekday = dim - weekday;
        }
        weekday += pos * 7;
        start + weekday
    }

    /// `isNthWeekDay(aDayOfWeek, aPos)`.
    pub fn is_nth_week_day(&mut self, a_dow: i64, a_pos: i64) -> bool {
        let dow = self.day_of_week(0);
        if a_pos == 0 && dow == a_dow {
            return true;
        }
        self.nth_week_day(a_dow, a_pos) == self.day()
    }

    fn set_second(&mut self, v: i64) {
        self.s = v;
        self.pending = true;
    }
    /// `clone()`: `new Time(this._time)` copies the raw fields and leaves them pending.
    pub fn clone_js(&self) -> Self {
        let mut t = *self;
        t.pending = true;
        t
    }
    /// Normalised (y, m, d, h, mi, s).
    pub fn fields(&mut self) -> (i64, i64, i64, i64, i64, i64) {
        self.norm();
        (self.y, self.mo, self.d, self.h, self.mi, self.s)
    }
    /// `toUnixTime()`: `Date.UTC` over the normalised fields minus `utcOffset()`.
    pub fn unix(&mut self) -> i64 {
        let f = self.fields();
        crate::ical_zone::utc_seconds(f) - crate::ical_zone::offset_of(self.zone, f)
    }
    /// `compare`: `toUnixTime` on both sides (a field comparison when both offsets are 0).
    pub fn compare(&mut self, other: &mut LTime) -> i8 {
        if self.zone != 0 || other.zone != 0 {
            let (a, b) = (self.unix(), other.unix());
            return match a.cmp(&b) {
                std::cmp::Ordering::Greater => 1,
                std::cmp::Ordering::Less => -1,
                std::cmp::Ordering::Equal => 0,
            };
        }
        let (a, b) = (self.fields(), other.fields());
        match a.cmp(&b) {
            std::cmp::Ordering::Greater => 1,
            std::cmp::Ordering::Less => -1,
            std::cmp::Ordering::Equal => 0,
        }
    }
    /// `dayOfWeek(aWeekStart)`; `first_dow` 0 means undefined (Sunday).
    pub fn day_of_week(&mut self, first_dow: i64) -> i64 {
        let first = if first_dow == 0 { 1 } else { first_dow };
        let (y, mo, d, ..) = self.fields();
        let m = mo + if mo < 3 { 12 } else { 0 };
        let yy = y - i64::from(mo < 3);
        let mut h = d + yy + ((m + 1) * 26) / 10 + yy / 4;
        h += (yy / 100) * 6 + yy / 400;
        ((h + 7 - first) % 7) + 1
    }
    pub fn day_of_year(&mut self) -> i64 {
        let (y, mo, d, ..) = self.fields();
        DIYPM[usize::from(is_leap(y))][(mo - 1) as usize] + d
    }
    fn start_doy_week(&mut self, first_dow: i64) -> i64 {
        let first = if first_dow == 0 { 1 } else { first_dow };
        let mut delta = self.day_of_week(0) - first;
        if delta < 0 {
            delta += 7;
        }
        self.day_of_year() - delta
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Freq {
    Minutely,
    Hourly,
    Daily,
    Weekly,
    Monthly,
    Yearly,
}

#[derive(Debug, Clone)]
pub struct Rule {
    pub freq: Freq,
    pub interval: i64,
    pub count: Option<i64>,
    pub until: Option<LTime>,
    pub wkst: i64,
    pub byday: Option<Vec<String>>,
    pub bymonthday: Option<Vec<i64>>,
    pub bymonth: Option<Vec<i64>>,
    pub bysetpos: Option<Vec<i64>>,
    pub byyearday: Option<Vec<i64>>,
    pub byweekno: Option<Vec<i64>>,
}

const DAYS: [&str; 7] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/// `ruleDayOfWeek(code, aWeekStart)` for the validated codes: (position, numeric day).
fn rule_dow(code: &str, wkst: i64) -> (i64, i64) {
    let name = &code[code.len() - 2..];
    let pos = code[..code.len() - 2]
        .trim_start_matches('+')
        .parse()
        .unwrap_or(0);
    (pos, ical_day_to_numeric(name, wkst))
}

fn dow_map(s: &str) -> i64 {
    DAYS.iter()
        .position(|d| *d == s)
        .map_or(0, |i| i as i64 + 1)
}

/// `Recur.icalDayToNumericDay(string, aWeekStart)`; 0 = undefined.
fn ical_day_to_numeric(s: &str, wkst: i64) -> i64 {
    let first = if wkst == 0 { 1 } else { wkst };
    ((dow_map(s) - first + 7) % 7) + 1
}

/// `Recur.numericDayToIcalDay(num)` with the default (Sunday) week start.
fn numeric_to_ical_day(num: i64) -> &'static str {
    let mut dow = num;
    if dow > 7 {
        dow -= 7;
    }
    DAYS[(dow - 1) as usize]
}

fn plain_int(v: &str) -> Option<i64> {
    (!v.is_empty() && v.len() <= 6 && v.bytes().all(|c| c.is_ascii_digit()))
        .then(|| v.parse().ok())?
}

/// `UNTIL` as `Time.fromString(fromICAL(value))`, strictly canonical.
fn parse_until(v: &str) -> Option<LTime> {
    let num = |r: std::ops::Range<usize>| plain_int(v.get(r)?);
    let (y, mo, d) = (num(0..4)?, num(4..6)?, num(6..8)?);
    if !(1000..=9999).contains(&y) || !(1..=12).contains(&mo) || d < 1 || d > days_in_month(mo, y) {
        return None;
    }
    if v.len() == 8 {
        return Some(LTime::new(y, mo, d, 0, 0, 0, true));
    }
    if !(v.len() == 15 || (v.len() == 16 && v.ends_with('Z'))) || v.as_bytes()[8] != b'T' {
        return None;
    }
    let (h, mi, s) = (num(9..11)?, num(11..13)?, num(13..15)?);
    if h > 23 || mi > 59 || s > 59 {
        return None;
    }
    Some(LTime::new(y, mo, d, h, mi, s, false))
}

/// `Time.weekOneStarts(aYear, aWeekStart)`.
fn week_one_starts(year: i64, wkst: i64) -> LTime {
    let mut t = LTime::new(year, 1, 1, 0, 0, 0, true);
    let dow = t.day_of_week(0);
    let wkst = if wkst == 0 { 2 } else { wkst };
    if dow > 5 {
        let d = t.day();
        t.set_day(d + 7);
    }
    if wkst > 5 {
        let d = t.day();
        t.set_day(d - 7);
    }
    let d = t.day();
    t.set_day(d - (dow - wkst));
    t
}

/// `Time#weekNumber(aWeekStart)`. The second value is false when the answer depends on the
/// embedded zone: `compare` then runs on `toUnixTime`, a positive offset puts a week-one start
/// before itself, and ical.js' process-wide `_wnCache` (keyed without the zone) makes the
/// result depend on earlier requests. The caller defers those.
pub(crate) fn week_number(t: &mut LTime, wkst: i64) -> (i64, bool) {
    let (year, ..) = t.fields();
    let mut dt = t.clone_js();
    dt.set_is_date();
    let (_, month, day, ..) = dt.fields();
    let mut exact = true;
    let mut cmp = |dt: &mut LTime, w: &mut LTime| {
        let zoned = dt.compare(w);
        let (a, b) = (dt.fields(), w.fields());
        let (a, b) = ((a.0, a.1, a.2), (b.0, b.1, b.2));
        let floating = match a.cmp(&b) {
            std::cmp::Ordering::Greater => 1,
            std::cmp::Ordering::Less => -1,
            std::cmp::Ordering::Equal => 0,
        };
        if (zoned < 0) != (floating < 0) {
            exact = false;
        }
        zoned
    };
    let mut isoyear = year;
    let mut week1;
    if month == 12 && day > 25 {
        week1 = week_one_starts(isoyear + 1, wkst);
        if cmp(&mut dt, &mut week1) < 0 {
            week1 = week_one_starts(isoyear, wkst);
        } else {
            isoyear += 1;
        }
    } else {
        week1 = week_one_starts(isoyear, wkst);
        if cmp(&mut dt, &mut week1) < 0 {
            isoyear -= 1;
            week1 = week_one_starts(isoyear, wkst);
        }
    }
    let _ = isoyear;
    let secs =
        crate::ical_zone::utc_seconds(dt.fields()) - crate::ical_zone::utc_seconds(week1.fields());
    let days_between = secs as f64 / 86400.0;
    ((days_between / 7.0).trunc() as i64 + 1, exact)
}

/// `Recur.fromString` for the supported subset.
pub fn parse_rule(value: &str) -> Option<Rule> {
    let mut seen: Vec<&str> = Vec::new();
    let mut rule = Rule {
        freq: Freq::Daily,
        interval: 1,
        count: None,
        until: None,
        wkst: 2,
        byday: None,
        bymonthday: None,
        bymonth: None,
        bysetpos: None,
        byyearday: None,
        byweekno: None,
    };
    let mut freq = None;
    for part in value.split(';') {
        let (k, v) = part.split_once('=')?;
        if v.contains('=') || seen.contains(&k) {
            return None;
        }
        seen.push(k);
        match k {
            "FREQ" => {
                freq = Some(match v {
                    "MINUTELY" => Freq::Minutely,
                    "HOURLY" => Freq::Hourly,
                    "DAILY" => Freq::Daily,
                    "WEEKLY" => Freq::Weekly,
                    "MONTHLY" => Freq::Monthly,
                    "YEARLY" => Freq::Yearly,
                    _ => return None,
                })
            }
            "INTERVAL" => rule.interval = plain_int(v)?.max(1),
            "COUNT" => rule.count = Some(plain_int(v).filter(|&n| n >= 1)?),
            "UNTIL" => rule.until = Some(parse_until(v)?),
            "WKST" => {
                if dow_map(v) == 0 {
                    return None;
                }
                rule.wkst = ical_day_to_numeric(v, 0);
            }
            "BYDAY" => {
                let mut days: Vec<String> = Vec::new();
                for d in v.split(',') {
                    // Plain day names, or an ordinal ±1..5 (YEARLY only, checked below).
                    let name = d.get(d.len().saturating_sub(2)..).unwrap_or("");
                    let prefix = &d[..d.len() - name.len()];
                    let ordinal_ok = prefix.is_empty()
                        || matches!(
                            prefix.trim_start_matches(['+', '-']),
                            "1" | "2" | "3" | "4" | "5"
                        ) && prefix.len() <= 2;
                    if dow_map(name) == 0 || !ordinal_ok {
                        return None;
                    }
                    if !days.iter().any(|x| x == d) {
                        days.push(d.to_owned());
                    }
                }
                rule.byday = Some(days);
            }
            "BYMONTHDAY" => {
                let mut days: Vec<i64> = Vec::new();
                for d in v.split(',') {
                    let n = match d.strip_prefix('-') {
                        Some(r) => -plain_int(r)?,
                        None => plain_int(d.strip_prefix('+').unwrap_or(d))?,
                    };
                    if n == 0 || n.abs() > 31 || d.len() > 3 {
                        return None;
                    }
                    if !days.contains(&n) {
                        days.push(n);
                    }
                }
                rule.bymonthday = Some(days);
            }
            "BYSETPOS" => {
                let mut pos: Vec<i64> = Vec::new();
                for m in v.split(',') {
                    let n = match m.strip_prefix('-') {
                        Some(r) => -plain_int(r)?,
                        None => plain_int(m.strip_prefix('+').unwrap_or(m))?,
                    };
                    if n.abs() > 366 || m.len() > 4 {
                        return None;
                    }
                    if !pos.contains(&n) {
                        pos.push(n);
                    }
                }
                rule.bysetpos = Some(pos);
            }
            "BYYEARDAY" => {
                // parseNumericValue(-366, 366); 0 (accepted by ical.js, a day before the year) defers.
                let mut days: Vec<i64> = Vec::new();
                for m in v.split(',') {
                    let n = match m.strip_prefix('-') {
                        Some(r) => -plain_int(r)?,
                        None => plain_int(m.strip_prefix('+').unwrap_or(m))?,
                    };
                    if n == 0 || n.abs() > 366 || m.len() > 4 {
                        return None;
                    }
                    if !days.contains(&n) {
                        days.push(n);
                    }
                }
                rule.byyearday = Some(days);
            }
            "BYWEEKNO" => {
                // parseNumericValue(-53, 53); the Set in `_stringToData` drops repeats.
                let mut weeks: Vec<i64> = Vec::new();
                for m in v.split(',') {
                    let n = match m.strip_prefix('-') {
                        Some(r) => -plain_int(r)?,
                        None => plain_int(m.strip_prefix('+').unwrap_or(m))?,
                    };
                    if n.abs() > 53 || m.len() > 3 {
                        return None;
                    }
                    if !weeks.contains(&n) {
                        weeks.push(n);
                    }
                }
                rule.byweekno = Some(weeks);
            }
            "BYMONTH" => {
                let mut months: Vec<i64> = Vec::new();
                for m in v.split(',') {
                    let n = plain_int(m).filter(|n| (1..=12).contains(n) && m.len() <= 2)?;
                    if !months.contains(&n) {
                        months.push(n);
                    }
                }
                rule.bymonth = Some(months);
            }
            _ => return None,
        }
    }
    rule.freq = freq?;
    let ordinals = rule
        .byday
        .as_ref()
        .is_some_and(|d| d.iter().any(|x| x.len() > 2));
    if (ordinals && !matches!(rule.freq, Freq::Yearly | Freq::Monthly))
        || (rule.bymonth.is_some()
            && !matches!(rule.freq, Freq::Yearly | Freq::Hourly | Freq::Minutely))
        || (rule.bysetpos.is_some()
            && !(rule.freq == Freq::Yearly || (rule.freq == Freq::Monthly && rule.byday.is_some())))
        // init(): BYYEARDAY only in YEARLY rules and never with BYMONTH/BYMONTHDAY (Error).
        || (rule.byyearday.is_some()
            && (rule.freq != Freq::Yearly || rule.bymonth.is_some() || rule.bymonthday.is_some()))
        // init(): BYWEEKNO never with BYMONTHDAY/BYYEARDAY, never in MONTHLY rules (Error).
        || (rule.byweekno.is_some()
            && (rule.freq == Freq::Monthly || rule.bymonthday.is_some() || rule.byyearday.is_some()))
    {
        return None;
    }
    match rule.freq {
        Freq::Daily | Freq::Weekly if rule.bymonthday.is_some() => return None,
        _ => {}
    }
    Some(rule)
}

fn normalize_by_month_day(year: i64, month: i64, rules: &[i64]) -> Vec<i64> {
    let dim = days_in_month(month, year);
    let mut out: Vec<i64> = Vec::new();
    for &r in rules {
        if r.abs() > dim {
            continue;
        }
        let rule = if r < 0 {
            dim + (r + 1)
        } else if r == 0 {
            continue;
        } else {
            r
        };
        if !out.contains(&rule) {
            out.push(rule);
        }
    }
    out.sort_unstable();
    out
}

/// `ICAL.RecurIterator` state.
pub struct RecurIterator {
    rule: Rule,
    dtstart: LTime,
    pub last: LTime,
    occurrence_number: i64,
    pub completed: bool,
    by_day: Vec<String>,
    by_day_idx: usize,
    by_week_no_idx: usize,
    by_month_day: Vec<i64>,
    by_month_day_idx: usize,
    def_second: i64,
    def_minute: i64,
    def_hour: i64,
    by_month: Vec<i64>,
    days: Vec<i64>,
    days_index: usize,
    /// ical.js threw an Error other than InvalidRecurrenceRuleError.
    failed: bool,
}

/// Errors ical.js throws (the caller defers: Node answers with an error or diverges).
pub struct Throw;

impl RecurIterator {
    pub fn new(rule: Rule, mut dtstart: LTime) -> Result<Self, Throw> {
        let (_, _, _, hour, minute, second) = dtstart.fields();
        let mut it = RecurIterator {
            last: dtstart.clone_js(),
            by_day: rule.byday.clone().unwrap_or_default(),
            by_month_day: rule.bymonthday.clone().unwrap_or_default(),
            by_month: rule.bymonth.clone().unwrap_or_default(),
            days: Vec::new(),
            days_index: 0,
            failed: false,
            rule,
            dtstart,
            occurrence_number: 0,
            completed: false,
            by_day_idx: 0,
            by_week_no_idx: 0,
            by_month_day_idx: 0,
            def_second: second,
            def_minute: minute,
            def_hour: hour,
        };
        if it.init().is_none() {
            it.completed = true; // InvalidRecurrenceRuleError
        }
        if it.failed {
            return Err(Throw); // any other Error propagates out of the ical.js constructor
        }
        Ok(it)
    }

    fn has_byday(&self) -> bool {
        self.rule.byday.is_some()
    }
    fn has_bymonthday(&self) -> bool {
        self.rule.bymonthday.is_some()
    }

    /// `init()`; `None` = InvalidRecurrenceRuleError.
    fn init(&mut self) -> Option<()> {
        // sort_byday_rules (the JS exchange sort, by week-start-relative day).
        let wkst = self.rule.wkst;
        for i in 0..self.by_day.len() {
            for j in 0..i {
                let one = rule_dow(&self.by_day[j], wkst).1;
                let two = rule_dow(&self.by_day[i], wkst).1;
                if one > two {
                    self.by_day.swap(i, j);
                }
            }
        }
        let mut dt = self.dtstart;
        self.last.set_second(self.def_second);
        self.last.set_minute(self.def_minute);
        self.last.set_hour(self.def_hour);
        // setup_defaults("BYMONTHDAY", "DAILY", dtstart.day)
        let day = match self.rule.freq {
            Freq::Minutely | Freq::Hourly | Freq::Daily | Freq::Weekly => dt.day(),
            Freq::Monthly | Freq::Yearly => {
                if self.by_month_day.is_empty() {
                    self.by_month_day = vec![dt.day()];
                }
                self.by_month_day[0]
            }
        };
        self.last.set_day(day);
        // setup_defaults("BYMONTH", "MONTHLY", dtstart.month): YEARLY expands (default list).
        if self.rule.freq == Freq::Yearly {
            if self.by_month.is_empty() {
                self.by_month = vec![dt.month()];
            }
            self.last.set_month(self.by_month[0]);
        } else {
            self.last.set_month(dt.month());
        }
        if self.rule.freq == Freq::Weekly {
            if self.has_byday() {
                let dow = ical_day_to_numeric(&self.by_day[0], wkst);
                let cur = self.last.day_of_week(wkst);
                let wkdy = dow - cur;
                if (cur < dow && wkdy >= 0) || wkdy < 0 {
                    let d = self.last.day();
                    self.last.set_day(d + wkdy);
                }
            } else {
                let name = numeric_to_ical_day(dt.day_of_week(0));
                self.by_day = vec![name.to_owned()];
            }
        }
        if self.rule.freq == Freq::Yearly {
            let until_year = match self.rule.until {
                Some(mut u) => u.year(),
                None => 20000,
            };
            while self.last.year() <= until_year {
                let y = self.last.year();
                self.expand_year_days(y);
                if !self.days.is_empty() {
                    break;
                }
                self.increment_year(self.rule.interval);
            }
            if self.days.is_empty() {
                return None;
            }
            if self.next_by_year_day() == 0
                && self.next_year() == 0
                && self.next_year() == 0
                && self.next_year() == 0
            {
                return None;
            }
        }
        if self.rule.freq == Freq::Monthly && self.has_byday() {
            let mut temp_last: Option<LTime> = None;
            let init_last = self.last.clone_js();
            let (m, y) = (self.last.month(), self.last.year());
            let mut dim = days_in_month(m, y);
            for code in self.by_day.clone() {
                self.last = init_last.clone_js();
                let (pos, dow) = rule_dow(&code, 0);
                let mut day_of_month = self.last.nth_week_day(dow, pos);
                if !(-5..=5).contains(&pos) {
                    self.failed = true;
                    return Some(());
                }
                if day_of_month > dim || day_of_month <= 0 {
                    let mut il = init_last.clone_js();
                    if temp_last.as_mut().is_some_and(|t| t.month() == il.month()) {
                        continue;
                    }
                    while day_of_month > dim || day_of_month <= 0 {
                        self.increment_month();
                        let (m, y) = (self.last.month(), self.last.year());
                        dim = days_in_month(m, y);
                        day_of_month = self.last.nth_week_day(dow, pos);
                    }
                }
                self.last.set_day(day_of_month);
                let earlier = match temp_last.as_mut() {
                    None => true,
                    Some(t) => self.last.compare(t) < 0,
                };
                if earlier {
                    temp_last = Some(self.last.clone_js());
                }
            }
            self.last = temp_last?.clone_js();
            if self.has_bymonthday() {
                self.by_day_and_month_day(true);
                if self.failed {
                    return Some(());
                }
            }
            let d = self.last.day();
            if d > dim || d == 0 {
                self.failed = true;
            }
        } else if self.rule.freq == Freq::Monthly && self.has_bymonthday() {
            self.last.set_day(1);
            let (y, m) = (self.last.year(), self.last.month());
            let cur = self.last.day();
            let parts = self.rule.bymonthday.clone().unwrap_or_default();
            let normalized: Vec<i64> = normalize_by_month_day(y, m, &parts)
                .into_iter()
                .filter(|&d| d >= cur)
                .collect();
            if let Some(&first) = normalized.first() {
                self.last.set_day(first);
                self.by_month_day = normalized;
            } else if self.next_month() == 0 && self.next_month() == 0 && self.next_month() == 0 {
                return None;
            }
        }
        Some(())
    }

    /// `next_second()`: BYSECOND always holds the one-element default list (EXPAND below SECONDLY).
    fn next_second(&mut self) -> i64 {
        self.last.set_second(self.def_second);
        1
    }

    /// `next_minute()`: MINUTELY increments (BYMINUTE contracts there), the rest reset the default.
    fn next_minute(&mut self) -> i64 {
        if self.next_second() == 0 {
            return 0;
        }
        if self.rule.freq == Freq::Minutely {
            self.increment_minute(self.rule.interval);
            return 0;
        }
        self.last.set_minute(self.def_minute);
        1
    }

    /// `next_hour()`: HOURLY increments; MINUTELY never calls it, the rest reset the default.
    fn next_hour(&mut self) -> i64 {
        if self.next_minute() == 0 {
            return 0;
        }
        if self.rule.freq == Freq::Hourly {
            self.increment_hour(self.rule.interval);
            return 0;
        }
        self.last.set_hour(self.def_hour);
        1
    }

    /// `increment_generic(inc, "minute", 60, "hour")` with the lazy getters/setters.
    fn increment_minute(&mut self, inc: i64) {
        let m = self.last.minute();
        self.last.set_minute(m + inc);
        let next_unit = self.last.minute() / 60;
        let m = self.last.minute();
        self.last.set_minute(m % 60);
        if next_unit != 0 {
            self.increment_hour(next_unit);
        }
    }

    /// `increment_generic(inc, "hour", 24, "monthday")`.
    fn increment_hour(&mut self, inc: i64) {
        let h = self.last.hour();
        self.last.set_hour(h + inc);
        let next_unit = self.last.hour() / 24;
        let h = self.last.hour();
        self.last.set_hour(h % 24);
        if next_unit != 0 {
            self.increment_monthday(next_unit);
        }
    }

    fn increment_monthday(&mut self, inc: i64) {
        for _ in 0..inc {
            let (m, y) = (self.last.month(), self.last.year());
            let dim = days_in_month(m, y);
            let d = self.last.day();
            self.last.set_day(d + 1);
            if self.last.day() > dim {
                let d = self.last.day();
                self.last.set_day(d - dim);
                self.increment_month();
            }
        }
    }

    fn increment_month(&mut self) {
        self.last.set_day(1);
        let add = if self.rule.freq == Freq::Monthly {
            self.rule.interval
        } else {
            1
        };
        let m = self.last.month();
        self.last.set_month(m + add);
        let m = self.last.month();
        self.last.set_month(m - 1);
        let years = self.last.month() / 12;
        let m = self.last.month();
        self.last.set_month(m % 12);
        let m = self.last.month();
        self.last.set_month(m + 1);
        if years != 0 {
            self.increment_year(years);
        }
        if self.has_bymonthday() {
            let (y, m) = (self.last.year(), self.last.month());
            let parts = self.rule.bymonthday.clone().unwrap_or_default();
            self.by_month_day = normalize_by_month_day(y, m, &parts);
        }
    }

    fn increment_year(&mut self, inc: i64) {
        self.last.set_day(1);
        let y = self.last.year();
        self.last.set_year(y + inc);
    }

    fn next_day(&mut self) {
        self.next_hour();
        let inc = if self.rule.freq == Freq::Daily {
            self.rule.interval
        } else {
            1
        };
        self.increment_monthday(inc);
    }

    fn next_weekday_by_week(&mut self) -> i64 {
        let mut end_of_data = 0;
        if self.next_hour() == 0 {
            return end_of_data;
        }
        if !self.has_byday() {
            return 1;
        }
        loop {
            self.by_day_idx += 1;
            if self.by_day_idx == self.by_day.len() {
                self.by_day_idx = 0;
                end_of_data = 1;
            }
            let mut dow = dow_map(&self.by_day[self.by_day_idx]);
            dow -= self.rule.wkst;
            if dow < 0 {
                dow += 7;
            }
            let (y, m, d, ..) = self.last.fields();
            let mut tt = LTime::new(y, m, d, 0, 0, 0, false);
            let start_of_week = tt.start_doy_week(self.rule.wkst);
            if dow + start_of_week < 1 && end_of_data == 0 {
                continue;
            }
            let (ny, nm, nd) = from_day_of_year(start_of_week + dow, self.last.year());
            self.last.set_year(ny);
            self.last.set_month(nm);
            self.last.set_day(nd);
            return end_of_data;
        }
    }

    fn next_week(&mut self) {
        if self.next_weekday_by_week() == 0 {
            return;
        }
        if let Some(weeks) = self.rule.byweekno.clone() {
            // ical.js "HACK should be first month of the year": 1 January + 7 × week, no INTERVAL.
            let mut end_of_data = false;
            self.by_week_no_idx += 1;
            if self.by_week_no_idx == weeks.len() {
                self.by_week_no_idx = 0;
                end_of_data = true;
            }
            self.last.set_month(1);
            self.last.set_day(1);
            let week_no = weeks[self.by_week_no_idx];
            let d = self.last.day();
            self.last.set_day(d + 7 * week_no);
            if end_of_data {
                self.increment_year(1);
            }
        } else {
            self.increment_monthday(7 * self.rule.interval);
        }
    }

    fn is_day_in_byday(&self, tt: &mut LTime) -> bool {
        for code in &self.by_day {
            let (pos, dow) = rule_dow(code, 0);
            let this_dow = tt.day_of_week(0);
            if (pos == 0 && dow == this_dow) || tt.nth_week_day(dow, pos) == tt.day() {
                return true;
            }
        }
        false
    }

    fn check_set_position(&self, pos: i64) -> bool {
        self.rule
            .bysetpos
            .as_ref()
            .is_some_and(|p| p.contains(&pos))
    }

    /// `_byDayAndMonthDay(isInit)`.
    fn by_day_and_month_day(&mut self, is_init: bool) -> i64 {
        let mut date_idx = 0usize;
        let mut data_is_valid = false;
        let mut last_day = self.last.day();
        let mut dim;
        let mut by_month_day: Vec<i64>;
        macro_rules! init_month {
            () => {{
                let (m, y) = (self.last.month(), self.last.year());
                dim = days_in_month(m, y);
                by_month_day = normalize_by_month_day(y, m, &self.by_month_day);
                let len = by_month_day.len();
                while date_idx < len
                    && by_month_day[date_idx] <= last_day
                    && !(is_init && by_month_day[date_idx] == last_day)
                    && date_idx + 1 < len
                {
                    date_idx += 1;
                }
            }};
        }
        init_month!();
        if is_init {
            last_day -= 1;
        }
        let mut months_counter = 48;
        while !data_is_valid && months_counter > 0 {
            months_counter -= 1;
            let date = last_day + 1;
            if date > dim {
                last_day = 0;
                self.increment_month();
                date_idx = 0;
                init_month!();
                continue;
            }
            let next = by_month_day.get(date_idx).copied();
            date_idx += 1;
            match next {
                Some(n) if n >= date => last_day = n,
                _ => {
                    last_day = 0;
                    self.increment_month();
                    date_idx = 0;
                    init_month!();
                    continue;
                }
            }
            for code in self.by_day.clone() {
                let (pos, dow) = rule_dow(&code, 0);
                self.last.set_day(last_day);
                if self.last.is_nth_week_day(dow, pos) {
                    data_is_valid = true;
                    break;
                }
            }
            if !data_is_valid && date_idx == by_month_day.len() {
                last_day = 0;
                self.increment_month();
                date_idx = 0;
                init_month!();
                continue;
            }
        }
        if months_counter <= 0 {
            self.failed = true; // "Malformed values in BYDAY combined with BYMONTHDAY parts"
        }
        i64::from(data_is_valid)
    }

    fn next_month(&mut self) -> i64 {
        let mut data_valid = 1;
        if self.next_hour() == 0 {
            return data_valid;
        }
        if self.has_byday() && self.has_bymonthday() {
            data_valid = self.by_day_and_month_day(false);
        } else if self.has_byday() {
            let (m, y) = (self.last.month(), self.last.year());
            let dim = days_in_month(m, y);
            let (mut setpos, mut setpos_total) = (0i64, 0i64);
            let has_setpos = self.rule.bysetpos.is_some();
            if has_setpos {
                let last_day = self.last.day();
                for day in 1..=dim {
                    self.last.set_day(day);
                    let mut t = self.last;
                    if self.is_day_in_byday(&mut t) {
                        setpos_total += 1;
                        if day <= last_day {
                            setpos += 1;
                        }
                    }
                    self.last = t;
                }
                self.last.set_day(last_day);
            }
            data_valid = 0;
            let mut day = self.last.day() + 1;
            while day <= dim {
                self.last.set_day(day);
                let mut t = self.last;
                let hit = self.is_day_in_byday(&mut t);
                self.last = t;
                if hit {
                    let ok = !has_setpos || {
                        setpos += 1;
                        self.check_set_position(setpos)
                            || self.check_set_position(setpos - setpos_total - 1)
                    };
                    if ok {
                        data_valid = 1;
                        break;
                    }
                }
                day += 1;
            }
            if day > dim {
                self.last.set_day(1);
                self.increment_month();
                let mut t = self.last;
                let hit = self.is_day_in_byday(&mut t);
                self.last = t;
                data_valid = i64::from(hit && (!has_setpos || self.check_set_position(1)));
            }
        } else if self.has_bymonthday() {
            self.by_month_day_idx += 1;
            if self.by_month_day_idx >= self.by_month_day.len() {
                self.by_month_day_idx = 0;
                self.increment_month();
                if self.by_month_day_idx >= self.by_month_day.len() {
                    return 0;
                }
            }
            let (m, y) = (self.last.month(), self.last.year());
            let dim = days_in_month(m, y);
            let mut day = self.by_month_day[self.by_month_day_idx];
            if day < 0 {
                day = dim + day + 1;
            }
            if day > dim {
                self.last.set_day(1);
                data_valid = 0; // is_day_in_byday without BYDAY data
            } else {
                self.last.set_day(day);
            }
        } else {
            self.increment_month();
            let (m, y) = (self.last.month(), self.last.year());
            let dim = days_in_month(m, y);
            if self.by_month_day[0] > dim {
                data_valid = 0;
            } else {
                self.last.set_day(self.by_month_day[0]);
            }
        }
        data_valid
    }

    fn next_year(&mut self) -> i64 {
        if self.next_hour() == 0 {
            return 0;
        }
        let wrap = self.days.is_empty() || {
            self.days_index += 1;
            self.days_index == self.days.len()
        };
        if wrap {
            self.days_index = 0;
            self.increment_year(self.rule.interval);
            if self.has_bymonthday() {
                let (y, m) = (self.last.year(), self.last.month());
                let parts = self.rule.bymonthday.clone().unwrap_or_default();
                self.by_month_day = normalize_by_month_day(y, m, &parts);
            }
            let y = self.last.year();
            self.expand_year_days(y);
            if self.days.is_empty() {
                return 0;
            }
        }
        self.next_by_year_day()
    }

    fn next_by_year_day(&mut self) -> i64 {
        let mut doy = self.days[self.days_index];
        let mut year = self.last.year();
        if doy.abs() == 366 && !is_leap(self.last.year()) {
            return 0;
        }
        if doy < 1 {
            doy += 1;
            year += 1;
        }
        let (_, m, d) = from_day_of_year(doy, year);
        self.last.set_day(d);
        self.last.set_month(m);
        1
    }

    fn expand_by_day(&self, year: i64) -> Vec<i64> {
        let mut tmp = self.last.clone_js();
        tmp.set_year(year);
        tmp.set_month(1);
        tmp.set_day(1);
        tmp.set_is_date();
        let start_dow = tmp.day_of_week(0);
        tmp.set_month(12);
        tmp.set_day(31);
        tmp.set_is_date();
        let end_dow = tmp.day_of_week(0);
        let end_year_day = tmp.day_of_year();
        let mut out = Vec::new();
        for code in &self.by_day {
            let (mut pos, dow) = rule_dow(code, 0);
            if pos == 0 {
                let mut doy = ((dow + 7 - start_dow) % 7) + 1;
                while doy <= end_year_day {
                    out.push(doy);
                    doy += 7;
                }
            } else if pos > 0 {
                let first = if dow >= start_dow {
                    dow - start_dow + 1
                } else {
                    dow - start_dow + 8
                };
                out.push(first + (pos - 1) * 7);
            } else {
                pos = -pos;
                let last = if dow <= end_dow {
                    end_year_day - end_dow + dow
                } else {
                    end_year_day - end_dow + dow - 7
                };
                out.push(last - (pos - 1) * 7);
            }
        }
        out
    }

    /// `expand_year_days(aYear)` for the part combinations without BYWEEKNO/BYYEARDAY/BYSETPOS.
    fn expand_year_days(&mut self, year: i64) {
        self.days = Vec::new();
        let (has_day, has_md, has_m) = (
            self.has_byday(),
            self.has_bymonthday(),
            self.rule.bymonth.is_some(),
        );
        let doy_of = |y: i64, m: i64, d: i64| {
            let mut t = LTime::new(y, m, d, 0, 0, 0, true);
            t.day_of_year()
        };
        let mut has_m = has_m;
        let mut has_wn = self.rule.byweekno.is_some();
        if has_m && has_wn {
            // ical.js reuses `monthIdx` in the inner week loop and indexes `validWeeks` by the
            // position in BYWEEKNO, not by the week number.
            let weeks = self.rule.byweekno.clone().unwrap_or_default();
            let wkst = self.rule.wkst;
            let mut valid_weeks: Vec<i64> = Vec::new();
            let mut month_idx: i64 = 0;
            while month_idx < self.by_month.len() as i64 {
                let month = self.by_month[month_idx as usize];
                let mut t = LTime::new(year, month, 1, 0, 0, 0, true);
                let first_week = week_number(&mut t, wkst).0;
                let mut t = LTime::new(year, month, days_in_month(month, year), 0, 0, 0, true);
                let last_week = week_number(&mut t, wkst).0;
                month_idx = first_week;
                while month_idx < last_week {
                    valid_weeks.push(month_idx);
                    month_idx += 1;
                }
                month_idx += 1;
            }
            let mut valid = true;
            for (week_idx, &weekno) in weeks.iter().enumerate() {
                if !valid {
                    break;
                }
                valid = weekno < 52 && valid_weeks.contains(&(week_idx as i64));
            }
            if valid {
                has_m = false;
            } else {
                has_wn = false;
            }
        }
        if has_wn {
            // BYWEEKNO alone (and with BYMONTHDAY, rejected earlier) adds no days.
            if has_day && !has_m && !has_md {
                let first = self.rule.byweekno.as_ref().and_then(|w| w.first().copied());
                for day in self.expand_by_day(year) {
                    let (y, m, d) = from_day_of_year(day, year);
                    let mut tt = LTime::new(y, m, d, 0, 0, 0, true);
                    let weekno = week_number(&mut tt, self.rule.wkst).0;
                    // `indexOf(weekno)` as a condition: -1 (missing) keeps the day, 0 drops it.
                    if Some(weekno) != first {
                        self.days.push(day);
                    }
                }
            }
            let diy = if is_leap(year) { 366 } else { 365 };
            self.days
                .sort_by_key(|&a| if a < 0 { a + diy + 1 } else { a });
            return;
        }
        // BYYEARDAY (parse_rule guarantees no BYMONTH/BYMONTHDAY next to it).
        if let Some(yd) = self.rule.byyearday.clone() {
            if has_day {
                let diy = if is_leap(year) { 366 } else { 365 };
                let expanded = self.expand_by_day(year);
                for mut doy in yd {
                    if doy < 0 {
                        doy += diy + 1;
                    }
                    if expanded.contains(&doy) {
                        self.days.push(doy);
                    }
                }
            } else {
                self.days.extend(yd);
            }
            let diy = if is_leap(year) { 366 } else { 365 };
            self.days
                .sort_by_key(|&a| if a < 0 { a + diy + 1 } else { a });
            return;
        }
        match (has_day, has_md, has_m) {
            (false, false, false) => {
                let mut t1 = self.dtstart.clone_js();
                t1.set_year(self.last.year());
                self.days.push(t1.day_of_year());
            }
            (false, false, true) => {
                for &month in &self.by_month {
                    let mut t2 = self.dtstart.clone_js();
                    t2.set_year(year);
                    t2.set_month(month);
                    t2.set_is_date();
                    self.days.push(t2.day_of_year());
                }
            }
            (false, true, false) => {
                for &md in &self.by_month_day.clone() {
                    let mut t3 = self.dtstart.clone_js();
                    let mut monthday = md;
                    if monthday < 0 {
                        let dim = days_in_month(t3.month(), year);
                        monthday += dim + 1;
                    }
                    t3.set_day(monthday);
                    t3.set_year(year);
                    t3.set_is_date();
                    self.days.push(t3.day_of_year());
                }
            }
            (false, true, true) => {
                for &month in &self.by_month {
                    let dim = days_in_month(month, year);
                    for &md in &self.by_month_day {
                        let monthday = if md < 0 { md + dim + 1 } else { md };
                        self.days.push(doy_of(year, month, monthday));
                    }
                }
            }
            (true, false, false) => {
                let days = self.expand_by_day(year);
                self.days.extend(days);
            }
            (true, false, true) => {
                for &month in &self.by_month {
                    let dim = days_in_month(month, year);
                    let mut t = LTime::new(year, month, 1, 0, 0, 0, true);
                    let first_dow = t.day_of_week(0);
                    let doy_offset = t.day_of_year() - 1;
                    t.set_day(dim);
                    let last_dow = t.day_of_week(0);
                    if self.rule.bysetpos.is_some() {
                        let mut by_month_day = Vec::new();
                        for day in 1..=dim {
                            t.set_day(day);
                            if self.is_day_in_byday(&mut t) {
                                by_month_day.push(day);
                            }
                        }
                        let n = by_month_day.len() as i64;
                        for (i, &day) in by_month_day.iter().enumerate() {
                            let i = i as i64;
                            if self.check_set_position(i + 1) || self.check_set_position(i - n) {
                                self.days.push(doy_offset + day);
                            }
                        }
                        continue;
                    }
                    for code in &self.by_day {
                        let (pos, dow) = rule_dow(code, 0);
                        let first_matching = ((dow + 7 - first_dow) % 7) + 1;
                        let last_matching = dim - ((last_dow + 7 - dow) % 7);
                        if pos == 0 {
                            let mut day = first_matching;
                            while day <= dim {
                                self.days.push(doy_offset + day);
                                day += 7;
                            }
                        } else if pos > 0 {
                            let md = first_matching + (pos - 1) * 7;
                            if md <= dim {
                                self.days.push(doy_offset + md);
                            }
                        } else {
                            let md = last_matching + (pos + 1) * 7;
                            if md > 0 {
                                self.days.push(doy_offset + md);
                            }
                        }
                    }
                }
                self.days.sort();
            }
            (true, true, with_month) => {
                for day in self.expand_by_day(year) {
                    let (_, m, d) = from_day_of_year(day, year);
                    if (!with_month || self.by_month.contains(&m)) && self.by_month_day.contains(&d)
                    {
                        self.days.push(day);
                    }
                }
            }
        }
        let diy = if is_leap(year) { 366 } else { 365 };
        self.days
            .sort_by_key(|&a| if a < 0 { a + diy + 1 } else { a });
    }

    fn check_contracting_rules(&mut self) -> bool {
        let sub_daily = matches!(self.rule.freq, Freq::Hourly | Freq::Minutely);
        if (self.rule.freq == Freq::Daily || sub_daily) && self.has_byday() {
            let name = numeric_to_ical_day(self.last.day_of_week(0));
            if !self.by_day.iter().any(|d| d == name) {
                return false;
            }
        }
        // BYMONTHDAY and BYMONTH contract below DAILY: the raw (or `increment_month`-normalised) list.
        if sub_daily && self.has_bymonthday() {
            let d = self.last.day();
            if !self.by_month_day.contains(&d) {
                return false;
            }
        }
        if sub_daily && self.rule.bymonth.is_some() {
            let m = self.last.month();
            if !self.by_month.contains(&m) {
                return false;
            }
        }
        if let Some(weeks) = self.rule.byweekno.clone() {
            if !matches!(self.rule.freq, Freq::Monthly | Freq::Yearly) {
                let (weekno, exact) = week_number(&mut self.last, self.rule.wkst);
                if !exact {
                    self.failed = true;
                    return true;
                }
                return weeks.contains(&weekno);
            }
        }
        true
    }

    /// `next(again)`; `Ok(None)` = completed, `Err` = ical.js throws.
    pub fn next(&mut self, again: bool) -> Result<Option<LTime>, Throw> {
        let mut before = self.last.clone_js();
        if self.rule.count.is_some_and(|c| self.occurrence_number >= c)
            || self
                .rule
                .until
                .is_some_and(|mut u| self.last.compare(&mut u) > 0)
        {
            self.completed = true;
        }
        if self.completed {
            return Ok(None);
        }
        let mut dtstart = self.dtstart;
        if self.occurrence_number == 0 && self.last.compare(&mut dtstart) >= 0 {
            self.occurrence_number += 1;
            return Ok(Some(self.last));
        }
        let mut invalid_count = 0;
        let mut guard = 0u32;
        loop {
            // ical.js loops forever on rules that never match (DAILY;INTERVAL=7;BYDAY=<other day>):
            // Node hangs there (PR #884 patches ical.js to stop after 10^6 iterations with a 422);
            // Rust stops at the same limit and defers.
            guard += 1;
            if guard > 1_000_000 {
                return Err(Throw);
            }
            let mut valid = 1;
            match self.rule.freq {
                Freq::Minutely => {
                    self.next_minute();
                }
                Freq::Hourly => {
                    self.next_hour();
                }
                Freq::Daily => self.next_day(),
                Freq::Weekly => self.next_week(),
                Freq::Yearly => {
                    valid = self.next_year();
                    if valid != 0 {
                        invalid_count = 0;
                    } else {
                        invalid_count += 1;
                        if invalid_count == 28 {
                            self.completed = true;
                            return Ok(None);
                        }
                    }
                }
                Freq::Monthly => {
                    valid = self.next_month();
                    if valid != 0 {
                        invalid_count = 0;
                    } else {
                        invalid_count += 1;
                        if invalid_count == 336 {
                            self.completed = true;
                            return Ok(None);
                        }
                    }
                }
            }
            if self.failed {
                return Err(Throw);
            }
            let contracted = self.check_contracting_rules();
            if self.failed {
                return Err(Throw);
            }
            if contracted && self.last.compare(&mut dtstart) >= 0 && valid != 0 {
                break;
            }
        }
        if self.last.compare(&mut before) == 0 {
            if again {
                return Err(Throw);
            }
            self.next(true)?;
        }
        if self
            .rule
            .until
            .is_some_and(|mut u| self.last.compare(&mut u) > 0)
        {
            self.completed = true;
            Ok(None)
        } else {
            self.occurrence_number += 1;
            Ok(Some(self.last))
        }
    }
}

fn binsearch_insert(
    list: &mut [LTime],
    seek: &mut LTime,
    cmp: fn(&mut LTime, &mut LTime) -> i8,
) -> usize {
    if list.is_empty() {
        return 0;
    }
    let (mut low, mut high) = (0i64, list.len() as i64 - 1);
    let (mut mid, mut cmpval) = (0i64, 0i8);
    while low <= high {
        mid = low + (high - low) / 2;
        cmpval = cmp(seek, &mut list[mid as usize]);
        if cmpval < 0 {
            high = mid - 1;
        } else if cmpval > 0 {
            low = mid + 1;
        } else {
            break;
        }
    }
    if cmpval > 0 {
        (mid + 1) as usize
    } else {
        mid as usize
    }
}

fn plain_compare(a: &mut LTime, b: &mut LTime) -> i8 {
    a.compare(b)
}

fn compare_special(a: &mut LTime, b: &mut LTime) -> i8 {
    if !a.is_date && b.is_date {
        let (y, m, d, ..) = a.fields();
        return LTime::new(y, m, d, 0, 0, 0, true).compare(b);
    }
    a.compare(b)
}

/// `ICAL.RecurExpansion` for at most one RRULE plus RDATE and EXDATE values.
pub struct RecurExpansion {
    iter: Option<RecurIterator>,
    rule_dates: Vec<LTime>,
    rule_idx: usize,
    ex_dates: Vec<LTime>,
    ex_idx: usize,
    last: LTime,
}

/// `_extractDates`: insertion through `binsearchInsert` with `compare`.
fn sorted(values: Vec<LTime>) -> Vec<LTime> {
    let mut out: Vec<LTime> = Vec::new();
    for mut t in values {
        let idx = binsearch_insert(&mut out, &mut t, plain_compare);
        out.insert(idx, t);
    }
    out
}

impl RecurExpansion {
    pub fn new(
        rule: Option<Rule>,
        mut dtstart: LTime,
        rdates: Vec<LTime>,
        exdates: Vec<LTime>,
    ) -> Result<Self, Throw> {
        let mut last = dtstart.clone_js();
        let mut rule_dates = Vec::new();
        let mut rule_idx = 0;
        if !rdates.is_empty() {
            rule_dates = sorted(rdates);
            if rule_dates[0].compare(&mut dtstart) < 0 {
                last = rule_dates[0].clone_js();
            } else {
                rule_idx = binsearch_insert(&mut rule_dates, &mut last, plain_compare);
            }
        }
        let iter = match rule {
            Some(rule) => {
                let mut it = RecurIterator::new(rule, dtstart)?;
                it.next(false)?;
                Some(it)
            }
            None => None,
        };
        let mut ex_dates = sorted(exdates);
        let ex_idx = binsearch_insert(&mut ex_dates, &mut last, compare_special);
        Ok(RecurExpansion {
            iter,
            rule_dates,
            rule_idx,
            ex_dates,
            ex_idx,
            last,
        })
    }

    /// `next()`. A rule date equal to the rule's next occurrence is emitted twice, as in ical.js.
    pub fn next_occurrence(&mut self) -> Result<Option<LTime>, Throw> {
        let mut tries = 0;
        loop {
            tries += 1;
            if tries > 501 {
                return Err(Throw);
            }
            if self.iter.as_ref().is_some_and(|i| i.completed) {
                self.iter = None; // _nextRecurrenceIter drops completed iterators
            }
            let rule_date = self.rule_dates.get(self.rule_idx).copied();
            let take_rule = match (rule_date, self.iter.as_mut()) {
                (None, None) => return Ok(None),
                (None, Some(_)) => true,
                (Some(mut rd), Some(it)) => rd.compare(&mut it.last) > 0,
                (Some(_), None) => false,
            };
            let next = if take_rule {
                let it = self.iter.as_mut().ok_or(Throw)?;
                let n = it.last.clone_js();
                it.next(false)?;
                n
            } else {
                self.rule_idx += 1;
                rule_date.ok_or(Throw)?
            };
            self.last = next;
            if let Some(ex) = self.ex_dates.get_mut(self.ex_idx) {
                let c = compare_special(&mut self.last, ex);
                if c > 0 {
                    self.ex_idx += 1;
                }
                if c == 0 {
                    self.ex_idx += 1;
                    continue;
                }
            }
            return Ok(Some(self.last));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wn(y: i64, m: i64, d: i64, wkst: i64) -> i64 {
        week_number(&mut LTime::new(y, m, d, 0, 0, 0, true), wkst).0
    }

    #[test]
    fn iso_week_numbers_with_monday_start() {
        // ISO 8601: 2026 has 53 weeks, 2027-01-04 opens week 1, 2024-12-30 is week 1 of 2025.
        assert_eq!(wn(2027, 1, 1, 2), 53);
        assert_eq!(wn(2027, 1, 4, 2), 1);
        assert_eq!(wn(2024, 12, 30, 2), 1);
        assert_eq!(wn(2027, 6, 30, 2), 26);
    }

    #[test]
    fn byweekno_parsing_follows_ical_js_limits() {
        assert!(parse_rule("FREQ=YEARLY;BYWEEKNO=1,-53,+5,5")
            .is_some_and(|r| r.byweekno == Some(vec![1, -53, 5])));
        assert!(parse_rule("FREQ=YEARLY;BYWEEKNO=54").is_none());
        assert!(parse_rule("FREQ=MONTHLY;BYWEEKNO=1").is_none());
        assert!(parse_rule("FREQ=YEARLY;BYWEEKNO=1;BYMONTHDAY=1").is_none());
    }
}
