//! Port of `jsonc-parser@3.3.1` `parse()` + `printParseErrorCode()` (MIT, Microsoft), as used by
//! `apps/server/src/jsonc.ts` (`readJsoncFile`). Byte-for-byte parity is checked by
//! `lawoss/rust/parity/jsonc.ts`.
//!
//! Faithfully reproduced quirks (do not "fix" them, the TS server depends on them):
//! - the scanner works on UTF-16 code units; error `offset`/`length` are UTF-16 units;
//! - an unterminated `/*` comment reports a token length one past the end of the text;
//! - `\uXXXX` escapes may produce lone surrogates (kept as raw `u16`);
//! - objects follow JS property semantics: duplicate keys keep their first position with the
//!   last value, canonical array-index keys (`"0"`, `"12"`) enumerate first in ascending
//!   numeric order, and a `__proto__` key never becomes an own property;
//! - numbers follow `Number(text)`, so `1e400` is `Infinity` and `-0` stays negative zero.
//!
//! One intentional difference: the TS parser is recursive and throws `RangeError` on extremely
//! deep nesting; here nesting deeper than [`MAX_DEPTH`] returns [`NestingTooDeep`].

use std::collections::HashMap;

/// Maximum nesting depth of arrays/objects (the TS parser overflows its stack well above this).
pub const MAX_DEPTH: usize = 1000;

/// Nesting exceeded [`MAX_DEPTH`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NestingTooDeep;

/// `ParseErrorCode` of jsonc-parser (same numeric values).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ParseErrorCode {
    InvalidSymbol = 1,
    InvalidNumberFormat = 2,
    PropertyNameExpected = 3,
    ValueExpected = 4,
    ColonExpected = 5,
    CommaExpected = 6,
    CloseBraceExpected = 7,
    CloseBracketExpected = 8,
    EndOfFileExpected = 9,
    InvalidCommentToken = 10,
    UnexpectedEndOfComment = 11,
    UnexpectedEndOfString = 12,
    UnexpectedEndOfNumber = 13,
    InvalidUnicode = 14,
    InvalidEscapeCharacter = 15,
    InvalidCharacter = 16,
}

impl ParseErrorCode {
    /// Numeric code as reported in `errors[].error`.
    pub fn code(self) -> u8 {
        self as u8
    }
}

/// `printParseErrorCode` for a numeric code (unknown codes give `<unknown ParseErrorCode>`).
pub fn print_parse_error_code(code: u32) -> &'static str {
    match code {
        1 => "InvalidSymbol",
        2 => "InvalidNumberFormat",
        3 => "PropertyNameExpected",
        4 => "ValueExpected",
        5 => "ColonExpected",
        6 => "CommaExpected",
        7 => "CloseBraceExpected",
        8 => "CloseBracketExpected",
        9 => "EndOfFileExpected",
        10 => "InvalidCommentToken",
        11 => "UnexpectedEndOfComment",
        12 => "UnexpectedEndOfString",
        13 => "UnexpectedEndOfNumber",
        14 => "InvalidUnicode",
        15 => "InvalidEscapeCharacter",
        16 => "InvalidCharacter",
        _ => "<unknown ParseErrorCode>",
    }
}

/// One entry of the `errors` array filled by `parse()`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ParseError {
    pub error: ParseErrorCode,
    /// UTF-16 offset of the offending token.
    pub offset: usize,
    /// UTF-16 length of the offending token (may reach past the end, see module docs).
    pub length: usize,
}

/// `ParseOptions` of jsonc-parser.
#[derive(Debug, Clone, Copy, Default)]
pub struct ParseOptions {
    pub disallow_comments: bool,
    pub allow_trailing_comma: bool,
    pub allow_empty_content: bool,
}

impl ParseOptions {
    /// Options used by `readJsoncFile`: `{ allowTrailingComma: true }`.
    pub const READ_JSONC_FILE: Self = Self {
        disallow_comments: false,
        allow_trailing_comma: true,
        allow_empty_content: false,
    };
}

/// A JavaScript object built by repeated `obj[key] = value`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct JsObject {
    entries: Vec<(Vec<u16>, JsValue)>,
    index: HashMap<Vec<u16>, usize>,
}

const PROTO: &[u16] = &[95, 95, 112, 114, 111, 116, 111, 95, 95]; // "__proto__"

