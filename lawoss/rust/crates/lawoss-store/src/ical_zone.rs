//! Stage 3 of the iCalendar expansion port: embedded VTIMEZONE definitions as ical.js 2.2.1
//! `ICAL.Timezone` evaluates them (`_expandComponent`, `_ensureCoverage`, `utcOffset`).
//!
//! ical.js keeps a hydrated zone per calendar root (cached across requests in Node's
//! `expandable` map) and `_ensureCoverage` appends the whole change list again whenever a later
//! year is asked for. Duplicated changes only matter to the fall-back branch of `utcOffset` when a
//! DAYLIGHT block lowers the offset, so such definitions are rejected by `ZoneDef::from_component`
//! (the caller defers) and the list here is always built once, without duplicates.
//!
//! The zones of the item being expanded live in a thread-local registry; `LTime.zone` is the
//! 1-based index into it (0 = floating, UTC or a TZID without definition: offset 0).

use crate::ical::Component;
use crate::ical_recur::{parse_rule, LTime, RecurIterator};
use std::cell::RefCell;

/// Normalised wall-clock fields (year, month, day, hour, minute, second).
type Fields = (i64, i64, i64, i64, i64, i64);
/// A parsed stamp: fields, is_date, utc.
type Stamp = (Fields, bool, bool);

#[derive(Debug, Clone, Copy)]
struct Change {
    y: i64,
    mo: i64,
    d: i64,
    h: i64,
    mi: i64,
    s: i64,
    is_daylight: bool,
    utc_offset: i64,
    prev_utc_offset: i64,
}

impl Change {
    fn key(&self) -> Fields {
        (self.y, self.mo, self.d, self.h, self.mi, self.s)
    }
    /// `Timezone.adjust_change(change, 0, 0, 0, seconds)` (`Time.prototype.adjust` on the fields).
    fn adjusted(mut self, seconds: i64) -> Change {
        let (y, mo, d, h, mi, s) = LTime::new(
            self.y,
            self.mo,
            self.d,
            self.h,
            self.mi,
            self.s + seconds,
            false,
        )
        .fields();
        (self.y, self.mo, self.d, self.h, self.mi, self.s) = (y, mo, d, h, mi, s);
        self
    }
}

/// One sub-block of a VTIMEZONE, validated up front.
#[derive(Debug, Clone)]
struct Block {
    is_daylight: bool,
    /// dtstart (floating local), tzoffsetto, tzoffsetfrom; `None` = `_expandComponent` skips it.
    core: Option<(Fields, i64, i64)>,
    /// First value of each RDATE: (fields, is_date, utc).
    rdates: Vec<Stamp>,
    rrule: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ZoneDef {
    blocks: Vec<Block>,
    changes: Vec<Change>,
    expanded_until: Option<i64>,
}

fn digits(s: &str) -> Option<i64> {
    (!s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())).then(|| s.parse().ok())?
}

/// `UtcOffset.fromString(fromICAL(v))` for `±HHMM`.
fn offset_seconds(v: &str) -> Option<i64> {
    let b = v.as_bytes();
    if b.len() != 5 || !(b[0] == b'+' || b[0] == b'-') {
        return None;
    }
    let (h, m) = (digits(&v[1..3])?, digits(&v[3..5])?);
    let factor = if b[0] == b'+' { 1 } else { -1 };
    Some(factor * (h * 3600 + m * 60))
}

/// A canonical DATE (`YYYYMMDD`) or floating/UTC DATE-TIME: (fields, is_date, utc).
fn stamp(v: &str) -> Option<Stamp> {
    let num = |r: std::ops::Range<usize>| digits(v.get(r)?);
    let (y, mo, d) = (num(0..4)?, num(4..6)?, num(6..8)?);
    if !(1000..=9999).contains(&y) || !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
        return None;
    }
    if v.len() == 8 {
        return Some(((y, mo, d, 0, 0, 0), true, false));
    }
    let utc = v.len() == 16 && v.ends_with('Z');
    if !(v.len() == 15 || utc) || v.as_bytes()[8] != b'T' {
        return None;
    }
    let (h, mi, s) = (num(9..11)?, num(11..13)?, num(13..15)?);
    if h > 23 || mi > 59 || s > 59 {
        return None;
    }
    Some(((y, mo, d, h, mi, s), false, utc))
}

