//! Civil-date helpers shared by LAWOSS calculations.
//!
//! Mirrors `apps/server/src/calendar/dates.ts`. Days are proleptic Gregorian civil dates;
//! weekdays use the JavaScript convention (0 = Sunday … 6 = Saturday) so traces stay identical.

use jiff::civil::{Date, DateTime};
use jiff::tz::TimeZone;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum DateError {
    #[error("Use a valid calendar date.")]
    InvalidDate,
    #[error("Use a valid IANA time zone.")]
    InvalidZone,
    #[error("This local time is missing or ambiguous. Provide a date and time with an explicit UTC offset.")]
    AmbiguousTime,
}

/// Parse a strict `YYYY-MM-DD` day (rejects `2026-02-30`, `2026-2-1`, etc.).
pub fn parse_day(text: &str) -> Result<Date, DateError> {
    let b = text.as_bytes();
    let shape = b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b.iter()
            .enumerate()
            .all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit());
    if !shape {
        return Err(DateError::InvalidDate);
    }
    let n = |r: std::ops::Range<usize>| text[r].parse::<i16>().map_err(|_| DateError::InvalidDate);
    Date::new(n(0..4)?, n(5..7)? as i8, n(8..10)? as i8).map_err(|_| DateError::InvalidDate)
}

pub fn add_days(day: Date, count: i64) -> Date {
    day.checked_add(jiff::Span::new().days(count))
        .expect("date within supported range")
}

/// JavaScript `getUTCDay()` numbering.
pub fn weekday(day: Date) -> i8 {
    day.weekday().to_sunday_zero_offset()
}

/// Western (Gregorian) Easter Sunday, anonymous algorithm as in the TS source.
pub fn easter(year: i16) -> Date {
    let y = i32::from(year);
    let (a, b, c) = (y % 19, y / 100, y % 100);
    let (d, e) = (b / 4, b % 4);
    let f = (b + 8) / 25;
    let g = (b - f + 1) / 3;
    let h = (19 * a + b - d - g + 15) % 30;
    let (i, k) = (c / 4, c % 4);
    let l = (32 + 2 * e + 2 * i - h - k) % 7;
    let m = (a + 11 * h + 22 * l) / 451;
    let month = (h + l - 7 * m + 114) / 31;
    let day = (h + l - 7 * m + 114) % 31 + 1;
    Date::new(year, month as i8, day as i8).expect("valid Easter date")
}

/// The `nth` occurrence (1-based) of JS weekday `wd` in `month` (1-based).
pub fn nth_weekday(year: i16, month: i8, wd: i8, nth: i64) -> Date {
    let mut result = Date::new(year, month, 1).expect("valid month");
    while weekday(result) != wd {
        result = add_days(result, 1);
    }
    add_days(result, (nth - 1) * 7)
}

/// The last occurrence of JS weekday `wd` in `month` (1-based).
pub fn last_weekday(year: i16, month: i8, wd: i8) -> Date {
    let mut result = Date::new(year, month, 1)
        .expect("valid month")
        .last_of_month();
    while weekday(result) != wd {
        result = add_days(result, -1);
    }
    result
}

pub fn zone_valid(zone: &str) -> bool {
    TimeZone::get(zone).is_ok()
}

/// Convert a local wall time in `zone` to a UTC instant formatted like JS `toISOString()`.
/// Gaps and folds (DST) are refused, matching `zonedInstant` in TS.
pub fn zoned_instant(local: DateTime, zone: &str) -> Result<String, DateError> {
    let tz = TimeZone::get(zone).map_err(|_| DateError::InvalidZone)?;
    let zoned = tz
        .to_ambiguous_zoned(local)
        .unambiguous()
        .map_err(|_| DateError::AmbiguousTime)?;
    Ok(zoned
        .timestamp()
        .strftime("%Y-%m-%dT%H:%M:%S%.3fZ")
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use jiff::civil::date;

    #[test]
    fn strict_days() {
        assert_eq!(parse_day("2024-02-29"), Ok(date(2024, 2, 29)));
        for bad in [
            "2025-02-29",
            "2026-2-01",
            "2026-02-01T00",
            "20260201",
            "abcd-ef-gh",
        ] {
            assert!(parse_day(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn easter_dates() {
        assert_eq!(easter(2026), date(2026, 4, 5));
        assert_eq!(easter(2024), date(2024, 3, 31));
        assert_eq!(easter(2025), date(2025, 4, 20));
    }

    #[test]
    fn dst_gaps_and_folds() {
        assert!(zoned_instant(date(2026, 3, 29).at(2, 30, 0, 0), "Europe/Berlin").is_err());
        assert!(zoned_instant(date(2026, 10, 25).at(2, 30, 0, 0), "Europe/Berlin").is_err());
        assert_eq!(
            zoned_instant(date(2026, 7, 3).at(0, 0, 0, 0), "America/New_York").unwrap(),
            "2026-07-03T04:00:00.000Z"
        );
        assert!(!zone_valid("Mars/Olympus"));
    }
}
