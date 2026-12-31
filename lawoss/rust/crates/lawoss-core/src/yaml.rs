//! Port of `js-yaml@3.15.2` `safeLoad` (MIT, Vitaly Puzrin) with `DEFAULT_SAFE_SCHEMA`, as used
//! by `gray-matter@4.0.3` in `apps/server/src/frontmatter.ts`. Parity with the JavaScript library
//! (values, Date/Buffer results, error messages with their snippets) is checked by
//! `lawoss/rust/parity/frontmatter.ts`.
//!
//! Faithfully reproduced behaviour (do not "fix"):
//! - the input is processed as UTF-16 code units; positions and columns are UTF-16 units;
//! - YAML 1.1 implicit types of js-yaml: `0x`/`0b`/octal `0…`/sexagesimal ints and floats,
//!   `.inf`/`.nan`, `~`/`null`/`Null`/`NULL`, `true`/`True`/`TRUE`, timestamps → `Date`,
//!   `<<` merge keys (max 10 000 merge steps, sequences of at most 100 sources);
//! - aliases share the anchored container (JavaScript reference semantics), so an anchor placed
//!   before a block collection that turns out to be a scalar refers to the abandoned empty
//!   container, exactly as in js-yaml;
//! - mapping keys are converted with `String(key)` (`[object Object]`, joined arrays, …) and
//!   objects follow JavaScript own-property order (array indices first);
//! - `!!binary` produces bytes, `!!timestamp` a time value in ms (NaN = Invalid Date).
//!
//! Known, documented differences: `String(date)` for a Date used as a mapping key is rendered in
//! UTC (`… GMT+0000 (Coordinated Universal Time)`) whereas Node uses the process time zone; a
//! document whose aliases form a cycle or expand beyond [`MAX_NODES`] values is reported as
//! [`YamlError::Cyclic`] / [`YamlError::TooLarge`] instead of returning a cyclic object; nesting
//! deeper than [`MAX_DEPTH`] gives [`YamlError::TooDeep`] (js-yaml overflows the JS stack).

use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use crate::jsonc::{js_number_to_string, js_quote};

/// Maximum composeNode nesting.
pub const MAX_DEPTH: usize = 1000;
/// Maximum number of values produced when expanding aliases.
pub const MAX_NODES: usize = 1_000_000;

/// A loaded value.
#[derive(Debug, Clone, PartialEq)]
pub enum YamlValue {
    Null,
    Bool(bool),
    Number(f64),
    String(Vec<u16>),
    /// `Date` time value in ms since the epoch (`NaN` = Invalid Date). The `Rc` carries
    /// JavaScript object identity (aliases share one allocation).
    Date(Rc<f64>),
    /// `Buffer` from `!!binary`.
    Binary(Rc<Vec<u8>>),
    Seq(Rc<Vec<YamlValue>>),
    /// Own properties in `Object.keys` order.
    Map(Rc<Vec<(Vec<u16>, YamlValue)>>),
}

impl YamlValue {
    /// Lossless rendering used by the parity script (numbers `n(..)`, dates `d(ISO|NaN)`,
    /// buffers `b(hex)`).
    pub fn canonical(&self) -> String {
        let mut out = String::new();
        self.write_canonical(&mut out);
        out
    }

    fn write_canonical(&self, out: &mut String) {
        match self {
            YamlValue::Null => out.push_str("null"),
            YamlValue::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            YamlValue::Number(n) => {
                out.push_str("n(");
                if *n == 0.0 && n.is_sign_negative() {
                    out.push_str("-0");
                } else {
                    out.push_str(&js_number_to_string(*n));
                }
                out.push(')');
            }
            YamlValue::String(s) => js_quote(s, out),
            YamlValue::Date(t) => {
                out.push_str("d(");
                out.push_str(&iso_string(**t).unwrap_or_else(|| "NaN".into()));
                out.push(')');
            }
            YamlValue::Binary(b) => {
                out.push_str("b(");
                for x in b.iter() {
                    out.push_str(&format!("{x:02x}"));
                }
                out.push(')');
            }
            YamlValue::Seq(a) => {
                out.push('[');
                for (i, v) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    v.write_canonical(out);
                }
                out.push(']');
            }
            YamlValue::Map(m) => {
                out.push('{');
                for (i, (k, v)) in m.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    js_quote(k, out);
                    out.push(':');
                    v.write_canonical(out);
                }
                out.push('}');
            }
        }
    }

    /// `JSON.parse(JSON.stringify(value))` as `serde_json::Value` (Dates → ISO strings, Buffers →
    /// `{"type":"Buffer","data":[..]}`, non-finite numbers → null).
    pub fn to_serde(&self) -> serde_json::Value {
        use serde_json::Value as V;
        match self {
            YamlValue::Null => V::Null,
            YamlValue::Bool(b) => V::Bool(*b),
            YamlValue::Number(n) => crate::jsonc::JsValue::Number(*n).to_serde(),
            YamlValue::String(s) => V::String(String::from_utf16_lossy(s)),
            YamlValue::Date(t) => iso_string(**t).map_or(V::Null, V::String),
            YamlValue::Binary(b) => serde_json::json!({ "type": "Buffer", "data": &**b }),
            YamlValue::Seq(a) => V::Array(a.iter().map(YamlValue::to_serde).collect()),
            YamlValue::Map(m) => V::Object(
                m.iter()
                    .map(|(k, v)| (String::from_utf16_lossy(k), v.to_serde()))
                    .collect(),
            ),
        }
    }
}

/// Load failure.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum YamlError {
    /// `YAMLException`; the string is its exact `message` (lone surrogates in quoted input
    /// snippets become U+FFFD, the only difference from JavaScript).
    Exception(String),
    TooDeep,
    Cyclic,
    TooLarge,
}

type R<T> = Result<T, YamlError>;

// ---------------------------------------------------------------------------------------------
// Dates (ECMAScript time values)
// ---------------------------------------------------------------------------------------------

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (if m <= 2 { y + 1 } else { y }, m, d)
}

fn time_clip(t: f64) -> f64 {
    if !t.is_finite() || t.abs() > 8.64e15 {
        f64::NAN
    } else {
        t.trunc() + 0.0
    }
}

/// `Date.UTC(year, month, day, h, mi, s, ms)` for integral arguments.
fn date_utc(year: i64, month: i64, day: i64, h: i64, mi: i64, s: i64, ms: i64) -> f64 {
    let year = if (0..=99).contains(&year) {
        1900 + year
    } else {
        year
    };
    let ym = year + month.div_euclid(12);
    let mn = month.rem_euclid(12);
    let days = days_from_civil(ym, mn + 1, 1) + day - 1;
    let t = days as f64 * 86_400_000.0 + (h * 3_600_000 + mi * 60_000 + s * 1000 + ms) as f64;
    time_clip(t)
}

/// `Date.prototype.toISOString` (None = Invalid Date).
pub fn iso_string(t: f64) -> Option<String> {
    if t.is_nan() {
        return None;
    }
    let t = t as i64;
    let days = t.div_euclid(86_400_000);
    let ms = t.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    let year = if (0..=9999).contains(&y) {
        format!("{y:04}")
    } else if y < 0 {
        format!("-{:06}", -y)
    } else {
        format!("+{y:06}")
    };
    Some(format!(
        "{year}-{m:02}-{d:02}T{:02}:{:02}:{:02}.{:03}Z",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    ))
}

/// `String(date)` rendered in UTC (see module docs).
fn date_to_string(t: f64) -> String {
    if t.is_nan() {
        return "Invalid Date".into();
    }
    let t = t as i64;
    let days = t.div_euclid(86_400_000);
    let ms = t.rem_euclid(86_400_000);
    let (y, m, d) = civil_from_days(days);
    const WD: [&str; 7] = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"];
    const MO: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    let year = if y >= 0 {
        format!("{y:04}")
    } else {
        format!("-{:06}", -y)
    };
    format!(
        "{} {} {d:02} {year} {:02}:{:02}:{:02} GMT+0000 (Coordinated Universal Time)",
        WD[days.rem_euclid(7) as usize],
        MO[(m - 1) as usize],
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60
    )
}

// ---------------------------------------------------------------------------------------------
// Arena (JavaScript object identity)
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum Node {
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u16>),
    /// Time value plus object id (identity for aliases).
    Date(f64, usize),
    Bin(Vec<u8>, usize),
    Seq(usize),
    Map(usize),
}

#[derive(Debug, Default)]
struct MapObj {
    entries: Vec<(Vec<u16>, Node)>,
    index: HashMap<Vec<u16>, usize>,
}

impl MapObj {
    fn has(&self, k: &[u16]) -> bool {
        self.index.contains_key(k)
    }
    fn define(&mut self, k: Vec<u16>, v: Node) {
        if let Some(&i) = self.index.get(&k) {
            self.entries[i].1 = v;
        } else {
            self.index.insert(k.clone(), self.entries.len());
            self.entries.push((k, v));
        }
    }
    /// `Object.keys` order.
    fn keys_in_order(&self) -> Vec<usize> {
        let mut idx: Vec<(u32, usize)> = Vec::new();
        let mut rest = Vec::new();
        for (i, (k, _)) in self.entries.iter().enumerate() {
            match array_index(k) {
                Some(n) => idx.push((n, i)),
                None => rest.push(i),
            }
        }
        idx.sort_unstable();
        idx.into_iter().map(|(_, i)| i).chain(rest).collect()
    }
}

fn array_index(k: &[u16]) -> Option<u32> {
    if k.is_empty() || k.len() > 10 || (k.len() > 1 && k[0] == 48) {
        return None;
    }
    let mut n: u64 = 0;
    for &c in k {
        if !(48..=57).contains(&c) {
            return None;
        }
        n = n * 10 + u64::from(c - 48);
    }
    (n < 4_294_967_295).then_some(n as u32)
}

#[derive(Debug)]
enum Container {
    Seq(Vec<Node>),
    Map(MapObj),
}

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn lossy(s: &[u16]) -> String {
    String::from_utf16_lossy(s)
}

// ---------------------------------------------------------------------------------------------
// Scalar types
// ---------------------------------------------------------------------------------------------