impl ZoneDef {
    /// The VTIMEZONE as `new Timezone({ component })`; `None` for anything outside the port
    /// (the caller defers the item).
    pub fn from_component(c: &Component) -> Option<ZoneDef> {
        let mut blocks = Vec::new();
        for sub in &c.subs {
            if !(sub.name == "standard" || sub.name == "daylight") || !sub.subs.is_empty() {
                return None;
            }
            for p in &sub.props {
                let plain = matches!(
                    p.name.as_str(),
                    "dtstart" | "tzoffsetto" | "tzoffsetfrom" | "rrule" | "rdate"
                );
                if plain && !p.params.is_empty() {
                    return None;
                }
                if !plain
                    && !(p.name == "tzname" || p.name == "comment" || p.name.starts_with("x-"))
                {
                    return None;
                }
            }
            let first = |n: &str| sub.props.iter().find(|p| p.name == n);
            let is_daylight = sub.name == "daylight";
            let core = match (first("dtstart"), first("tzoffsetto"), first("tzoffsetfrom")) {
                (Some(ds), Some(to), Some(from)) => {
                    let (fields, is_date, utc) = stamp(&ds.value)?;
                    if is_date || utc {
                        return None;
                    }
                    let (to, from) = (offset_seconds(&to.value)?, offset_seconds(&from.value)?);
                    if is_daylight && to < from {
                        return None; // utcOffset's fall-back branch depends on duplicated changes
                    }
                    Some((fields, to, from))
                }
                _ => None,
            };
            let mut rdates = Vec::new();
            for p in sub.props.iter().filter(|p| p.name == "rdate") {
                // detectType: '/' is a PERIOD (defer); getFirstValue reads the first value only.
                if p.value.contains('/') {
                    return None;
                }
                let first_value = p.value.split(',').next()?;
                rdates.push(stamp(first_value)?);
            }
            let rrules: Vec<_> = sub.props.iter().filter(|p| p.name == "rrule").collect();
            if rrules.len() > 1 {
                return None;
            }
            let rrule = rrules.first().map(|p| p.value.clone());
            if let Some(r) = &rrule {
                parse_rule(r)?;
            }
            blocks.push(Block {
                is_daylight,
                core,
                rdates,
                rrule,
            });
        }
        Some(ZoneDef {
            blocks,
            changes: Vec::new(),
            expanded_until: None,
        })
    }

    /// `_expandComponent` for every block up to `end_year`, then the stable sort.
    fn expand(&mut self, end_year: i64) -> Option<()> {
        let mut changes = Vec::new();
        for b in &self.blocks {
            let Some((ds, to, from)) = b.core else {
                continue;
            };
            let base = |f: Fields| Change {
                y: f.0,
                mo: f.1,
                d: f.2,
                h: f.3,
                mi: f.4,
                s: f.5,
                is_daylight: b.is_daylight,
                utc_offset: to,
                prev_utc_offset: from,
            };
            if b.rrule.is_none() && b.rdates.is_empty() {
                changes.push(base(ds).adjusted(-from));
                continue;
            }
            for &(f, is_date, utc) in &b.rdates {
                let fields = if is_date {
                    (f.0, f.1, f.2, ds.3, ds.4, ds.5)
                } else {
                    f
                };
                // dtstart is floating; a DATE-TIME RDATE adjusts unless it is UTC.
                let c = base(fields);
                changes.push(if !is_date && utc {
                    c
                } else {
                    c.adjusted(-from)
                });
            }
            if let Some(r) = &b.rrule {
                let mut rule = parse_rule(r)?;
                // rrule.until in UTC moves by prevUtcOffset into local time.
                let until_utc = r.split(';').any(|p| {
                    p.len() > 6 && p[..6].eq_ignore_ascii_case("UNTIL=") && p.ends_with('Z')
                });
                if until_utc {
                    if let Some(u) = rule.until.as_mut() {
                        let (y, mo, d, h, mi, s) = u.fields();
                        *u = LTime::new(y, mo, d, h, mi, s + from, false);
                    }
                }
                let start = LTime::new(ds.0, ds.1, ds.2, ds.3, ds.4, ds.5, false);
                let mut it = RecurIterator::new(rule, start).ok()?;
                let mut steps = 0;
                while let Some(mut occ) = it.next(false).ok()? {
                    steps += 1;
                    if steps > 20_000 {
                        return None;
                    }
                    let f = occ.fields();
                    if f.0 > end_year {
                        break;
                    }
                    if occ.is_date {
                        return None;
                    }
                    changes.push(base(f).adjusted(-from));
                }
            }
        }
        changes.sort_by_key(Change::key);
        self.changes = changes;
        self.expanded_until = Some(end_year);
        Some(())
    }

    /// `_ensureCoverage(year)`: `max(year, Time.now().year) + EXTRA_COVERAGE`.
    fn ensure(&mut self, year: i64) -> Option<()> {
        if self.expanded_until.is_some_and(|e| e >= year) {
            return Some(());
        }
        let now = i64::from(jiff::Zoned::now().year());
        self.expand(year.max(now) + 5)
    }

