//! `String.prototype.localeCompare` (ICU, CLDR root order) for the characters of calendar
//! values: digits, `-`, `:`, `+`, `.`, space and the letters `T`/`Z` in either case.
//!
//! On this alphabet ICU has no contractions or tailorings: the order was measured identical in
//! bun and Node 24 for cs, sk, de, en-US, en-GB, pl, fr and hu (`parity/locale-compare.ts`).
//! Other characters return `None` so the caller defers to Node instead of guessing a locale.
use std::cmp::Ordering;

/// Primary weight (CLDR root: space < `-` < `:` < `.` < `+` < digits < letters) and case.
fn weight(c: u16) -> Option<(u8, u8)> {
    Some(match c {
        0x20 => (0, 0),
        0x2d => (1, 0), // -
        0x3a => (2, 0), // :
        0x2e => (3, 0), // .
        0x2b => (4, 0), // +
        0x30..=0x39 => (10 + (c - 0x30) as u8, 0),
        0x74 => (30, 0), // t
        0x54 => (30, 1), // T
        0x7a => (31, 0), // z
        0x5a => (31, 1), // Z
        _ => return None,
    })
}

pub fn supported(s: &[u16]) -> bool {
    s.iter().all(|&c| weight(c).is_some())
}

/// `a.localeCompare(b)` as an ordering, or `None` outside the supported alphabet.
pub fn locale_compare(a: &[u16], b: &[u16]) -> Option<Ordering> {
    let wa = a.iter().map(|&c| weight(c)).collect::<Option<Vec<_>>>()?;
    let wb = b.iter().map(|&c| weight(c)).collect::<Option<Vec<_>>>()?;
    let primary = wa.iter().map(|w| w.0).cmp(wb.iter().map(|w| w.0));
    // Equal primaries have equal lengths here; lowercase sorts before uppercase (tertiary).
    Some(primary.then_with(|| wa.iter().map(|w| w.1).cmp(wb.iter().map(|w| w.1))))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn u(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }
    #[test]
    fn calendar_values() {
        let c = |a: &str, b: &str| locale_compare(&u(a), &u(b)).unwrap();
        assert_eq!(c("2027-02-01", "2027-02-01T09:30:00Z"), Ordering::Less);
        assert_eq!(c("2027-02-01t", "2027-02-01T"), Ordering::Less);
        assert_eq!(
            c("2027-02-01T09:30:00+01:00", "2027-02-01T09:30:00.5Z"),
            Ordering::Greater
        );
        assert_eq!(c("", " "), Ordering::Less);
        assert!(locale_compare(&u("ch"), &u("h")).is_none());
    }
}