fn is_str(d: &[u16], s: &str) -> bool {
    d.len() == s.len() && d.iter().zip(s.bytes()).all(|(a, b)| *a == u16::from(b))
}

fn resolve_null(d: Option<&[u16]>) -> bool {
    match d {
        None => true,
        Some(d) => ["~", "null", "Null", "NULL"].iter().any(|s| is_str(d, s)),
    }
}

fn resolve_bool(d: Option<&[u16]>) -> bool {
    d.is_some_and(|d| {
        ["true", "True", "TRUE", "false", "False", "FALSE"]
            .iter()
            .any(|s| is_str(d, s))
    })
}

fn is_dec(c: u16) -> bool {
    (48..=57).contains(&c)
}
fn is_oct(c: u16) -> bool {
    (48..=55).contains(&c)
}
fn is_hex(c: u16) -> bool {
    is_dec(c) || (65..=70).contains(&c) || (97..=102).contains(&c)
}

fn resolve_int(d: Option<&[u16]>) -> bool {
    let Some(data) = d else { return false };
    let max = data.len();
    if max == 0 {
        return false;
    }
    let at = |i: usize| data.get(i).copied();
    let mut index = 0;
    let mut has_digits = false;
    let mut ch = at(index);
    if ch == Some(45) || ch == Some(43) {
        index += 1;
        ch = at(index);
    }
    if ch == Some(48) {
        if index + 1 == max {
            return true;
        }
        index += 1;
        ch = at(index);
        let check = |pred: fn(u16) -> bool, mut index: usize| -> bool {
            let mut has_digits = false;
            let mut ch = None;
            while index < max {
                ch = at(index);
                if ch == Some(95) {
                    index += 1;
                    continue;
                }
                if !pred(ch.unwrap_or(0)) {
                    return false;
                }
                has_digits = true;
                index += 1;
            }
            has_digits && ch != Some(95)
        };
        if ch == Some(98) {
            return check(|c| c == 48 || c == 49, index + 1);
        }
        if ch == Some(120) {
            return check(is_hex, index + 1);
        }
        return check(is_oct, index);
    }
    if ch == Some(95) {
        return false;
    }
    while index < max {
        ch = at(index);
        if ch == Some(95) {
            index += 1;
            continue;
        }
        if ch == Some(58) {
            break;
        }
        if !is_dec(ch.unwrap_or(0)) {
            return false;
        }
        has_digits = true;
        index += 1;
    }
    if !has_digits || ch == Some(95) {
        return false;
    }
    if ch != Some(58) {
        return true;
    }
    // /^(:[0-5]?[0-9])+$/ on data.slice(index)
    sexagesimal_tail(&data[index..], false).is_some_and(|rest| rest.is_empty())
}

/// Matches `(?::[0-5]?[0-9])+` greedily (deterministic, see module notes) and returns the rest.
fn sexagesimal_tail(s: &[u16], _float: bool) -> Option<&[u16]> {
    let mut i = 0;
    let mut groups = 0;
    while s.get(i) == Some(&58) {
        let d1 = s.get(i + 1).copied();
        let d2 = s.get(i + 2).copied();
        let next_ok = |j: usize| matches!(s.get(j), None | Some(58 | 46));
        if d1.is_some_and(|c| (48..=53).contains(&c)) && d2.is_some_and(is_dec) && next_ok(i + 3) {
            i += 3;
        } else if d1.is_some_and(is_dec) {
            i += 2;
        } else {
            break;
        }
        groups += 1;
    }
    (groups > 0).then(|| &s[i..])
}

/// Correctly rounded (ties-to-even) conversion of a digit string in radix 2/8/16.
fn parse_pow2_radix(digits: &[u16], bits_per_digit: u32) -> f64 {
    let mut bits: Vec<bool> = Vec::new();
    for &c in digits {
        let v = match c {
            48..=57 => u32::from(c - 48),
            65..=70 => u32::from(c - 55),
            97..=102 => u32::from(c - 87),
            _ => break,
        };
        for b in (0..bits_per_digit).rev() {
            bits.push(v >> b & 1 == 1);
        }
    }
    let first = match bits.iter().position(|b| *b) {
        Some(p) => p,
        None => return 0.0,
    };
    let bits = &bits[first..];
    if bits.len() <= 53 {
        return bits
            .iter()
            .fold(0.0, |a, b| a * 2.0 + if *b { 1.0 } else { 0.0 });
    }
    let mut mant: u64 = bits[..53].iter().fold(0, |a, b| a << 1 | u64::from(*b));
    let round = bits[53];
    let sticky = bits[54..].iter().any(|b| *b);
    if round && (sticky || mant & 1 == 1) {
        mant += 1;
    }
    let exp = (bits.len() - 53) as i32;
    (mant as f64) * 2f64.powi(exp)
}

fn parse_dec(s: &[u16]) -> f64 {
    lossy(s).parse::<f64>().unwrap_or(f64::NAN)
}

fn construct_int(data: &[u16]) -> f64 {
    let mut value: Vec<u16> = data.iter().copied().filter(|c| *c != 95).collect();
    let mut sign = 1.0;
    let mut ch = value.first().copied();
    if ch == Some(45) || ch == Some(43) {
        if ch == Some(45) {
            sign = -1.0;
        }
        value.remove(0);
        ch = value.first().copied();
    }
    if is_str(&value, "0") {
        return 0.0;
    }
    if ch == Some(48) {
        if value.get(1) == Some(&98) {
            return sign * parse_pow2_radix(&value[2..], 1);
        }
        if value.get(1) == Some(&120) {
            return sign * parse_pow2_radix(&value[2..], 4);
        }
        return sign * parse_pow2_radix(&value, 3);
    }
    if value.contains(&58) {
        let parts: Vec<f64> = value.split(|c| *c == 58).map(parse_dec).collect();
        let mut v = 0.0;
        let mut base = 1.0;
        for d in parts.iter().rev() {
            v += d * base;
            base *= 60.0;
        }
        return sign * v;
    }
    sign * parse_dec(&value)
}

fn digits_run(s: &[u16], i: usize, underscore: bool) -> usize {
    let mut j = i;
    while j < s.len() && (is_dec(s[j]) || (underscore && s[j] == 95)) {
        j += 1;
    }
    j
}

/// `[eE][-+]?[0-9]+` at `i`, returning the end.
fn exponent(s: &[u16], i: usize) -> Option<usize> {
    if !matches!(s.get(i), Some(69 | 101)) {
        return None;
    }
    let mut j = i + 1;
    if matches!(s.get(j), Some(43 | 45)) {
        j += 1;
    }
    let k = digits_run(s, j, false);
    (k > j).then_some(k)
}

fn float_pattern(s: &[u16]) -> bool {
    let n = s.len();
    let sign = usize::from(matches!(s.first(), Some(43 | 45)));
    // A: [-+]?(?:0|[1-9][0-9_]*)(?:\.[0-9_]*)?(?:[eE][-+]?[0-9]+)?
    let a = (|| {
        let mut i = sign;
        match s.get(i) {
            Some(48) => i += 1,
            Some(c) if (49..=57).contains(c) => i = digits_run(s, i + 1, true),
            _ => return false,
        }
        if s.get(i) == Some(&46) {
            i = digits_run(s, i + 1, true);
        }
        if let Some(e) = exponent(s, i) {
            i = e;
        }
        i == n
    })();
    // B: \.[0-9_]+(?:[eE][-+]?[0-9]+)?
    let b = (|| {
        if s.first() != Some(&46) {
            return false;
        }
        let mut i = digits_run(s, 1, true);
        if i == 1 {
            return false;
        }
        if let Some(e) = exponent(s, i) {
            i = e;
        }
        i == n
    })();
    // C: [-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*
    let c = (|| {
        let i = sign;
        if !s.get(i).copied().is_some_and(is_dec) {
            return false;
        }
        let i = digits_run(s, i + 1, true);
        let Some(rest) = sexagesimal_tail(&s[i..], true) else {
            return false;
        };
        if rest.first() != Some(&46) {
            return false;
        }
        digits_run(rest, 1, true) == rest.len()
    })();
    // D: [-+]?\.(?:inf|Inf|INF)   E: \.(?:nan|NaN|NAN)
    let tail = &s[sign..];
    let d = ["\x2einf", ".Inf", ".INF"].iter().any(|t| is_str(tail, t));
    let e = [".nan", ".NaN", ".NAN"].iter().any(|t| is_str(s, t));
    a || b || c || d || e
}

fn resolve_float(d: Option<&[u16]>) -> bool {
    let Some(d) = d else { return false };
    float_pattern(d) && d.last() != Some(&95)
}

/// `parseFloat` of a string already matching the float pattern (lowercase, no `_`).
fn parse_float(v: &[u16]) -> f64 {
    let mut s = lossy(v);
    if s.starts_with('.') {
        s.insert(0, '0');
    }
    s = s.replace(".e", ".0e");
    if s.ends_with('.') {
        s.push('0');
    }
    // parseFloat takes the longest valid prefix; the pattern guarantees the whole string is one.
    s.parse::<f64>().unwrap_or(f64::NAN)
}

fn construct_float(data: &[u16]) -> f64 {
    let mut value: Vec<u16> = data
        .iter()
        .copied()
        .filter(|c| *c != 95)
        .map(|c| if (65..=90).contains(&c) { c + 32 } else { c })
        .collect();
    let sign = if value.first() == Some(&45) {
        -1.0
    } else {
        1.0
    };
    if matches!(value.first(), Some(43 | 45)) {
        value.remove(0);
    }
    if is_str(&value, ".inf") {
        return if sign == 1.0 {
            f64::INFINITY
        } else {
            f64::NEG_INFINITY
        };
    }
    if is_str(&value, ".nan") {
        return f64::NAN;
    }
    if value.contains(&58) {
        let parts: Vec<f64> = value.split(|c| *c == 58).map(parse_float).collect();
        let mut v = 0.0;
        let mut base = 1.0;
        for d in parts.iter().rev() {
            v += d * base;
            base *= 60.0;
        }
        return sign * v;
    }
    sign * parse_float(&value)
}

type TimeOfDay = (i64, i64, i64, Option<Vec<u16>>, Option<(u16, i64, i64)>);

struct Ts {
    year: i64,
    month: i64,
    day: i64,
    time: Option<TimeOfDay>,
}