    /// `Timezone.utcOffset(tt)` for normalised wall-clock fields.
    pub fn utc_offset(&mut self, tt: Fields) -> Option<i64> {
        self.ensure(tt.0)?;
        let changes = &self.changes;
        if changes.is_empty() {
            return Some(0);
        }
        // _findNearbyChange: binsearchInsert, clamped to the last index.
        let mut change_num = {
            let (mut low, mut high) = (0i64, changes.len() as i64 - 1);
            let (mut mid, mut cmp) = (0i64, std::cmp::Ordering::Equal);
            while low <= high {
                mid = low + (high - low) / 2;
                cmp = tt.cmp(&changes[mid as usize].key());
                match cmp {
                    std::cmp::Ordering::Less => high = mid - 1,
                    std::cmp::Ordering::Greater => low = mid + 1,
                    std::cmp::Ordering::Equal => break,
                }
            }
            let idx = if cmp == std::cmp::Ordering::Greater {
                mid + 1
            } else {
                mid
            };
            idx.min(changes.len() as i64 - 1)
        };
        let mut use_num: i64 = -1;
        let mut step = 1;
        loop {
            let c = changes[change_num as usize];
            let shifted = if c.utc_offset < c.prev_utc_offset {
                c.adjusted(c.utc_offset)
            } else {
                c.adjusted(c.prev_utc_offset)
            };
            if tt >= shifted.key() {
                use_num = change_num;
            } else {
                step = -1;
            }
            if step == -1 && use_num != -1 {
                break;
            }
            change_num += step;
            if change_num < 0 {
                return Some(0);
            }
            if change_num as usize >= changes.len() {
                break;
            }
        }
        let mut zone_change = changes[use_num as usize];
        if zone_change.utc_offset - zone_change.prev_utc_offset < 0 && use_num > 0 {
            let tmp = zone_change.adjusted(zone_change.prev_utc_offset);
            if tt < tmp.key() {
                let prev = changes[use_num as usize - 1];
                // want_daylight = false
                if zone_change.is_daylight && !prev.is_daylight {
                    zone_change = prev;
                }
            }
        }
        Some(zone_change.utc_offset)
    }
}

thread_local! {
    static ZONES: RefCell<Vec<ZoneDef>> = const { RefCell::new(Vec::new()) };
    static ZONE_IDS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    static FAILED: RefCell<bool> = const { RefCell::new(false) };
}

/// Installs the zones of one calendar root for the duration of the guard.
pub struct ZoneScope;

impl ZoneScope {
    pub fn install(defs: Vec<(String, ZoneDef)>) -> ZoneScope {
        let (ids, zones): (Vec<String>, Vec<ZoneDef>) = defs.into_iter().unzip();
        ZONE_IDS.with(|z| *z.borrow_mut() = ids);
        ZONES.with(|z| *z.borrow_mut() = zones);
        FAILED.with(|f| *f.borrow_mut() = false);
        ZoneScope
    }
    /// Whether an offset could not be computed (the caller must defer the whole result).
    pub fn failed(&self) -> bool {
        FAILED.with(|f| *f.borrow())
    }
}

impl Drop for ZoneScope {
    fn drop(&mut self) {
        ZONE_IDS.with(|z| z.borrow_mut().clear());
        ZONES.with(|z| z.borrow_mut().clear());
    }
}

/// `getTimeZoneByID(tzid)`: the 1-based index of the first definition with this TZID.
pub fn zone_index(tzid: &str) -> u8 {
    ZONE_IDS.with(|z| {
        z.borrow().iter().position(|id| id == tzid).map_or(0, |i| {
            // Never wrap to another zone: an index past u8 fails the scope (the caller defers).
            u8::try_from(i + 1).unwrap_or_else(|_| {
                FAILED.with(|f| *f.borrow_mut() = true);
                0
            })
        })
    })
}

/// `utcOffset()` of a time in zone `index` (0 = offset 0). A failure marks the scope failed.
pub fn offset_of(index: u8, tt: Fields) -> i64 {
    if index == 0 {
        return 0;
    }
    let r = ZONES.with(|z| {
        z.borrow_mut()
            .get_mut(index as usize - 1)
            .and_then(|def| def.utc_offset(tt))
    });
    r.unwrap_or_else(|| {
        FAILED.with(|f| *f.borrow_mut() = true);
        0
    })
}

/// `Date.UTC(y, m - 1, d, h, mi, s) / 1000` for normalised fields.
pub fn utc_seconds(tt: Fields) -> i64 {
    let (y, m, d) = (tt.0, tt.1, tt.2);
    // days from civil (proleptic Gregorian, as Date.UTC)
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    days * 86_400 + tt.3 * 3600 + tt.4 * 60 + tt.5
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zone_index_past_u8_fails_the_scope_instead_of_wrapping() {
        let ids: Vec<String> = (0..300).map(|i| format!("Z{i}")).collect();
        ZONE_IDS.with(|z| *z.borrow_mut() = ids);
        FAILED.with(|f| *f.borrow_mut() = false);
        assert_eq!(zone_index("Z0"), 1);
        assert_eq!(zone_index("Z254"), 255);
        assert!(!FAILED.with(|f| *f.borrow()));
        assert_eq!(zone_index("Z255"), 0);
        assert!(FAILED.with(|f| *f.borrow()));
        ZONE_IDS.with(|z| z.borrow_mut().clear());
        FAILED.with(|f| *f.borrow_mut() = false);
    }
}