impl JsObject {
    /// `obj[key] = value` on a plain object literal.
    pub fn set(&mut self, key: Vec<u16>, value: JsValue) {
        if key == PROTO {
            return; // [[SetPrototypeOf]] or a no-op, never an own property.
        }
        if let Some(&i) = self.index.get(&key) {
            self.entries[i].1 = value;
        } else {
            self.index.insert(key.clone(), self.entries.len());
            self.entries.push((key, value));
        }
    }

    /// `CreateDataProperty` (`JSON.parse`, object literals): `__proto__` is an ordinary key.
    pub fn define(&mut self, key: Vec<u16>, value: JsValue) {
        if let Some(&i) = self.index.get(&key) {
            self.entries[i].1 = value;
        } else {
            self.index.insert(key.clone(), self.entries.len());
            self.entries.push((key, value));
        }
    }

    /// Own property lookup.
    pub fn get(&self, key: &[u16]) -> Option<&JsValue> {
        self.index.get(key).map(|&i| &self.entries[i].1)
    }

    /// Own property lookup by Rust string key.
    pub fn get_str(&self, key: &str) -> Option<&JsValue> {
        self.get(&key.encode_utf16().collect::<Vec<_>>())
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Entries in `Object.keys` order (array indices ascending, then insertion order).
    pub fn entries(&self) -> Vec<(&[u16], &JsValue)> {
        let mut idx: Vec<(u32, usize)> = Vec::new();
        let mut rest: Vec<usize> = Vec::new();
        for (i, (k, _)) in self.entries.iter().enumerate() {
            match array_index(k) {
                Some(n) => idx.push((n, i)),
                None => rest.push(i),
            }
        }
        idx.sort_unstable();
        idx.into_iter()
            .map(|(_, i)| i)
            .chain(rest)
            .map(|i| (self.entries[i].0.as_slice(), &self.entries[i].1))
            .collect()
    }
}

/// Canonical array index (`"0"` or no leading zero, value < 2^32 - 1).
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

/// A value produced by `parse()`. Strings are UTF-16 because escapes may yield lone surrogates.
#[derive(Debug, Clone, PartialEq)]
pub enum JsValue {
    Null,
    Bool(bool),
    Number(f64),
    String(Vec<u16>),
    Array(Vec<JsValue>),
    Object(JsObject),
}

impl JsValue {
    /// Converts to `serde_json::Value` like `JSON.parse(JSON.stringify(v))`: non-finite numbers
    /// become `null`, `-0` becomes `0`, lone surrogates become U+FFFD.
    pub fn to_serde(&self) -> serde_json::Value {
        use serde_json::Value as V;
        match self {
            JsValue::Null => V::Null,
            JsValue::Bool(b) => V::Bool(*b),
            JsValue::Number(n) if !n.is_finite() => V::Null,
            JsValue::Number(n) => {
                let n = if *n == 0.0 { 0.0 } else { *n };
                if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
                    V::from(n as i64)
                } else {
                    serde_json::Number::from_f64(n).map_or(V::Null, V::Number)
                }
            }
            JsValue::String(s) => V::String(String::from_utf16_lossy(s)),
            JsValue::Array(a) => V::Array(a.iter().map(JsValue::to_serde).collect()),
            JsValue::Object(o) => V::Object(
                o.entries()
                    .into_iter()
                    .map(|(k, v)| (String::from_utf16_lossy(k), v.to_serde()))
                    .collect(),
            ),
        }
    }

    /// Exact, lossless rendering used by the parity script: JSON with `JSON.stringify` string
    /// escaping, but numbers written as `n(<String(number)>)` (`-0` as `n(-0)`).
    pub fn canonical(&self) -> String {
        let mut out = String::new();
        self.write_canonical(&mut out);
        out
    }