fn num(s: &[u16]) -> i64 {
    s.iter().fold(0, |a, c| a * 10 + i64::from(c - 48))
}

fn match_timestamp(s: &[u16]) -> Option<Ts> {
    let n = s.len();
    let dig = |i: usize| s.get(i).copied().is_some_and(is_dec);
    // DATE: ^\d{4}-\d\d-\d\d$
    if n == 10
        && (0..4).all(dig)
        && s[4] == 45
        && dig(5)
        && dig(6)
        && s[7] == 45
        && dig(8)
        && dig(9)
    {
        return Some(Ts {
            year: num(&s[0..4]),
            month: num(&s[5..7]),
            day: num(&s[8..10]),
            time: None,
        });
    }
    if !((0..4).all(dig) && s.get(4) == Some(&45)) {
        return None;
    }
    let d12 = |i: usize| -> Option<usize> {
        if !dig(i) {
            None
        } else if dig(i + 1) {
            Some(i + 2)
        } else {
            Some(i + 1)
        }
    };
    let mut i = 5;
    let me = d12(i)?;
    let month = num(&s[i..me]);
    if s.get(me) != Some(&45) {
        return None;
    }
    i = me + 1;
    let de = d12(i)?;
    let day = num(&s[i..de]);
    i = de;
    match s.get(i) {
        Some(84 | 116) => i += 1,
        Some(32 | 9) => {
            while matches!(s.get(i), Some(32 | 9)) {
                i += 1;
            }
        }
        _ => return None,
    }
    let he = d12(i)?;
    let hour = num(&s[i..he]);
    i = he;
    let two = |i: usize| -> Option<i64> {
        (s.get(i) == Some(&58) && dig(i + 1) && dig(i + 2)).then(|| num(&s[i + 1..i + 3]))
    };
    let minute = two(i)?;
    let second = two(i + 3)?;
    i += 6;
    let mut fraction = None;
    if s.get(i) == Some(&46) {
        let j = digits_run(s, i + 1, false);
        fraction = Some(s[i + 1..j].to_vec());
        i = j;
    }
    let mut tz = None;
    if i < n {
        let mut j = i;
        while matches!(s.get(j), Some(32 | 9)) {
            j += 1;
        }
        match s.get(j) {
            Some(90) if j + 1 == n => tz = Some((90, 0, 0)),
            Some(&c @ (43 | 45)) => {
                let he = d12(j + 1)?;
                let try_tail = |he: usize| -> Option<(i64, i64)> {
                    let h = num(&s[j + 1..he]);
                    if he == n {
                        Some((h, 0))
                    } else if s.get(he) == Some(&58) && dig(he + 1) && dig(he + 2) && he + 3 == n {
                        Some((h, num(&s[he + 1..he + 3])))
                    } else {
                        None
                    }
                };
                let r =
                    try_tail(he).or_else(|| if he == j + 3 { try_tail(j + 2) } else { None })?;
                tz = Some((c, r.0, r.1));
            }
            _ => return None,
        }
    }
    Some(Ts {
        year: num(&s[0..4]),
        month,
        day,
        time: Some((hour, minute, second, fraction, tz)),
    })
}

fn construct_timestamp(s: &[u16]) -> f64 {
    let ts = match_timestamp(s).expect("resolved");
    let month = ts.month - 1;
    let Some((h, mi, sec, frac, tz)) = ts.time else {
        return date_utc(ts.year, month, ts.day, 0, 0, 0, 0);
    };
    let mut ms = 0;
    if let Some(f) = frac.filter(|f| !f.is_empty()) {
        let mut f: Vec<u16> = f.into_iter().take(3).collect();
        while f.len() < 3 {
            f.push(48);
        }
        ms = num(&f);
    }
    let mut delta: i64 = 0;
    if let Some((sign, th, tm)) = tz {
        if sign != 90 {
            delta = (th * 60 + tm) * 60_000;
            if sign == 45 {
                delta = -delta;
            }
        }
    }
    let t = date_utc(ts.year, month, ts.day, h, mi, sec, ms);
    if delta != 0 {
        time_clip(t - delta as f64)
    } else {
        t
    }
}

const BASE64_MAP: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=\n\r";

fn b64_index(c: u16) -> i32 {
    BASE64_MAP
        .iter()
        .position(|b| u16::from(*b) == c)
        .map_or(-1, |p| p as i32)
}

fn resolve_binary(d: Option<&[u16]>) -> bool {
    let Some(d) = d else { return false };
    let mut bitlen = 0;
    for &c in d {
        let code = b64_index(c);
        if code > 64 {
            continue;
        }
        if code < 0 {
            return false;
        }
        bitlen += 6;
    }
    bitlen % 8 == 0
}

fn construct_binary(d: &[u16]) -> Vec<u8> {
    let input: Vec<u16> = d
        .iter()
        .copied()
        .filter(|c| !matches!(c, 13 | 10 | 61))
        .collect();
    let max = input.len();
    let mut bits: i32 = 0;
    let mut out = Vec::new();
    for (idx, &c) in input.iter().enumerate() {
        if idx % 4 == 0 && idx > 0 {
            out.push((bits >> 16 & 0xff) as u8);
            out.push((bits >> 8 & 0xff) as u8);
            out.push((bits & 0xff) as u8);
        }
        bits = bits.wrapping_shl(6) | b64_index(c);
    }
    match (max % 4) * 6 {
        0 => {
            out.push((bits >> 16 & 0xff) as u8);
            out.push((bits >> 8 & 0xff) as u8);
            out.push((bits & 0xff) as u8);
        }
        18 => {
            out.push((bits >> 10 & 0xff) as u8);
            out.push((bits >> 2 & 0xff) as u8);
        }
        12 => out.push((bits >> 4 & 0xff) as u8),
        _ => {}
    }
    out
}

const TAG_PREFIX: &str = "tag:yaml.org,2002:";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Scalar,
    Sequence,
    Mapping,
}

impl Kind {
    fn name(k: Option<Kind>) -> &'static str {
        match k {
            Some(Kind::Scalar) => "scalar",
            Some(Kind::Sequence) => "sequence",
            Some(Kind::Mapping) => "mapping",
            None => "null",
        }
    }
}

/// Explicit types of DEFAULT_SAFE_SCHEMA: (short tag, kind).
const TYPES: &[(&str, Kind)] = &[
    ("null", Kind::Scalar),
    ("bool", Kind::Scalar),
    ("int", Kind::Scalar),
    ("float", Kind::Scalar),
    ("timestamp", Kind::Scalar),
    ("merge", Kind::Scalar),
    ("binary", Kind::Scalar),
    ("omap", Kind::Sequence),
    ("pairs", Kind::Sequence),
    ("set", Kind::Mapping),
    ("str", Kind::Scalar),
    ("seq", Kind::Sequence),
    ("map", Kind::Mapping),
];

// ---------------------------------------------------------------------------------------------
// Tag patterns
// ---------------------------------------------------------------------------------------------

/// /^(?:!|!!|![a-z\-]+!)$/i
fn tag_handle_ok(h: &[u16]) -> bool {
    if is_str(h, "!") || is_str(h, "!!") {
        return true;
    }
    h.len() >= 3
        && h[0] == 33
        && h[h.len() - 1] == 33
        && h[1..h.len() - 1]
            .iter()
            .all(|c| c.is_ascii_alphabetic_u16() || *c == 45)
}

trait AsciiU16 {
    fn is_ascii_alphabetic_u16(&self) -> bool;
    fn is_ascii_alnum_u16(&self) -> bool;
}
impl AsciiU16 for u16 {
    fn is_ascii_alphabetic_u16(&self) -> bool {
        (65..=90).contains(self) || (97..=122).contains(self)
    }
    fn is_ascii_alnum_u16(&self) -> bool {
        self.is_ascii_alphabetic_u16() || is_dec(*self)
    }
}

/// /^(?:!|[^,\[\]\{\}])(?:%[0-9a-f]{2}|[0-9a-z\-#;\/\?:@&=\+\$,_\.!~\*'\(\)\[\]])*$/i
fn tag_uri_ok(s: &[u16]) -> bool {
    let Some(&first) = s.first() else {
        return false;
    };
    if matches!(first, 44 | 91 | 93 | 123 | 125) {
        return false;
    }
    let mut i = 1;
    while i < s.len() {
        let c = s[i];
        if c == 37 {
            if s.get(i + 1).copied().is_some_and(is_hex)
                && s.get(i + 2).copied().is_some_and(is_hex)
            {
                i += 3;
                continue;
            }
            return false;
        }
        let ok =
            c.is_ascii_alnum_u16() || b"-#;/?:@&=+$,_.!~*'()[]".iter().any(|b| u16::from(*b) == c);
        if !ok {
            return false;
        }
        i += 1;
    }
    true
}

fn has_flow_indicator(s: &[u16]) -> bool {
    s.iter().any(|c| matches!(c, 44 | 91 | 93 | 123 | 125))
}

// ---------------------------------------------------------------------------------------------
// Loader state
// ---------------------------------------------------------------------------------------------

const NAN: u32 = u32::MAX;
const FLOW_IN: u8 = 1;
const FLOW_OUT: u8 = 2;
const BLOCK_IN: u8 = 3;
const BLOCK_OUT: u8 = 4;
const CLIP: u8 = 1;
const STRIP: u8 = 2;
const KEEP: u8 = 3;

fn is_eol(c: u32) -> bool {
    c == 10 || c == 13
}
fn is_ws(c: u32) -> bool {
    c == 9 || c == 32
}
fn is_ws_or_eol(c: u32) -> bool {
    is_ws(c) || is_eol(c)
}
fn is_flow_indicator(c: u32) -> bool {
    matches!(c, 44 | 91 | 93 | 123 | 125)
}

fn simple_escape(c: u32) -> Option<&'static [u16]> {
    Some(match c {
        48 => &[0],
        97 => &[7],
        98 => &[8],
        116 | 9 => &[9],
        110 => &[10],
        118 => &[11],
        102 => &[12],
        114 => &[13],
        101 => &[0x1b],
        32 => &[32],
        34 => &[34],
        47 => &[47],
        92 => &[92],
        78 => &[0x85],
        95 => &[0xa0],
        76 => &[0x2028],
        80 => &[0x2029],
        _ => return None,
    })
}

fn non_printable(s: &[u16]) -> bool {
    for (i, &c) in s.iter().enumerate() {
        let bad = matches!(c, 0x00..=0x08 | 0x0b | 0x0c | 0x0e..=0x1f | 0x7f..=0x84 | 0x86..=0x9f | 0xfffe | 0xffff);
        if bad {
            return true;
        }
        if (0xd800..=0xdbff).contains(&c)
            && !s.get(i + 1).is_some_and(|n| (0xdc00..=0xdfff).contains(n))
        {
            return true;
        }
        if (0xdc00..=0xdfff).contains(&c) && (i == 0 || !(0xd800..=0xdbff).contains(&s[i - 1])) {
            return true;
        }
    }
    false
}

struct State {
    input: Vec<u16>,
    length: i64,
    position: usize,
    line: i64,
    line_start: usize,
    line_indent: i64,
    version: Option<Vec<u16>>,
    tag_map: HashMap<Vec<u16>, Vec<u16>>,
    anchor_map: HashMap<Vec<u16>, Node>,
    tag: Option<Vec<u16>>,
    anchor: Option<Vec<u16>>,
    kind: Option<Kind>,
    result: Node,
    documents: Vec<Node>,
    total_merge_keys: u32,
    arena: Vec<Container>,
    depth: usize,
    obj_ids: Cell<usize>,
}

impl State {
    fn c(&self, p: usize) -> u32 {
        self.input.get(p).map_or(NAN, |c| u32::from(*c))
    }
    fn ch(&self) -> u32 {
        self.c(self.position)
    }

    fn error(&self, reason: &str) -> YamlError {
        let mark = mark_string(
            &self.input,
            self.position as i64,
            self.line,
            self.position as i64 - self.line_start as i64,
        );
        YamlError::Exception(format!("{reason} {mark}"))
    }
    fn err<T>(&self, reason: &str) -> R<T> {
        Err(self.error(reason))
    }

    fn obj_id(&self) -> usize {
        let id = self.obj_ids.get();
        self.obj_ids.set(id + 1);
        id
    }
    fn new_seq(&mut self) -> usize {
        self.arena.push(Container::Seq(Vec::new()));
        self.arena.len() - 1
    }
    fn new_map(&mut self) -> usize {
        self.arena.push(Container::Map(MapObj::default()));
        self.arena.len() - 1
    }
    fn seq_push(&mut self, id: usize, v: Node) {
        if let Container::Seq(s) = &mut self.arena[id] {
            s.push(v);
        }
    }
    fn map(&self, id: usize) -> &MapObj {
        match &self.arena[id] {
            Container::Map(m) => m,
            Container::Seq(_) => unreachable!("map id"),
        }
    }
    fn map_mut(&mut self, id: usize) -> &mut MapObj {
        match &mut self.arena[id] {
            Container::Map(m) => m,
            Container::Seq(_) => unreachable!("map id"),
        }
    }
    fn set_anchor(&mut self, a: &[u16], v: Node) {
        if a != u("__proto__").as_slice() {
            self.anchor_map.insert(a.to_vec(), v);
        }
    }
    fn result_str(&mut self) -> &mut Vec<u16> {
        if !matches!(self.result, Node::Str(_)) {
            self.result = Node::Str(Vec::new());
        }
        match &mut self.result {
            Node::Str(s) => s,
            _ => unreachable!(),
        }
    }

    fn capture_segment(&mut self, start: usize, end: usize, check_json: bool) -> R<()> {
        if start < end {
            let seg = self.input[start..end.min(self.input.len())].to_vec();
            if check_json {
                if seg.iter().any(|&c| !(c == 9 || c >= 0x20)) {
                    return self.err("expected valid JSON character");
                }
            } else if non_printable(&seg) {
                return self.err("the stream contains non-printable characters");
            }
            self.result_str().extend_from_slice(&seg);
        }
        Ok(())
    }

    fn charge_merge(&mut self) -> R<()> {
        self.total_merge_keys += 1;
        if self.total_merge_keys > 10_000 {
            return self.err("merge keys exceeded maxTotalMergeKeys (10000)");
        }
        Ok(())
    }