    fn write_canonical(&self, out: &mut String) {
        match self {
            JsValue::Null => out.push_str("null"),
            JsValue::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            JsValue::Number(n) => {
                out.push_str("n(");
                if *n == 0.0 && n.is_sign_negative() {
                    out.push_str("-0");
                } else {
                    out.push_str(&js_number_to_string(*n));
                }
                out.push(')');
            }
            JsValue::String(s) => js_quote(s, out),
            JsValue::Array(a) => {
                out.push('[');
                for (i, v) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    v.write_canonical(out);
                }
                out.push(']');
            }
            JsValue::Object(o) => {
                out.push('{');
                for (i, (k, v)) in o.entries().into_iter().enumerate() {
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
}

/// `JSON.stringify` for a string (well-formed escaping of lone surrogates).
pub fn js_quote(s: &[u16], out: &mut String) {
    out.push('"');
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        match c {
            0x22 => out.push_str("\\\""),
            0x5c => out.push_str("\\\\"),
            0x08 => out.push_str("\\b"),
            0x0c => out.push_str("\\f"),
            0x0a => out.push_str("\\n"),
            0x0d => out.push_str("\\r"),
            0x09 => out.push_str("\\t"),
            0..=0x1f => out.push_str(&format!("\\u{c:04x}")),
            0xd800..=0xdbff if i + 1 < s.len() && (0xdc00..=0xdfff).contains(&s[i + 1]) => {
                let cp = 0x10000 + ((u32::from(c) - 0xd800) << 10) + (u32::from(s[i + 1]) - 0xdc00);
                out.push(char::from_u32(cp).unwrap_or('\u{fffd}'));
                i += 1;
            }
            0xd800..=0xdfff => out.push_str(&format!("\\u{c:04x}")),
            _ => out.push(char::from_u32(u32::from(c)).unwrap_or('\u{fffd}')),
        }
        i += 1;
    }
    out.push('"');
}

/// ECMAScript `Number::toString(x)` (radix 10).
pub fn js_number_to_string(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x == 0.0 {
        return "0".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    let sign = if x < 0.0 { "-" } else { "" };
    // `{:e}` prints the shortest round-trip digits: d[.ddd]e<exp>.
    let e = format!("{:e}", x.abs());
    let (mant, exp) = e.split_once('e').expect("exponent");
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp.parse::<i32>().expect("exp") + 1;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let es = if n > 0 { "+" } else { "-" };
        let ea = (n - 1).abs();
        if k == 1 {
            format!("{digits}e{es}{ea}")
        } else {
            format!("{}.{}e{es}{ea}", &digits[..1], &digits[1..])
        }
    };
    format!("{sign}{body}")
}

// ---------------------------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Tok {
    OpenBrace,
    CloseBrace,
    OpenBracket,
    CloseBracket,
    Comma,
    Colon,
    Null,
    True,
    False,
    String,
    Numeric,
    LineComment,
    BlockComment,
    LineBreak,
    Trivia,
    Unknown,
    Eof,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ScanError {
    None,
    UnexpectedEndOfComment,
    UnexpectedEndOfString,
    UnexpectedEndOfNumber,
    InvalidUnicode,
    InvalidEscapeCharacter,
    InvalidCharacter,
}

fn is_ws(c: Option<u16>) -> bool {
    matches!(c, Some(32 | 9))
}
fn is_lb(c: Option<u16>) -> bool {
    matches!(c, Some(10 | 13))
}
fn is_digit(c: Option<u16>) -> bool {
    matches!(c, Some(48..=57))
}

pub(crate) struct Scanner<'a> {
    pub(crate) text: &'a [u16],
    pub(crate) pos: usize,
    pub(crate) value: Vec<u16>,
    pub(crate) token: Tok,
    pub(crate) token_offset: usize,
    pub(crate) scan_error: ScanError,
}

impl<'a> Scanner<'a> {
    pub(crate) fn new(text: &'a [u16]) -> Self {
        Self {
            text,
            pos: 0,
            value: Vec::new(),
            token: Tok::Unknown,
            token_offset: 0,
            scan_error: ScanError::None,
        }
    }
    fn at(&self, p: usize) -> Option<u16> {
        self.text.get(p).copied()
    }
    fn sub(&self, a: usize, b: usize) -> &'a [u16] {
        let len = self.text.len();
        let (a, b) = (a.min(len), b.min(len));
        &self.text[a.min(b)..a.max(b)]
    }

    fn scan_hex4(&mut self) -> i32 {
        let mut digits = 0;
        let mut value: i32 = 0;
        while digits < 4 {
            let d = match self.at(self.pos) {
                Some(c @ 48..=57) => c - 48,
                Some(c @ 65..=70) => c - 65 + 10,
                Some(c @ 97..=102) => c - 97 + 10,
                _ => break,
            };
            value = value * 16 + i32::from(d);
            self.pos += 1;
            digits += 1;
        }
        if digits < 4 {
            -1
        } else {
            value
        }
    }