    /// `String(value)` / `Array.prototype.join` element conversion.
    fn js_string(&self, n: &Node, in_join: bool) -> Vec<u16> {
        match n {
            Node::Null if in_join => Vec::new(),
            Node::Null => u("null"),
            Node::Bool(b) => u(if *b { "true" } else { "false" }),
            Node::Num(x) => u(&js_number_to_string(*x)),
            Node::Str(s) => s.clone(),
            Node::Date(t, _) => u(&date_to_string(*t)),
            Node::Bin(b, _) => u(&String::from_utf8_lossy(b)),
            Node::Map(_) => u("[object Object]"),
            Node::Seq(id) => {
                let Container::Seq(items) = &self.arena[*id] else {
                    unreachable!()
                };
                let mut out = Vec::new();
                for (i, x) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(44);
                    }
                    out.extend(self.js_string(x, true));
                }
                out
            }
        }
    }

    fn merge_mappings(
        &mut self,
        dest: usize,
        source: &Node,
        overridable: &mut HashSet<Vec<u16>>,
    ) -> R<()> {
        let pairs: Vec<(Vec<u16>, Node)> = match source {
            Node::Map(id) => {
                let m = self.map(*id);
                m.keys_in_order()
                    .into_iter()
                    .map(|i| m.entries[i].clone())
                    .collect()
            }
            Node::Seq(id) => {
                let Container::Seq(items) = &self.arena[*id] else {
                    unreachable!()
                };
                items
                    .iter()
                    .enumerate()
                    .map(|(i, v)| (u(&i.to_string()), v.clone()))
                    .collect()
            }
            Node::Bin(b, _) => b
                .iter()
                .enumerate()
                .map(|(i, v)| (u(&i.to_string()), Node::Num(f64::from(*v))))
                .collect(),
            Node::Date(..) => Vec::new(),
            _ => {
                return self
                    .err("cannot merge mappings; the provided source object is unacceptable")
            }
        };
        self.charge_merge()?;
        for (k, v) in pairs {
            self.charge_merge()?;
            if !self.map(dest).has(&k) {
                self.map_mut(dest).define(k.clone(), v);
                if k != u("__proto__") {
                    overridable.insert(k);
                }
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn store_mapping_pair(
        &mut self,
        result: Option<usize>,
        overridable: &mut HashSet<Vec<u16>>,
        key_tag: &Option<Vec<u16>>,
        key_node: &Node,
        value_node: Node,
        start_line: Option<i64>,
        start_pos: Option<usize>,
    ) -> R<usize> {
        let key: Vec<u16> = match key_node {
            Node::Seq(id) => {
                let Container::Seq(items) = &self.arena[*id] else {
                    unreachable!()
                };
                if items.iter().any(|x| matches!(x, Node::Seq(_))) {
                    return self.err("nested arrays are not supported inside keys");
                }
                self.js_string(key_node, false)
            }
            other => self.js_string(other, false),
        };
        let result = match result {
            Some(r) => r,
            None => self.new_map(),
        };
        if key_tag.as_deref() == Some(u("tag:yaml.org,2002:merge").as_slice()) {
            if let Node::Seq(id) = &value_node {
                let Container::Seq(items) = &self.arena[*id] else {
                    unreachable!()
                };
                if items.len() > 100 {
                    return self.err("abnormal merge sequence size");
                }
                let items = items.clone();
                for it in items {
                    self.merge_mappings(result, &it, overridable)?;
                }
            } else {
                self.merge_mappings(result, &value_node, overridable)?;
            }
        } else {
            if !overridable.contains(&key) && self.map(result).has(&key) {
                if let Some(l) = start_line.filter(|l| *l != 0) {
                    self.line = l;
                }
                if let Some(p) = start_pos.filter(|p| *p != 0) {
                    self.position = p;
                }
                return self.err("duplicated mapping key");
            }
            self.map_mut(result).define(key.clone(), value_node);
            overridable.remove(&key);
        }
        Ok(result)
    }

    fn read_line_break(&mut self) -> R<()> {
        let ch = self.ch();
        if ch == 10 {
            self.position += 1;
        } else if ch == 13 {
            self.position += 1;
            if self.ch() == 10 {
                self.position += 1;
            }
        } else {
            return self.err("a line break is expected");
        }
        self.line += 1;
        self.line_start = self.position;
        Ok(())
    }

    fn skip_separation_space(&mut self, allow_comments: bool) -> R<usize> {
        let mut line_breaks = 0;
        let mut ch = self.ch();
        while ch != 0 {
            while is_ws(ch) {
                self.position += 1;
                ch = self.ch();
            }
            if allow_comments && ch == 35 {
                loop {
                    self.position += 1;
                    ch = self.ch();
                    if ch == 10 || ch == 13 || ch == 0 {
                        break;
                    }
                }
            }
            if is_eol(ch) {
                self.read_line_break()?;
                ch = self.ch();
                line_breaks += 1;
                self.line_indent = 0;
                while ch == 32 {
                    self.line_indent += 1;
                    self.position += 1;
                    ch = self.ch();
                }
            } else {
                break;
            }
        }
        Ok(line_breaks)
    }

    fn test_document_separator(&self) -> bool {
        let p = self.position;
        let ch = self.c(p);
        if (ch == 45 || ch == 46) && ch == self.c(p + 1) && ch == self.c(p + 2) {
            let ch = self.c(p + 3);
            if ch == 0 || is_ws_or_eol(ch) {
                return true;
            }
        }
        false
    }

    fn write_folded_lines(&mut self, count: i64) {
        if count == 1 {
            self.result_str().push(32);
        } else if count > 1 {
            let s = self.result_str();
            for _ in 0..count - 1 {
                s.push(10);
            }
        }
    }

    fn read_plain_scalar(&mut self, node_indent: i64, within_flow: bool) -> R<bool> {
        let kind = self.kind;
        let result = self.result.clone();
        let mut ch = self.ch();
        if is_ws_or_eol(ch)
            || is_flow_indicator(ch)
            || matches!(ch, 35 | 38 | 42 | 33 | 124 | 62 | 39 | 34 | 37 | 64 | 96)
        {
            return Ok(false);
        }
        if ch == 63 || ch == 45 {
            let following = self.c(self.position + 1);
            if is_ws_or_eol(following) || (within_flow && is_flow_indicator(following)) {
                return Ok(false);
            }
        }
        self.kind = Some(Kind::Scalar);
        self.result = Node::Str(Vec::new());
        let mut capture_start = self.position;
        let mut capture_end = self.position;
        let mut has_pending = false;
        let mut line0 = self.line;
        while ch != 0 {
            if ch == 58 {
                let following = self.c(self.position + 1);
                if is_ws_or_eol(following) || (within_flow && is_flow_indicator(following)) {
                    break;
                }
            } else if ch == 35 {
                let preceding = if self.position == 0 {
                    NAN
                } else {
                    self.c(self.position - 1)
                };
                if is_ws_or_eol(preceding) {
                    break;
                }
            } else if (self.position == self.line_start && self.test_document_separator())
                || (within_flow && is_flow_indicator(ch))
            {
                break;
            } else if is_eol(ch) {
                line0 = self.line;
                let line_start0 = self.line_start;
                let line_indent0 = self.line_indent;
                self.skip_separation_space(false)?;
                if self.line_indent >= node_indent {
                    has_pending = true;
                    ch = self.ch();
                    continue;
                } else {
                    self.position = capture_end;
                    self.line = line0;
                    self.line_start = line_start0;
                    self.line_indent = line_indent0;
                    break;
                }
            }
            if has_pending {
                self.capture_segment(capture_start, capture_end, false)?;
                self.write_folded_lines(self.line - line0);
                capture_start = self.position;
                capture_end = self.position;
                has_pending = false;
            }
            if !is_ws(ch) {
                capture_end = self.position + 1;
            }
            self.position += 1;
            ch = self.ch();
        }
        self.capture_segment(capture_start, capture_end, false)?;
        if matches!(&self.result, Node::Str(s) if !s.is_empty()) {
            return Ok(true);
        }
        self.kind = kind;
        self.result = result;
        Ok(false)
    }

    fn read_single_quoted(&mut self) -> R<bool> {
        if self.ch() != 39 {
            return Ok(false);
        }
        self.kind = Some(Kind::Scalar);
        self.result = Node::Str(Vec::new());
        self.position += 1;
        let mut capture_start = self.position;
        let mut capture_end = self.position;
        loop {
            let ch = self.ch();
            if ch == 0 {
                break;
            }
            if ch == 39 {
                self.capture_segment(capture_start, self.position, true)?;
                self.position += 1;
                if self.ch() == 39 {
                    capture_start = self.position;
                    self.position += 1;
                    capture_end = self.position;
                } else {
                    return Ok(true);
                }
            } else if is_eol(ch) {
                self.capture_segment(capture_start, capture_end, true)?;
                let n = self.skip_separation_space(false)?;
                self.write_folded_lines(n as i64);
                capture_start = self.position;
                capture_end = self.position;
            } else if self.position == self.line_start && self.test_document_separator() {
                return self.err("unexpected end of the document within a single quoted scalar");
            } else {
                self.position += 1;
                capture_end = self.position;
            }
        }
        self.err("unexpected end of the stream within a single quoted scalar")
    }

    fn read_double_quoted(&mut self) -> R<bool> {
        if self.ch() != 34 {
            return Ok(false);
        }
        self.kind = Some(Kind::Scalar);
        self.result = Node::Str(Vec::new());
        self.position += 1;
        let mut capture_start = self.position;
        let mut capture_end = self.position;
        loop {
            let mut ch = self.ch();
            if ch == 0 {
                break;
            }
            if ch == 34 {
                self.capture_segment(capture_start, self.position, true)?;
                self.position += 1;
                return Ok(true);
            } else if ch == 92 {
                self.capture_segment(capture_start, self.position, true)?;
                self.position += 1;
                ch = self.ch();
                if is_eol(ch) {
                    self.skip_separation_space(false)?;
                } else if let Some(e) = simple_escape(ch) {
                    self.result_str().extend_from_slice(e);
                    self.position += 1;
                } else if let Some(mut len) = match ch {
                    120 => Some(2),
                    117 => Some(4),
                    85 => Some(8),
                    _ => None,
                } {
                    let mut hex: i32 = 0;
                    while len > 0 {
                        self.position += 1;
                        let c = self.ch();
                        let v = match c {
                            48..=57 => c as i32 - 48,
                            _ => {
                                let lc = c | 0x20;
                                if (97..=102).contains(&lc) {
                                    lc as i32 - 97 + 10
                                } else {
                                    return self.err("expected hexadecimal character");
                                }
                            }
                        };
                        hex = hex.wrapping_shl(4).wrapping_add(v);
                        len -= 1;
                    }
                    let s = self.result_str();
                    if hex <= 0xffff {
                        s.push(hex as u16);
                    } else {
                        s.push((((hex - 0x10000) >> 10) + 0xd800) as u16);
                        s.push((((hex - 0x10000) & 0x3ff) + 0xdc00) as u16);
                    }
                    self.position += 1;
                } else {
                    return self.err("unknown escape sequence");
                }
                capture_start = self.position;
                capture_end = self.position;
            } else if is_eol(ch) {
                self.capture_segment(capture_start, capture_end, true)?;
                let n = self.skip_separation_space(false)?;
                self.write_folded_lines(n as i64);
                capture_start = self.position;
                capture_end = self.position;
            } else if self.position == self.line_start && self.test_document_separator() {
                return self.err("unexpected end of the document within a double quoted scalar");
            } else {
                self.position += 1;
                capture_end = self.position;
            }
        }
        self.err("unexpected end of the stream within a double quoted scalar")
    }

    fn read_flow_collection(&mut self, node_indent: i64) -> R<bool> {
        let tag0 = self.tag.clone();
        let anchor0 = self.anchor.clone();
        let mut ch = self.ch();
        let (terminator, is_mapping, node) = if ch == 91 {
            let id = self.new_seq();
            (93, false, Node::Seq(id))
        } else if ch == 123 {
            let id = self.new_map();
            (125, true, Node::Map(id))
        } else {
            return Ok(false);
        };
        if let Some(a) = self.anchor.clone() {
            self.set_anchor(&a, node.clone());
        }
        let mut overridable = HashSet::new();
        let mut read_next = true;
        self.position += 1;
        ch = self.ch();
        while ch != 0 {
            self.skip_separation_space(true)?;
            ch = self.ch();
            if ch == terminator {
                self.position += 1;
                self.tag = tag0;
                self.anchor = anchor0;
                self.kind = Some(if is_mapping {
                    Kind::Mapping
                } else {
                    Kind::Sequence
                });
                self.result = node;
                return Ok(true);
            } else if !read_next {
                return self.err("missed comma between flow collection entries");
            }
            let mut value_node = Node::Null;
            let mut is_pair = false;
            let mut is_explicit = false;
            if ch == 63 && is_ws_or_eol(self.c(self.position + 1)) {
                is_pair = true;
                is_explicit = true;
                self.position += 1;
                self.skip_separation_space(true)?;
            }
            let line0 = self.line;
            self.compose_node(node_indent, FLOW_IN, false, true)?;
            let key_tag = self.tag.clone();
            let key_node = self.result.clone();
            self.skip_separation_space(true)?;
            ch = self.ch();
            if (is_explicit || self.line == line0) && ch == 58 {
                is_pair = true;
                self.position += 1;
                self.skip_separation_space(true)?;
                self.compose_node(node_indent, FLOW_IN, false, true)?;
                value_node = self.result.clone();
            }
            match &node {
                Node::Map(id) => {
                    self.store_mapping_pair(
                        Some(*id),
                        &mut overridable,
                        &key_tag,
                        &key_node,
                        value_node,
                        None,
                        None,
                    )?;
                }
                Node::Seq(id) if is_pair => {
                    let m = self.store_mapping_pair(
                        None,
                        &mut overridable,
                        &key_tag,
                        &key_node,
                        value_node,
                        None,
                        None,
                    )?;
                    self.seq_push(*id, Node::Map(m));
                }
                Node::Seq(id) => self.seq_push(*id, key_node),
                _ => unreachable!(),
            }
            self.skip_separation_space(true)?;
            ch = self.ch();
            if ch == 44 {
                read_next = true;
                self.position += 1;
                ch = self.ch();
            } else {
                read_next = false;
            }
        }
        self.err("unexpected end of the stream within a flow collection")
    }

    fn read_block_scalar(&mut self, node_indent: i64) -> R<bool> {
        let mut ch = self.ch();
        let folding = match ch {
            124 => false,
            62 => true,
            _ => return Ok(false),
        };
        self.kind = Some(Kind::Scalar);
        self.result = Node::Str(Vec::new());
        let mut chomping = CLIP;
        let mut did_read = false;
        let mut detected_indent = false;
        let mut text_indent = node_indent;
        let mut empty_lines: i64 = 0;
        let mut at_more = false;
        while ch != 0 {
            self.position += 1;
            ch = self.ch();
            if ch == 43 || ch == 45 {
                if chomping == CLIP {
                    chomping = if ch == 43 { KEEP } else { STRIP };
                } else {
                    return self.err("repeat of a chomping mode identifier");
                }
            } else if (48..=57).contains(&ch) {
                let tmp = i64::from(ch - 48);
                if tmp == 0 {
                    return self.err("bad explicit indentation width of a block scalar; it cannot be less than one");
                } else if !detected_indent {
                    text_indent = node_indent + tmp - 1;
                    detected_indent = true;
                } else {
                    return self.err("repeat of an indentation width identifier");
                }
            } else {
                break;
            }
        }
        if is_ws(ch) {
            loop {
                self.position += 1;
                ch = self.ch();
                if !is_ws(ch) {
                    break;
                }
            }
            if ch == 35 {
                loop {
                    self.position += 1;
                    ch = self.ch();
                    if is_eol(ch) || ch == 0 {
                        break;
                    }
                }
            }
        }
        let nl = |n: i64| vec![10u16; n.max(0) as usize];
        while ch != 0 {
            self.read_line_break()?;
            self.line_indent = 0;
            ch = self.ch();
            while (!detected_indent || self.line_indent < text_indent) && ch == 32 {
                self.line_indent += 1;
                self.position += 1;
                ch = self.ch();
            }
            if !detected_indent && self.line_indent > text_indent {
                text_indent = self.line_indent;
            }
            if is_eol(ch) {
                empty_lines += 1;
                continue;
            }
            if self.line_indent < text_indent {
                if chomping == KEEP {
                    let add = nl(if did_read {
                        1 + empty_lines
                    } else {
                        empty_lines
                    });
                    self.result_str().extend(add);
                } else if chomping == CLIP && did_read {
                    self.result_str().push(10);
                }
                break;
            }
            let add: Vec<u16> = if folding {
                if is_ws(ch) {
                    at_more = true;
                    nl(if did_read {
                        1 + empty_lines
                    } else {
                        empty_lines
                    })
                } else if at_more {
                    at_more = false;
                    nl(empty_lines + 1)
                } else if empty_lines == 0 {
                    if did_read {
                        vec![32]
                    } else {
                        Vec::new()
                    }
                } else {
                    nl(empty_lines)
                }
            } else {
                nl(if did_read {
                    1 + empty_lines
                } else {
                    empty_lines
                })
            };
            self.result_str().extend(add);
            did_read = true;
            detected_indent = true;
            empty_lines = 0;
            let capture_start = self.position;
            while !is_eol(ch) && ch != 0 {
                self.position += 1;
                ch = self.ch();
            }
            self.capture_segment(capture_start, self.position, false)?;
        }
        Ok(true)
    }

    fn read_block_sequence(&mut self, node_indent: i64) -> R<bool> {
        let tag0 = self.tag.clone();
        let anchor0 = self.anchor.clone();
        let id = self.new_seq();
        if let Some(a) = self.anchor.clone() {
            self.set_anchor(&a, Node::Seq(id));
        }
        let mut detected = false;
        let mut ch = self.ch();
        while ch != 0 {
            if ch != 45 {
                break;
            }
            if !is_ws_or_eol(self.c(self.position + 1)) {
                break;
            }
            detected = true;
            self.position += 1;
            if self.skip_separation_space(true)? > 0 && self.line_indent <= node_indent {
                self.seq_push(id, Node::Null);
                ch = self.ch();
                continue;
            }
            let line0 = self.line;
            self.compose_node(node_indent, BLOCK_IN, false, true)?;
            let r = self.result.clone();
            self.seq_push(id, r);
            self.skip_separation_space(true)?;
            ch = self.ch();
            if (self.line == line0 || self.line_indent > node_indent) && ch != 0 {
                return self.err("bad indentation of a sequence entry");
            } else if self.line_indent < node_indent {
                break;
            }
        }
        if detected {
            self.tag = tag0;
            self.anchor = anchor0;
            self.kind = Some(Kind::Sequence);
            self.result = Node::Seq(id);
            return Ok(true);
        }
        Ok(false)
    }

    fn read_block_mapping(&mut self, node_indent: i64, flow_indent: i64) -> R<bool> {
        let tag0 = self.tag.clone();
        let anchor0 = self.anchor.clone();
        let id = self.new_map();
        let mut overridable = HashSet::new();
        let mut key_tag: Option<Vec<u16>> = None;
        let mut key_node = Node::Null;
        let mut value_node = Node::Null;
        let mut at_explicit = false;
        let mut detected = false;
        let mut allow_compact: bool;
        if let Some(a) = self.anchor.clone() {
            self.set_anchor(&a, Node::Map(id));
        }
        let mut ch = self.ch();
        while ch != 0 {
            let following = self.c(self.position + 1);
            let line0 = self.line;
            let pos0 = self.position;
            if (ch == 63 || ch == 58) && is_ws_or_eol(following) {
                if ch == 63 {
                    if at_explicit {
                        self.store_mapping_pair(
                            Some(id),
                            &mut overridable,
                            &key_tag,
                            &key_node,
                            Node::Null,
                            None,
                            None,
                        )?;
                        key_tag = None;
                        key_node = Node::Null;
                        value_node = Node::Null;
                    }
                    detected = true;
                    at_explicit = true;
                    allow_compact = true;
                } else if at_explicit {
                    at_explicit = false;
                    allow_compact = true;
                } else {
                    return self.err("incomplete explicit mapping pair; a key node is missed; or followed by a non-tabulated empty line");
                }
                self.position += 1;
                ch = following;
            } else if self.compose_node(flow_indent, FLOW_OUT, false, true)? {
                if self.line == line0 {
                    ch = self.ch();
                    while is_ws(ch) {
                        self.position += 1;
                        ch = self.ch();
                    }
                    if ch == 58 {
                        self.position += 1;
                        ch = self.ch();
                        if !is_ws_or_eol(ch) {
                            return self.err("a whitespace character is expected after the key-value separator within a block mapping");
                        }
                        if at_explicit {
                            self.store_mapping_pair(
                                Some(id),
                                &mut overridable,
                                &key_tag,
                                &key_node,
                                Node::Null,
                                None,
                                None,
                            )?;
                            value_node = Node::Null;
                        }
                        detected = true;
                        at_explicit = false;
                        allow_compact = false;
                        key_tag = self.tag.clone();
                        key_node = self.result.clone();
                    } else if detected {
                        return self
                            .err("can not read an implicit mapping pair; a colon is missed");
                    } else {
                        self.tag = tag0;
                        self.anchor = anchor0;
                        return Ok(true);
                    }
                } else if detected {
                    return self.err("can not read a block mapping entry; a multiline key may not be an implicit key");
                } else {
                    self.tag = tag0;
                    self.anchor = anchor0;
                    return Ok(true);
                }
            } else {
                break;
            }
            if self.line == line0 || self.line_indent > node_indent {
                if self.compose_node(node_indent, BLOCK_OUT, true, allow_compact)? {
                    if at_explicit {
                        key_node = self.result.clone();
                    } else {
                        value_node = self.result.clone();
                    }
                }
                if !at_explicit {
                    let v = std::mem::replace(&mut value_node, Node::Null);
                    self.store_mapping_pair(
                        Some(id),
                        &mut overridable,
                        &key_tag,
                        &key_node,
                        v,
                        Some(line0),
                        Some(pos0),
                    )?;
                    key_tag = None;
                    key_node = Node::Null;
                }
                self.skip_separation_space(true)?;
                ch = self.ch();
            }
            if self.line_indent > node_indent && ch != 0 {
                return self.err("bad indentation of a mapping entry");
            } else if self.line_indent < node_indent {
                break;
            }
        }
        if at_explicit {
            self.store_mapping_pair(
                Some(id),
                &mut overridable,
                &key_tag,
                &key_node,
                Node::Null,
                None,
                None,
            )?;
        }
        if detected {
            self.tag = tag0;
            self.anchor = anchor0;
            self.kind = Some(Kind::Mapping);
            self.result = Node::Map(id);
        }
        let _ = value_node;
        Ok(detected)
    }

    fn slice(&self, a: usize, b: usize) -> Vec<u16> {
        let n = self.input.len();
        let (a, b) = (a.min(n), b.min(n));
        if a >= b {
            Vec::new()
        } else {
            self.input[a..b].to_vec()
        }
    }

    fn read_tag_property(&mut self) -> R<bool> {
        let mut ch = self.ch();
        if ch != 33 {
            return Ok(false);
        }
        if self.tag.is_some() {
            return self.err("duplication of a tag property");
        }
        self.position += 1;
        ch = self.ch();
        let mut is_verbatim = false;
        let mut is_named = false;
        let mut handle: Vec<u16> = u("!");
        if ch == 60 {
            is_verbatim = true;
            self.position += 1;
            ch = self.ch();
        } else if ch == 33 {
            is_named = true;
            handle = u("!!");
            self.position += 1;
            ch = self.ch();
        }
        let mut pos0 = self.position;
        let name: Vec<u16>;
        if is_verbatim {
            loop {
                self.position += 1;
                ch = self.ch();
                if ch == 0 || ch == 62 {
                    break;
                }
            }
            if (self.position as i64) < self.length {
                name = self.slice(pos0, self.position);
                self.position += 1;
            } else {
                return self.err("unexpected end of the stream within a verbatim tag");
            }
        } else {
            while ch != 0 && !is_ws_or_eol(ch) {
                if ch == 33 {
                    if !is_named {
                        handle = self.slice(pos0 - 1, self.position + 1);
                        if !tag_handle_ok(&handle) {
                            return self.err("named tag handle cannot contain such characters");
                        }
                        is_named = true;
                        pos0 = self.position + 1;
                    } else {
                        return self.err("tag suffix cannot contain exclamation marks");
                    }
                }
                self.position += 1;
                ch = self.ch();
            }
            name = self.slice(pos0, self.position);
            if has_flow_indicator(&name) {
                return self.err("tag suffix cannot contain flow indicator characters");
            }
        }
        if !name.is_empty() && !tag_uri_ok(&name) {
            return self.err(&format!(
                "tag name cannot contain such characters: {}",
                lossy(&name)
            ));
        }
        self.tag = Some(if is_verbatim {
            name
        } else if let Some(prefix) = self.tag_map.get(&handle) {
            [prefix.clone(), name].concat()
        } else if handle == u("!") {
            [u("!"), name].concat()
        } else if handle == u("!!") {
            [u(TAG_PREFIX), name].concat()
        } else {
            return self.err(&format!("undeclared tag handle \"{}\"", lossy(&handle)));
        });
        Ok(true)
    }

    fn read_anchor_property(&mut self) -> R<bool> {
        let mut ch = self.ch();
        if ch != 38 {
            return Ok(false);
        }
        if self.anchor.is_some() {
            return self.err("duplication of an anchor property");
        }
        self.position += 1;
        ch = self.ch();
        let pos0 = self.position;
        while ch != 0 && !is_ws_or_eol(ch) && !is_flow_indicator(ch) {
            self.position += 1;
            ch = self.ch();
        }
        if self.position == pos0 {
            return self.err("name of an anchor node must contain at least one character");
        }
        self.anchor = Some(self.slice(pos0, self.position));
        Ok(true)
    }

    fn read_alias(&mut self) -> R<bool> {
        let mut ch = self.ch();
        if ch != 42 {
            return Ok(false);
        }
        self.position += 1;
        ch = self.ch();
        let pos0 = self.position;
        while ch != 0 && !is_ws_or_eol(ch) && !is_flow_indicator(ch) {
            self.position += 1;
            ch = self.ch();
        }
        if self.position == pos0 {
            return self.err("name of an alias node must contain at least one character");
        }
        let alias = self.slice(pos0, self.position);
        let Some(v) = self.anchor_map.get(&alias).cloned() else {
            return self.err(&format!("unidentified alias \"{}\"", lossy(&alias)));
        };
        self.result = v;
        self.skip_separation_space(true)?;
        Ok(true)
    }

    fn indent_status(&self, parent: i64) -> i32 {
        match self.line_indent.cmp(&parent) {
            std::cmp::Ordering::Greater => 1,
            std::cmp::Ordering::Equal => 0,
            std::cmp::Ordering::Less => -1,
        }
    }

    fn compose_node(
        &mut self,
        parent_indent: i64,
        ctx: u8,
        allow_to_seek: bool,
        allow_compact: bool,
    ) -> R<bool> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(YamlError::TooDeep);
        }
        let r = self.compose_node_inner(parent_indent, ctx, allow_to_seek, allow_compact);
        self.depth -= 1;
        r
    }

    fn compose_node_inner(
        &mut self,
        parent_indent: i64,
        ctx: u8,
        allow_to_seek: bool,
        allow_compact: bool,
    ) -> R<bool> {
        self.tag = None;
        self.anchor = None;
        self.kind = None;
        self.result = Node::Null;
        let block = ctx == BLOCK_OUT || ctx == BLOCK_IN;
        let allow_block_styles = block;
        let allow_block_scalars = block;
        let mut allow_block_collections = block;
        let mut indent_status = 1;
        let mut at_new_line = false;
        let mut has_content = false;
        if allow_to_seek && self.skip_separation_space(true)? > 0 {
            at_new_line = true;
            indent_status = self.indent_status(parent_indent);
        }
        if indent_status == 1 {
            while self.read_tag_property()? || self.read_anchor_property()? {
                if self.skip_separation_space(true)? > 0 {
                    at_new_line = true;
                    allow_block_collections = allow_block_styles;
                    indent_status = self.indent_status(parent_indent);
                } else {
                    allow_block_collections = false;
                }
            }
        }
        if allow_block_collections {
            allow_block_collections = at_new_line || allow_compact;
        }
        if indent_status == 1 || ctx == BLOCK_OUT {
            let flow_indent = if ctx == FLOW_IN || ctx == FLOW_OUT {
                parent_indent
            } else {
                parent_indent + 1
            };
            let block_indent = self.position as i64 - self.line_start as i64;
            if indent_status == 1 {
                if (allow_block_collections
                    && (self.read_block_sequence(block_indent)?
                        || self.read_block_mapping(block_indent, flow_indent)?))
                    || self.read_flow_collection(flow_indent)?
                {
                    has_content = true;
                } else {
                    if (allow_block_scalars && self.read_block_scalar(flow_indent)?)
                        || self.read_single_quoted()?
                        || self.read_double_quoted()?
                    {
                        has_content = true;
                    } else if self.read_alias()? {
                        has_content = true;
                        if self.tag.is_some() || self.anchor.is_some() {
                            return self.err("alias node should not have any properties");
                        }
                    } else if self.read_plain_scalar(flow_indent, ctx == FLOW_IN)? {
                        has_content = true;
                        if self.tag.is_none() {
                            self.tag = Some(u("?"));
                        }
                    }
                    if let Some(a) = self.anchor.clone() {
                        let r = self.result.clone();
                        self.set_anchor(&a, r);
                    }
                }
            } else if indent_status == 0 {
                has_content = allow_block_collections && self.read_block_sequence(block_indent)?;
            }
        }
        if let Some(tag) = self.tag.clone().filter(|t| *t != u("!")) {
            if tag == u("?") {
                if self.result != Node::Null && self.kind != Some(Kind::Scalar) {
                    return self.err(&format!(
                        "unacceptable node kind for !<?> tag; it should be \"scalar\", not \"{}\"",
                        Kind::name(self.kind)
                    ));
                }
                let data = match &self.result {
                    Node::Str(s) => Some(s.clone()),
                    _ => None,
                };
                let d = data.as_deref();
                let resolved = if resolve_null(d) {
                    Some((Node::Null, "null"))
                } else if resolve_bool(d) {
                    let s = d.expect("bool");
                    Some((
                        Node::Bool(is_str(s, "true") || is_str(s, "True") || is_str(s, "TRUE")),
                        "bool",
                    ))
                } else if resolve_int(d) {
                    Some((Node::Num(construct_int(d.expect("int"))), "int"))
                } else if resolve_float(d) {
                    Some((Node::Num(construct_float(d.expect("float"))), "float"))
                } else if d.is_some_and(|s| match_timestamp(s).is_some()) {
                    Some((
                        Node::Date(construct_timestamp(d.expect("ts")), self.obj_id()),
                        "timestamp",
                    ))
                } else if d.is_none() || d.is_some_and(|s| is_str(s, "<<")) {
                    Some((self.result.clone(), "merge"))
                } else {
                    None
                };
                if let Some((v, t)) = resolved {
                    self.result = v;
                    self.tag = Some(u(&format!("{TAG_PREFIX}{t}")));
                    if let Some(a) = self.anchor.clone() {
                        let r = self.result.clone();
                        self.set_anchor(&a, r);
                    }
                }
            } else {
                let short = tag.strip_prefix(u(TAG_PREFIX).as_slice()).map(lossy);
                let ty = short.as_deref().and_then(|s| {
                    TYPES
                        .iter()
                        .find(|(n, k)| *n == s && self.kind.is_none_or(|kk| kk == *k))
                });
                let Some(&(name, tkind)) = ty else {
                    return self.err(&format!("unknown tag !<{}>", lossy(&tag)));
                };
                if self.result != Node::Null && Some(tkind) != self.kind {
                    return self.err(&format!(
                        "unacceptable node kind for !<{}> tag; it should be \"{}\", not \"{}\"",
                        lossy(&tag),
                        Kind::name(Some(tkind)),
                        Kind::name(self.kind)
                    ));
                }
                match self.explicit(name)? {
                    Some(v) => {
                        self.result = v;
                        if let Some(a) = self.anchor.clone() {
                            let r = self.result.clone();
                            self.set_anchor(&a, r);
                        }
                    }
                    None => {
                        return self.err(&format!(
                            "cannot resolve a node with !<{}> explicit tag",
                            lossy(&tag)
                        ))
                    }
                }
            }
        }
        Ok(self.tag.is_some() || self.anchor.is_some() || has_content)
    }

    /// resolve + construct of an explicit type; `None` = not resolvable.
    fn explicit(&mut self, name: &str) -> R<Option<Node>> {
        let data = self.result.clone();
        let s = match &data {
            Node::Str(s) => Some(s.as_slice()),
            _ => None,
        };
        Ok(match name {
            // `resolveYamlNull(data)`: only `null` or a matching string (a number or object from an
            // implicitly resolved/composed node has no `length` → false).
            "null" => (matches!(data, Node::Null) || (s.is_some() && resolve_null(s)))
                .then_some(Node::Null),
            "bool" => resolve_bool(s).then(|| {
                let s = s.expect("bool");
                Node::Bool(is_str(s, "true") || is_str(s, "True") || is_str(s, "TRUE"))
            }),
            "int" => resolve_int(s).then(|| Node::Num(construct_int(s.expect("int")))),
            "float" => resolve_float(s).then(|| Node::Num(construct_float(s.expect("float")))),
            "timestamp" => s
                .filter(|s| match_timestamp(s).is_some())
                .map(|s| Node::Date(construct_timestamp(s), self.obj_id())),
            "merge" => (s.is_none() || s.is_some_and(|s| is_str(s, "<<"))).then_some(data.clone()),
            "binary" => resolve_binary(s)
                .then(|| Node::Bin(construct_binary(s.expect("bin")), self.obj_id())),
            "str" => Some(match data {
                Node::Null => Node::Str(Vec::new()),
                d => d,
            }),
            "seq" => Some(match data {
                Node::Null => Node::Seq(self.new_seq()),
                d => d,
            }),
            "map" => Some(match data {
                Node::Null => Node::Map(self.new_map()),
                d => d,
            }),
            "omap" => match data {
                Node::Null => Some(Node::Seq(self.new_seq())),
                Node::Seq(id) => self.omap_ok(id).then_some(data),
                _ => None,
            },
            "pairs" => match data {
                Node::Null => Some(Node::Seq(self.new_seq())),
                Node::Seq(id) => {
                    let Container::Seq(items) = &self.arena[id] else {
                        unreachable!()
                    };
                    let items = items.clone();
                    let mut pairs = Vec::new();
                    for it in &items {
                        let Node::Map(m) = it else { return Ok(None) };
                        let m = self.map(*m);
                        if m.entries.len() != 1 {
                            return Ok(None);
                        }
                        pairs.push(m.entries[0].clone());
                    }
                    let out = self.new_seq();
                    for (k, v) in pairs {
                        let p = self.new_seq();
                        self.seq_push(p, Node::Str(k));
                        self.seq_push(p, v);
                        self.seq_push(out, Node::Seq(p));
                    }
                    Some(Node::Seq(out))
                }
                _ => None,
            },
            "set" => match data {
                Node::Null => Some(Node::Map(self.new_map())),
                Node::Map(id) => self
                    .map(id)
                    .entries
                    .iter()
                    .all(|(_, v)| *v == Node::Null)
                    .then_some(data),
                _ => None,
            },
            _ => None,
        })
    }

    fn omap_ok(&self, id: usize) -> bool {
        let Container::Seq(items) = &self.arena[id] else {
            return false;
        };
        let mut seen = HashSet::new();
        for it in items {
            let Node::Map(m) = it else { return false };
            let m = self.map(*m);
            if m.entries.len() != 1 {
                return false;
            }
            if !seen.insert(m.entries[0].0.clone()) {
                return false;
            }
        }
        true
    }

    fn read_document(&mut self) -> R<()> {
        self.version = None;
        self.tag_map.clear();
        self.anchor_map.clear();
        let mut has_directives = false;
        while self.ch() != 0 {
            self.skip_separation_space(true)?;
            let mut ch = self.ch();
            if self.line_indent > 0 || ch != 37 {
                break;
            }
            has_directives = true;
            self.position += 1;
            ch = self.ch();
            let mut pos0 = self.position;
            while ch != 0 && !is_ws_or_eol(ch) {
                self.position += 1;
                ch = self.ch();
            }
            let name = self.slice(pos0, self.position);
            let mut args: Vec<Vec<u16>> = Vec::new();
            if name.is_empty() {
                return self.err("directive name must not be less than one character in length");
            }
            while ch != 0 {
                while is_ws(ch) {
                    self.position += 1;
                    ch = self.ch();
                }
                if ch == 35 {
                    loop {
                        self.position += 1;
                        ch = self.ch();
                        if ch == 0 || is_eol(ch) {
                            break;
                        }
                    }
                    break;
                }
                if is_eol(ch) {
                    break;
                }
                pos0 = self.position;
                while ch != 0 && !is_ws_or_eol(ch) {
                    self.position += 1;
                    ch = self.ch();
                }
                args.push(self.slice(pos0, self.position));
            }
            if ch != 0 {
                self.read_line_break()?;
            }
            if name == u("YAML") {
                if self.version.is_some() {
                    return self.err("duplication of %YAML directive");
                }
                if args.len() != 1 {
                    return self.err("YAML directive accepts exactly one argument");
                }
                let a = &args[0];
                let dot = a.iter().position(|c| *c == 46);
                let ok = dot.is_some_and(|d| {
                    d > 0
                        && d + 1 < a.len()
                        && a[..d].iter().all(|c| is_dec(*c))
                        && a[d + 1..].iter().all(|c| is_dec(*c))
                });
                if !ok {
                    return self.err("ill-formed argument of the YAML directive");
                }
                let major = parse_dec(&a[..dot.expect("dot")]);
                if major != 1.0 {
                    return self.err("unacceptable YAML version of the document");
                }
                self.version = Some(a.clone());
            } else if name == u("TAG") {
                if args.len() != 2 {
                    return self.err("TAG directive accepts exactly two arguments");
                }
                let (handle, prefix) = (args[0].clone(), args[1].clone());
                if !tag_handle_ok(&handle) {
                    return self.err("ill-formed tag handle (first argument) of the TAG directive");
                }
                if self.tag_map.contains_key(&handle) {
                    return self.err(&format!(
                        "there is a previously declared suffix for \"{}\" tag handle",
                        lossy(&handle)
                    ));
                }
                if !tag_uri_ok(&prefix) {
                    return self
                        .err("ill-formed tag prefix (second argument) of the TAG directive");
                }
                self.tag_map.insert(handle, prefix);
            }
        }
        self.skip_separation_space(true)?;
        if self.line_indent == 0
            && self.c(self.position) == 45
            && self.c(self.position + 1) == 45
            && self.c(self.position + 2) == 45
        {
            self.position += 3;
            self.skip_separation_space(true)?;
        } else if has_directives {
            return self.err("directives end mark is expected");
        }
        self.compose_node(self.line_indent - 1, BLOCK_OUT, false, true)?;
        self.skip_separation_space(true)?;
        self.documents.push(self.result.clone());
        if self.position == self.line_start && self.test_document_separator() {
            if self.ch() == 46 {
                self.position += 3;
                self.skip_separation_space(true)?;
            }
            return Ok(());
        }
        if (self.position as i64) < self.length - 1 {
            return self.err("end of the stream or a document separator is expected");
        }
        Ok(())
    }

    fn materialize(
        &self,
        n: &Node,
        stack: &mut Vec<usize>,
        count: &mut usize,
        memo: &mut HashMap<(u8, usize), YamlValue>,
    ) -> R<YamlValue> {
        let key = match n {
            Node::Date(_, id) => Some((0, *id)),
            Node::Bin(_, id) => Some((1, *id)),
            Node::Seq(id) | Node::Map(id) => Some((2, *id)),
            _ => None,
        };
        if let Some(v) = key.and_then(|k| memo.get(&k)) {
            if let Node::Seq(id) | Node::Map(id) = n {
                if stack.contains(id) {
                    return Err(YamlError::Cyclic);
                }
            }
            return Ok(v.clone());
        }
        *count += 1;
        if *count > MAX_NODES {
            return Err(YamlError::TooLarge);
        }
        let v = match n {
            Node::Null => YamlValue::Null,
            Node::Bool(b) => YamlValue::Bool(*b),
            Node::Num(x) => YamlValue::Number(*x),
            Node::Str(s) => YamlValue::String(s.clone()),
            Node::Date(t, _) => YamlValue::Date(Rc::new(*t)),
            Node::Bin(b, _) => YamlValue::Binary(Rc::new(b.clone())),
            Node::Seq(id) | Node::Map(id) => {
                if stack.contains(id) {
                    return Err(YamlError::Cyclic);
                }
                stack.push(*id);
                let v = match &self.arena[*id] {
                    Container::Seq(items) => YamlValue::Seq(Rc::new(
                        items
                            .iter()
                            .map(|x| self.materialize(x, stack, count, memo))
                            .collect::<R<_>>()?,
                    )),
                    Container::Map(m) => YamlValue::Map(Rc::new(
                        m.keys_in_order()
                            .into_iter()
                            .map(|i| {
                                let (k, v) = &m.entries[i];
                                Ok((k.clone(), self.materialize(v, stack, count, memo)?))
                            })
                            .collect::<R<_>>()?,
                    )),
                };
                stack.pop();
                v
            }
        };
        if let Some(k) = key {
            memo.insert(k, v.clone());
        }
        Ok(v)
    }
}

/// `Mark.prototype.toString()` (no file name).
fn mark_string(buffer: &[u16], position: i64, line: i64, column: i64) -> String {
    let mut s = format!("at line {}, column {}", line + 1, column + 1);
    if buffer.is_empty() {
        return s;
    }
    let stop = |c: u16| matches!(c, 0 | 13 | 10 | 0x85 | 0x2028 | 0x2029);
    let at = |i: i64| buffer.get(i as usize).copied().unwrap_or(0);
    let len = buffer.len() as i64;
    let mut head = "";
    let mut start = position;
    while start > 0 && !stop(at(start - 1)) {
        start -= 1;
        if (position - start) as f64 > 75.0 / 2.0 - 1.0 {
            head = " ... ";
            start += 5;
            break;
        }
    }
    let mut tail = "";
    let mut end = position;
    while end < len && !stop(at(end)) {
        end += 1;
        if (end - position) as f64 > 75.0 / 2.0 - 1.0 {
            tail = " ... ";
            end -= 5;
            break;
        }
    }
    let (a, b) = (start.clamp(0, len), end.clamp(0, len));
    let snippet = if a < b {
        lossy(&buffer[a as usize..b as usize])
    } else {
        String::new()
    };
    s.push_str(":\n");
    s.push_str("    ");
    s.push_str(head);
    s.push_str(&snippet);
    s.push_str(tail);
    s.push('\n');
    s.push_str(&" ".repeat((4 + position - start + head.len() as i64).max(0) as usize));
    s.push('^');
    s
}