    fn scan_number(&mut self) -> &'a [u16] {
        let len = self.text.len();
        let start = self.pos;
        if self.at(self.pos) == Some(48) {
            self.pos += 1;
        } else {
            self.pos += 1;
            while self.pos < len && is_digit(self.at(self.pos)) {
                self.pos += 1;
            }
        }
        if self.pos < len && self.at(self.pos) == Some(46) {
            self.pos += 1;
            if self.pos < len && is_digit(self.at(self.pos)) {
                self.pos += 1;
                while self.pos < len && is_digit(self.at(self.pos)) {
                    self.pos += 1;
                }
            } else {
                self.scan_error = ScanError::UnexpectedEndOfNumber;
                return self.sub(start, self.pos);
            }
        }
        let mut end = self.pos;
        if self.pos < len && matches!(self.at(self.pos), Some(69 | 101)) {
            self.pos += 1;
            if matches!(self.at(self.pos), Some(43 | 45)) {
                self.pos += 1;
            }
            if self.pos < len && is_digit(self.at(self.pos)) {
                self.pos += 1;
                while self.pos < len && is_digit(self.at(self.pos)) {
                    self.pos += 1;
                }
                end = self.pos;
            } else {
                self.scan_error = ScanError::UnexpectedEndOfNumber;
            }
        }
        self.sub(start, end)
    }

    fn scan_string(&mut self) -> Vec<u16> {
        let len = self.text.len();
        let mut result = Vec::new();
        let mut start = self.pos;
        loop {
            if self.pos >= len {
                result.extend_from_slice(self.sub(start, self.pos));
                self.scan_error = ScanError::UnexpectedEndOfString;
                break;
            }
            let ch = self.text[self.pos];
            if ch == 34 {
                result.extend_from_slice(self.sub(start, self.pos));
                self.pos += 1;
                break;
            }
            if ch == 92 {
                result.extend_from_slice(self.sub(start, self.pos));
                self.pos += 1;
                if self.pos >= len {
                    self.scan_error = ScanError::UnexpectedEndOfString;
                    break;
                }
                let ch2 = self.text[self.pos];
                self.pos += 1;
                match ch2 {
                    34 => result.push(34),
                    92 => result.push(92),
                    47 => result.push(47),
                    98 => result.push(8),
                    102 => result.push(12),
                    110 => result.push(10),
                    114 => result.push(13),
                    116 => result.push(9),
                    117 => {
                        let ch3 = self.scan_hex4();
                        if ch3 >= 0 {
                            result.push(ch3 as u16);
                        } else {
                            self.scan_error = ScanError::InvalidUnicode;
                        }
                    }
                    _ => self.scan_error = ScanError::InvalidEscapeCharacter,
                }
                start = self.pos;
                continue;
            }
            if ch <= 0x1f {
                if is_lb(Some(ch)) {
                    result.extend_from_slice(self.sub(start, self.pos));
                    self.scan_error = ScanError::UnexpectedEndOfString;
                    break;
                }
                self.scan_error = ScanError::InvalidCharacter;
            }
            self.pos += 1;
        }
        result
    }

    fn is_unknown_content(c: Option<u16>) -> bool {
        if is_ws(c) || is_lb(c) {
            return false;
        }
        !matches!(c, Some(125 | 93 | 123 | 91 | 34 | 58 | 44 | 47))
    }

    pub(crate) fn scan(&mut self) -> Tok {
        self.token = self.scan_inner();
        self.token
    }

    fn scan_inner(&mut self) -> Tok {
        let len = self.text.len();
        self.value.clear();
        self.scan_error = ScanError::None;
        self.token_offset = self.pos;
        if self.pos >= len {
            self.token_offset = len;
            return Tok::Eof;
        }
        let mut code = self.at(self.pos);
        if is_ws(code) {
            while is_ws(code) {
                self.pos += 1;
                code = self.at(self.pos);
            }
            return Tok::Trivia;
        }
        if is_lb(code) {
            self.pos += 1;
            if code == Some(13) && self.at(self.pos) == Some(10) {
                self.pos += 1;
            }
            return Tok::LineBreak;
        }
        match code.expect("pos < len") {
            123 => {
                self.pos += 1;
                Tok::OpenBrace
            }
            125 => {
                self.pos += 1;
                Tok::CloseBrace
            }
            91 => {
                self.pos += 1;
                Tok::OpenBracket
            }
            93 => {
                self.pos += 1;
                Tok::CloseBracket
            }
            58 => {
                self.pos += 1;
                Tok::Colon
            }
            44 => {
                self.pos += 1;
                Tok::Comma
            }
            34 => {
                self.pos += 1;
                self.value = self.scan_string();
                Tok::String
            }
            47 => {
                if self.at(self.pos + 1) == Some(47) {
                    self.pos += 2;
                    while self.pos < len && !is_lb(self.at(self.pos)) {
                        self.pos += 1;
                    }
                    return Tok::LineComment;
                }
                if self.at(self.pos + 1) == Some(42) {
                    self.pos += 2;
                    let safe = len - 1;
                    let mut closed = false;
                    while self.pos < safe {
                        let ch = self.at(self.pos);
                        if ch == Some(42) && self.at(self.pos + 1) == Some(47) {
                            self.pos += 2;
                            closed = true;
                            break;
                        }
                        self.pos += 1;
                        if ch == Some(13) && self.at(self.pos) == Some(10) {
                            self.pos += 1;
                        }
                    }
                    if !closed {
                        self.pos += 1;
                        self.scan_error = ScanError::UnexpectedEndOfComment;
                    }
                    return Tok::BlockComment;
                }
                self.pos += 1;
                Tok::Unknown
            }
            45 => {
                self.value.push(45);
                self.pos += 1;
                if self.pos == len || !is_digit(self.at(self.pos)) {
                    return Tok::Unknown;
                }
                let n = self.scan_number();
                self.value.extend_from_slice(n);
                Tok::Numeric
            }
            48..=57 => {
                let n = self.scan_number();
                self.value.extend_from_slice(n);
                Tok::Numeric
            }
            _ => {
                while self.pos < len && Self::is_unknown_content(code) {
                    self.pos += 1;
                    code = self.at(self.pos);
                }
                if self.token_offset != self.pos {
                    let word = self.sub(self.token_offset, self.pos);
                    return match word {
                        [116, 114, 117, 101] => Tok::True,
                        [102, 97, 108, 115, 101] => Tok::False,
                        [110, 117, 108, 108] => Tok::Null,
                        _ => Tok::Unknown,
                    };
                }
                self.pos += 1;
                Tok::Unknown
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------
// visit()
// ---------------------------------------------------------------------------------------------

/// Callbacks of `visit()` (offset/length of the current token, in UTF-16 units).
pub(crate) trait Visitor {
    fn object_begin(&mut self, offset: usize, length: usize);
    fn object_property(&mut self, name: Vec<u16>, offset: usize, length: usize);
    fn object_end(&mut self, offset: usize, length: usize);
    fn array_begin(&mut self, offset: usize, length: usize);
    fn array_end(&mut self, offset: usize, length: usize);
    fn literal(&mut self, value: JsValue, offset: usize, length: usize);
    fn separator(&mut self, sep: u16, offset: usize, length: usize);
    fn error(&mut self, error: ParseErrorCode, offset: usize, length: usize);
}

struct Parser<'a, V: Visitor> {
    sc: Scanner<'a>,
    opts: ParseOptions,
    v: V,
    depth: usize,
}

impl<V: Visitor> Parser<'_, V> {
    fn off(&self) -> (usize, usize) {
        (self.sc.token_offset, self.sc.pos - self.sc.token_offset)
    }

    fn error(&mut self, error: ParseErrorCode) {
        let (o, l) = self.off();
        self.v.error(error, o, l);
    }

    fn scan_next(&mut self) -> Tok {
        loop {
            let token = self.sc.scan();
            match self.sc.scan_error {
                ScanError::InvalidUnicode => self.error(ParseErrorCode::InvalidUnicode),
                ScanError::InvalidEscapeCharacter => {
                    self.error(ParseErrorCode::InvalidEscapeCharacter)
                }
                ScanError::UnexpectedEndOfNumber => {
                    self.error(ParseErrorCode::UnexpectedEndOfNumber)
                }
                ScanError::UnexpectedEndOfComment => {
                    if !self.opts.disallow_comments {
                        self.error(ParseErrorCode::UnexpectedEndOfComment)
                    }
                }
                ScanError::UnexpectedEndOfString => {
                    self.error(ParseErrorCode::UnexpectedEndOfString)
                }
                ScanError::InvalidCharacter => self.error(ParseErrorCode::InvalidCharacter),
                ScanError::None => {}
            }
            match token {
                Tok::LineComment | Tok::BlockComment => {
                    if self.opts.disallow_comments {
                        self.error(ParseErrorCode::InvalidCommentToken);
                    }
                }
                Tok::Unknown => self.error(ParseErrorCode::InvalidSymbol),
                Tok::Trivia | Tok::LineBreak => {}
                _ => return token,
            }
        }
    }

    fn handle_error(
        &mut self,
        error: ParseErrorCode,
        skip_until_after: &[Tok],
        skip_until: &[Tok],
    ) {
        self.error(error);
        if skip_until_after.len() + skip_until.len() > 0 {
            let mut token = self.sc.token;
            while token != Tok::Eof {
                if skip_until_after.contains(&token) {
                    self.scan_next();
                    break;
                } else if skip_until.contains(&token) {
                    break;
                }
                token = self.scan_next();
            }
        }
    }

    fn deeper(&mut self) -> Result<(), NestingTooDeep> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            Err(NestingTooDeep)
        } else {
            Ok(())
        }
    }

    fn parse_string(&mut self, is_value: bool) {
        let value = std::mem::take(&mut self.sc.value);
        let (o, l) = self.off();
        if is_value {
            self.v.literal(JsValue::String(value), o, l);
        } else {
            self.v.object_property(value, o, l);
        }
        self.scan_next();
    }

    fn parse_literal(&mut self) -> bool {
        let v = match self.sc.token {
            Tok::Numeric => {
                let text = String::from_utf16_lossy(&self.sc.value);
                let n = match text.parse::<f64>() {
                    Ok(n) => n,
                    Err(_) => {
                        self.handle_error(ParseErrorCode::InvalidNumberFormat, &[], &[]);
                        0.0
                    }
                };
                JsValue::Number(n)
            }
            Tok::Null => JsValue::Null,
            Tok::True => JsValue::Bool(true),
            Tok::False => JsValue::Bool(false),
            _ => return false,
        };
        let (o, l) = self.off();
        self.v.literal(v, o, l);
        self.scan_next();
        true
    }

    fn parse_property(&mut self) -> Result<bool, NestingTooDeep> {
        const RECOVER: &[Tok] = &[Tok::CloseBrace, Tok::Comma];
        if self.sc.token != Tok::String {
            self.handle_error(ParseErrorCode::PropertyNameExpected, &[], RECOVER);
            return Ok(false);
        }
        self.parse_string(false);
        if self.sc.token == Tok::Colon {
            let (o, l) = self.off();
            self.v.separator(58, o, l);
            self.scan_next();
            if !self.parse_value()? {
                self.handle_error(ParseErrorCode::ValueExpected, &[], RECOVER);
            }
        } else {
            self.handle_error(ParseErrorCode::ColonExpected, &[], RECOVER);
        }
        Ok(true)
    }

    fn parse_object(&mut self) -> Result<bool, NestingTooDeep> {
        self.deeper()?;
        let (o, l) = self.off();
        self.v.object_begin(o, l);
        self.scan_next();
        let mut needs_comma = false;
        while self.sc.token != Tok::CloseBrace && self.sc.token != Tok::Eof {
            if self.sc.token == Tok::Comma {
                if !needs_comma {
                    self.handle_error(ParseErrorCode::ValueExpected, &[], &[]);
                }
                let (o, l) = self.off();
                self.v.separator(44, o, l);
                self.scan_next();
                if self.sc.token == Tok::CloseBrace && self.opts.allow_trailing_comma {
                    break;
                }
            } else if needs_comma {
                self.handle_error(ParseErrorCode::CommaExpected, &[], &[]);
            }
            if !self.parse_property()? {
                self.handle_error(
                    ParseErrorCode::ValueExpected,
                    &[],
                    &[Tok::CloseBrace, Tok::Comma],
                );
            }
            needs_comma = true;
        }
        let (o, l) = self.off();
        self.v.object_end(o, l);
        self.depth -= 1;
        if self.sc.token != Tok::CloseBrace {
            self.handle_error(ParseErrorCode::CloseBraceExpected, &[Tok::CloseBrace], &[]);
        } else {
            self.scan_next();
        }
        Ok(true)
    }

    fn parse_array(&mut self) -> Result<bool, NestingTooDeep> {
        self.deeper()?;
        let (o, l) = self.off();
        self.v.array_begin(o, l);
        self.scan_next();
        let mut needs_comma = false;
        while self.sc.token != Tok::CloseBracket && self.sc.token != Tok::Eof {
            if self.sc.token == Tok::Comma {
                if !needs_comma {
                    self.handle_error(ParseErrorCode::ValueExpected, &[], &[]);
                }
                let (o, l) = self.off();
                self.v.separator(44, o, l);
                self.scan_next();
                if self.sc.token == Tok::CloseBracket && self.opts.allow_trailing_comma {
                    break;
                }
            } else if needs_comma {
                self.handle_error(ParseErrorCode::CommaExpected, &[], &[]);
            }
            if !self.parse_value()? {
                self.handle_error(
                    ParseErrorCode::ValueExpected,
                    &[],
                    &[Tok::CloseBracket, Tok::Comma],
                );
            }
            needs_comma = true;
        }
        let (o, l) = self.off();
        self.v.array_end(o, l);
        self.depth -= 1;
        if self.sc.token != Tok::CloseBracket {
            self.handle_error(
                ParseErrorCode::CloseBracketExpected,
                &[Tok::CloseBracket],
                &[],
            );
        } else {
            self.scan_next();
        }
        Ok(true)
    }

    fn parse_value(&mut self) -> Result<bool, NestingTooDeep> {
        match self.sc.token {
            Tok::OpenBracket => self.parse_array(),
            Tok::OpenBrace => self.parse_object(),
            Tok::String => {
                self.parse_string(true);
                Ok(true)
            }
            _ => Ok(self.parse_literal()),
        }
    }

    fn run(&mut self) -> Result<(), NestingTooDeep> {
        self.scan_next();
        if self.sc.token == Tok::Eof {
            if !self.opts.allow_empty_content {
                self.handle_error(ParseErrorCode::ValueExpected, &[], &[]);
            }
            return Ok(());
        }
        if !self.parse_value()? {
            self.handle_error(ParseErrorCode::ValueExpected, &[], &[]);
            return Ok(());
        }
        if self.sc.token != Tok::Eof {
            self.handle_error(ParseErrorCode::EndOfFileExpected, &[], &[]);
        }
        Ok(())
    }
}