/// `safeLoad(input)` on UTF-16 code units: `Ok(None)` is `undefined` (no document).
pub fn safe_load_utf16(input: &[u16]) -> R<Option<YamlValue>> {
    let mut input = input.to_vec();
    if !input.is_empty() {
        let last = input[input.len() - 1];
        if last != 10 && last != 13 {
            input.push(10);
        }
        if input[0] == 0xfeff {
            input.remove(0);
        }
    }
    let length = input.len() as i64;
    let mut st = State {
        input,
        length,
        position: 0,
        line: 0,
        line_start: 0,
        line_indent: 0,
        version: None,
        tag_map: HashMap::new(),
        anchor_map: HashMap::new(),
        tag: None,
        anchor: None,
        kind: None,
        result: Node::Null,
        documents: Vec::new(),
        total_merge_keys: 0,
        arena: Vec::new(),
        depth: 0,
        obj_ids: Cell::new(0),
    };
    if let Some(p) = st.input.iter().position(|c| *c == 0) {
        st.position = p;
        return st.err("null byte is not allowed in input");
    }
    st.input.push(0);
    while st.ch() == 32 {
        st.line_indent += 1;
        st.position += 1;
    }
    while (st.position as i64) < st.length - 1 {
        st.read_document()?;
    }
    match st.documents.len() {
        0 => Ok(None),
        1 => {
            let doc = st.documents[0].clone();
            Ok(Some(st.materialize(
                &doc,
                &mut Vec::new(),
                &mut 0,
                &mut HashMap::new(),
            )?))
        }
        _ => Err(YamlError::Exception(
            "expected a single document in the stream, but found more".into(),
        )),
    }
}