pub(crate) fn visit<V: Visitor>(
    text: &[u16],
    v: V,
    opts: ParseOptions,
) -> Result<V, NestingTooDeep> {
    let mut p = Parser {
        sc: Scanner::new(text),
        opts,
        v,
        depth: 0,
    };
    p.run()?;
    Ok(p.v)
}

// ---------------------------------------------------------------------------------------------
// parse()
// ---------------------------------------------------------------------------------------------

enum Attach {
    Push,
    Key(Vec<u16>),
    Drop,
}

struct Frame {
    container: JsValue,
    attach: Attach,
}

struct ValueBuilder {
    errors: Vec<ParseError>,
    current_property: Option<Vec<u16>>,
    stack: Vec<Frame>,
    /// `JSON.parse` semantics (`__proto__` is an own property) instead of `obj[k] = v`.
    define: bool,
}

impl ValueBuilder {
    fn top(&mut self) -> &mut Frame {
        self.stack.last_mut().expect("root frame")
    }
    fn put(o: &mut JsObject, k: Vec<u16>, v: JsValue, define: bool) {
        if define {
            o.define(k, v)
        } else {
            o.set(k, v)
        }
    }
    fn on_value(&mut self, value: JsValue) {
        let prop = self.current_property.clone();
        let define = self.define;
        match &mut self.top().container {
            JsValue::Array(a) => a.push(value),
            JsValue::Object(o) => {
                if let Some(k) = prop {
                    Self::put(o, k, value, define);
                }
            }
            _ => unreachable!("containers only"),
        }
    }
    fn begin(&mut self, container: JsValue) {
        let attach = match (
            &self.stack.last().expect("root frame").container,
            &self.current_property,
        ) {
            (JsValue::Array(_), _) => Attach::Push,
            (_, Some(k)) => Attach::Key(k.clone()),
            (_, None) => Attach::Drop,
        };
        self.stack.push(Frame { container, attach });
        self.current_property = None;
    }
    fn end(&mut self) {
        let define = self.define;
        let frame = self.stack.pop().expect("frame");
        match (&mut self.top().container, frame.attach) {
            (JsValue::Array(a), Attach::Push) => a.push(frame.container),
            (JsValue::Object(o), Attach::Key(k)) => Self::put(o, k, frame.container, define),
            _ => {}
        }
    }
}