/// `safeLoad(input)`.
pub fn safe_load(input: &str) -> R<Option<YamlValue>> {
    safe_load_utf16(&input.encode_utf16().collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(s: &str) -> String {
        match safe_load(s) {
            Ok(Some(v)) => v.canonical(),
            Ok(None) => "undefined".into(),
            Err(YamlError::Exception(m)) => format!("E:{m}"),
            Err(e) => format!("{e:?}"),
        }
    }

    #[test]
    fn basics() {
        assert_eq!(
            c("a: 1\nb: [x, 0x1F, 1:30]\n"),
            "{\"a\":n(1),\"b\":[\"x\",n(31),n(90)]}"
        );
        assert_eq!(
            c("d: 2001-12-14t21:59:43.10-05:00"),
            "{\"d\":d(2001-12-15T02:59:43.100Z)}"
        );
        assert_eq!(
            c("x: &a {k: v}\ny:\n  <<: *a\n  z: 1"),
            "{\"x\":{\"k\":\"v\"},\"y\":{\"k\":\"v\",\"z\":n(1)}}"
        );
        assert_eq!(
            c("a: 1\na: 2"),
            "E:duplicated mapping key at line 2, column 1:\n    a: 2\n    ^"
        );
        assert_eq!(c(""), "undefined");
        assert_eq!(c("~"), "null");
    }
}