impl Visitor for ValueBuilder {
    fn object_begin(&mut self, _: usize, _: usize) {
        self.begin(JsValue::Object(JsObject::default()));
    }
    fn object_property(&mut self, name: Vec<u16>, _: usize, _: usize) {
        self.current_property = Some(name);
    }
    fn object_end(&mut self, _: usize, _: usize) {
        self.end();
    }
    fn array_begin(&mut self, _: usize, _: usize) {
        self.begin(JsValue::Array(Vec::new()));
    }
    fn array_end(&mut self, _: usize, _: usize) {
        self.end();
    }
    fn literal(&mut self, value: JsValue, _: usize, _: usize) {
        self.on_value(value);
    }
    fn separator(&mut self, _: u16, _: usize, _: usize) {}
    fn error(&mut self, error: ParseErrorCode, offset: usize, length: usize) {
        self.errors.push(ParseError {
            error,
            offset,
            length,
        });
    }
}

/// Result of [`parse`]: the value (`undefined` → `None`) and the collected errors.
#[derive(Debug, Clone, PartialEq)]
pub struct Parsed {
    pub value: Option<JsValue>,
    pub errors: Vec<ParseError>,
}

fn parse_with(text: &[u16], opts: ParseOptions, define: bool) -> Result<Parsed, NestingTooDeep> {
    let b = ValueBuilder {
        errors: Vec::new(),
        current_property: None,
        stack: vec![Frame {
            container: JsValue::Array(Vec::new()),
            attach: Attach::Drop,
        }],
        define,
    };
    let mut b = visit(text, b, opts)?;
    let root = b.stack.swap_remove(0).container;
    let value = match root {
        JsValue::Array(mut a) if !a.is_empty() => Some(a.swap_remove(0)),
        _ => None,
    };
    Ok(Parsed {
        value,
        errors: b.errors,
    })
}

/// `parse(text, errors, options)` on UTF-16 code units.
pub fn parse_utf16(text: &[u16], opts: ParseOptions) -> Result<Parsed, NestingTooDeep> {
    parse_with(text, opts, false)
}

/// `parse(text, errors, options)` on a Rust string.
pub fn parse(text: &str, opts: ParseOptions) -> Result<Parsed, NestingTooDeep> {
    let units: Vec<u16> = text.encode_utf16().collect();
    parse_utf16(&units, opts)
}

/// Strict JSON text to a value with `JSON.parse` object semantics (own `__proto__`); `None`
/// when the text is not valid JSON. Used for values handed to `modify`.
pub fn json_parse(text: &str) -> Option<JsValue> {
    json_parse_utf16(&text.encode_utf16().collect::<Vec<_>>())
}

/// [`json_parse`] on UTF-16 code units.
pub fn json_parse_utf16(units: &[u16]) -> Option<JsValue> {
    let opts = ParseOptions {
        disallow_comments: true,
        allow_trailing_comma: false,
        allow_empty_content: false,
    };
    let p = parse_with(units, opts, true).ok()?;
    if p.errors.is_empty() {
        p.value
    } else {
        None
    }
}

/// `JSON.stringify(value)` (compact).
pub fn json_stringify(value: &JsValue) -> String {
    fn go(v: &JsValue, out: &mut String) {
        match v {
            JsValue::Number(n) if !n.is_finite() => out.push_str("null"),
            JsValue::Number(n) => out.push_str(&js_number_to_string(*n)),
            JsValue::Array(a) => {
                out.push('[');
                for (i, x) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    go(x, out);
                }
                out.push(']');
            }
            JsValue::Object(o) => {
                out.push('{');
                for (i, (k, x)) in o.entries().into_iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    js_quote(k, out);
                    out.push(':');
                    go(x, out);
                }
                out.push('}');
            }
            other => other.write_canonical(out),
        }
    }
    let mut out = String::new();
    go(value, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canon(t: &str) -> (Option<String>, Vec<(u8, usize, usize)>) {
        let p = parse(t, ParseOptions::READ_JSONC_FILE).unwrap();
        (
            p.value.map(|v| v.canonical()),
            p.errors
                .iter()
                .map(|e| (e.error.code(), e.offset, e.length))
                .collect(),
        )
    }

    #[test]
    fn basics() {
        assert_eq!(
            canon("{\"a\":1,/*x*/\"b\":[true,null,],}").0.unwrap(),
            "{\"a\":n(1),\"b\":[true,null]}"
        );
        assert_eq!(
            canon("{\"b\":1,\"2\":2,\"10\":3,\"b\":4}").0.unwrap(),
            "{\"2\":n(2),\"10\":n(3),\"b\":n(4)}"
        );
        assert_eq!(canon("{\"__proto__\":{\"x\":1}}").0.unwrap(), "{}");
        assert_eq!(canon("").1, vec![(4, 0, 0)]);
        assert_eq!(canon("/*").1, vec![(11, 0, 3), (4, 2, 1)]);
        assert_eq!(
            canon("[-0, 1e400, 1.]").0.unwrap(),
            "[n(-0),n(Infinity),n(1)]"
        );
        assert_eq!(canon("\"\\ud800\"").0.unwrap(), "\"\\ud800\"");
    }

    #[test]
    fn numbers() {
        for (x, s) in [
            (1e21, "1e+21"),
            (1e-7, "1e-7"),
            (123.456, "123.456"),
            (1e20, "100000000000000000000"),
            (0.000001, "0.000001"),
            (1.5e-10, "1.5e-10"),
        ] {
            assert_eq!(js_number_to_string(x), s);
        }
        assert_eq!(print_parse_error_code(99), "<unknown ParseErrorCode>");
    }
}
