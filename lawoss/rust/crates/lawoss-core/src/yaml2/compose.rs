//! `yaml` 2.8.2 `compose/*` + `parseDocument(source, { keepSourceTokens: true })` with the default
//! options (version 1.2, core schema, strict, uniqueKeys). Error messages are kept, but only codes
//! and positions are part of the parity contract (`prettyErrors` decorates messages in JS).
//!
//! Not ported: the YAML 1.1 schema (a document with an explicit `%YAML 1.1` directive yields
//! [`ParseError::Yaml11`]).

use super::cst::{parse, Item, Token, Ty};

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}
fn lossy(s: &[u16]) -> String {
    String::from_utf16_lossy(s)
}

// ---------------------------------------------------------------------------------------------
// Document model
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq)]
pub enum Val {
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u16>),
    /// Buffer / Date / Symbol — distinct object identity.
    Other(usize, &'static str),
}

impl Val {
    /// `===` on scalar values.
    fn strict_eq(&self, o: &Val) -> bool {
        match (self, o) {
            (Val::Num(a), Val::Num(b)) => a == b,
            (a, b) => a == b,
        }
    }
    /// `SameValueZero` (`Array.prototype.includes`).
    fn same_value_zero(&self, o: &Val) -> bool {
        match (self, o) {
            (Val::Num(a), Val::Num(b)) => a == b || (a.is_nan() && b.is_nan()),
            (a, b) => a == b,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SType {
    Plain,
    QuoteSingle,
    QuoteDouble,
    BlockFolded,
    BlockLiteral,
}

impl SType {
    pub fn name(self) -> &'static str {
        match self {
            SType::Plain => "PLAIN",
            SType::QuoteSingle => "QUOTE_SINGLE",
            SType::QuoteDouble => "QUOTE_DOUBLE",
            SType::BlockFolded => "BLOCK_FOLDED",
            SType::BlockLiteral => "BLOCK_LITERAL",
        }
    }
}

#[derive(Clone, Debug)]
pub enum Elem {
    Node(Node),
    Pair(Pair),
}

#[derive(Clone, Debug)]
pub enum Kind {
    Scalar { value: Val, ty: Option<SType> },
    Map { items: Vec<Pair>, flow: bool },
    Seq { items: Vec<Elem>, flow: bool },
    Alias { source: Vec<u16> },
}

#[derive(Clone, Debug)]
pub struct Node {
    pub kind: Kind,
    pub anchor: Option<Vec<u16>>,
    pub tag: Option<Vec<u16>>,
    pub range: [usize; 3],
    pub comment: Option<Vec<u16>>,
    pub comment_before: Option<Vec<u16>>,
    pub space_before: bool,
    /// `srcToken` (`keepSourceTokens`) — type and indent of the CST token.
    pub src: Option<(Ty, Option<i64>)>,
}

#[derive(Clone, Debug)]
pub struct Pair {
    pub key: Box<Node>,
    pub value: Option<Box<Node>>,
    /// `srcToken` = the CST collection item.
    pub src: Option<Item>,
}

impl Node {
    fn new(kind: Kind) -> Node {
        Node {
            kind,
            anchor: None,
            tag: None,
            range: [0, 0, 0],
            comment: None,
            comment_before: None,
            space_before: false,
            src: None,
        }
    }
    pub fn is_scalar(&self) -> bool {
        matches!(self.kind, Kind::Scalar { .. })
    }
    pub fn is_map(&self) -> bool {
        matches!(self.kind, Kind::Map { .. })
    }
    pub fn is_seq(&self) -> bool {
        matches!(self.kind, Kind::Seq { .. })
    }
    pub fn scalar_value(&self) -> Option<&Val> {
        match &self.kind {
            Kind::Scalar { value, .. } => Some(value),
            _ => None,
        }
    }
    pub fn scalar_type(&self) -> Option<SType> {
        match &self.kind {
            Kind::Scalar { ty, .. } => *ty,
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct YamlError {
    pub pos: [usize; 2],
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Default)]
pub struct Document {
    pub contents: Option<Node>,
    pub errors: Vec<YamlError>,
    pub warnings: Vec<YamlError>,
    pub range: [usize; 3],
    pub doc_start: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ParseError {
    /// A JavaScript exception escaping `parseDocument` (e.g. `String.fromCodePoint` RangeError).
    Thrown(String),
    /// `%YAML 1.1` selects the YAML 1.1 schema, which is not ported.
    Yaml11,
}

type R<T> = Result<T, ParseError>;

// ---------------------------------------------------------------------------------------------
// Error positions
// ---------------------------------------------------------------------------------------------

#[derive(Clone)]
enum ESrc {
    At(usize),
    Range(usize, usize),
    Tok(usize, Option<usize>),
}

fn tok_src(t: &Token) -> ESrc {
    let no_source = matches!(
        t.ty,
        Ty::BlockMap | Ty::BlockSeq | Ty::FlowCollection | Ty::Document
    );
    ESrc::Tok(
        t.offset,
        if no_source {
            None
        } else {
            Some(t.source.len())
        },
    )
}

struct Errs {
    errors: Vec<YamlError>,
    warnings: Vec<YamlError>,
}

impl Errs {
    fn on(&mut self, src: ESrc, code: &'static str, message: String, warning: bool) {
        let pos = match src {
            ESrc::At(n) => [n, n + 1],
            ESrc::Range(a, b) => [a, b],
            ESrc::Tok(o, l) => [o, o + l.unwrap_or(1)],
        };
        let e = YamlError { pos, code, message };
        if warning {
            self.warnings.push(e);
        } else {
            self.errors.push(e);
        }
    }
    fn err(&mut self, src: ESrc, code: &'static str, message: impl Into<String>) {
        self.on(src, code, message.into(), false);
    }
    fn warn(&mut self, src: ESrc, code: &'static str, message: impl Into<String>) {
        self.on(src, code, message.into(), true);
    }
}

// ---------------------------------------------------------------------------------------------
// Directives
// ---------------------------------------------------------------------------------------------

#[derive(Clone)]
struct Directives {
    explicit: bool,
    version: String,
    tags: Vec<(Vec<u16>, Vec<u16>)>,
    at_next_document: bool,
}

impl Directives {
    fn new() -> Directives {
        Directives {
            explicit: false,
            version: "1.2".into(),
            tags: vec![(u("!!"), u("tag:yaml.org,2002:"))],
            at_next_document: false,
        }
    }
    fn tag_prefix(&self, h: &[u16]) -> Option<&Vec<u16>> {
        self.tags.iter().rev().find(|(k, _)| k == h).map(|(_, v)| v)
    }
    fn set_tag(&mut self, h: Vec<u16>, p: Vec<u16>) {
        if let Some(e) = self.tags.iter_mut().find(|(k, _)| *k == h) {
            e.1 = p;
        } else {
            self.tags.push((h, p));
        }
    }
    fn at_document(&mut self) -> Directives {
        let res = Directives {
            explicit: self.explicit,
            version: self.version.clone(),
            tags: self.tags.clone(),
            at_next_document: false,
        };
        match self.version.as_str() {
            "1.1" => self.at_next_document = true,
            "1.2" => {
                self.at_next_document = false;
                self.explicit = false;
                self.version = "1.2".into();
                self.tags = Directives::new().tags;
            }
            _ => {}
        }
        res
    }

    /// `add(line, onError)`; errors are `(offset, message, warning)`.
    fn add(&mut self, line: &[u16], errs: &mut Vec<(usize, String, bool)>) {
        if self.at_next_document {
            self.explicit = false;
            self.version = "1.1".into();
            self.tags = Directives::new().tags;
            self.at_next_document = false;
        }
        let trimmed = js_trim(line);
        let parts: Vec<Vec<u16>> = split_ws(trimmed);
        let name = parts.first().cloned().unwrap_or_default();
        let rest = &parts[1.min(parts.len())..];
        match lossy(&name).as_str() {
            "%TAG" => {
                if rest.len() != 2 {
                    errs.push((
                        0,
                        "%TAG directive should contain exactly two parts".into(),
                        false,
                    ));
                    if rest.len() < 2 {
                        return;
                    }
                }
                self.set_tag(rest[0].clone(), rest[1].clone());
            }
            "%YAML" => {
                self.explicit = true;
                if rest.len() != 1 {
                    errs.push((
                        0,
                        "%YAML directive should contain exactly one part".into(),
                        false,
                    ));
                    return;
                }
                let v = lossy(&rest[0]);
                if v == "1.1" || v == "1.2" {
                    self.version = v;
                } else {
                    let b = v.as_bytes();
                    let valid = {
                        let dot = b.iter().position(|c| *c == b'.');
                        dot.is_some_and(|d| {
                            d > 0
                                && d + 1 < b.len()
                                && b[..d].iter().all(u8::is_ascii_digit)
                                && b[d + 1..].iter().all(u8::is_ascii_digit)
                        })
                    };
                    errs.push((6, format!("Unsupported YAML version {v}"), valid));
                }
            }
            n => errs.push((0, format!("Unknown directive {n}"), true)),
        }
    }

    /// `tagName(source, onError)`.
    fn tag_name(&self, source: &[u16], on_error: &mut dyn FnMut(String)) -> Option<Vec<u16>> {
        if source == [33] {
            return Some(source.to_vec());
        }
        if source.first() != Some(&33) {
            on_error(format!("Not a valid tag: {}", lossy(source)));
            return None;
        }
        if source.get(1) == Some(&60) {
            let end = source.len().saturating_sub(1).max(2);
            let verbatim = source.get(2..end).unwrap_or(&[]).to_vec();
            if verbatim == [33] || verbatim == [33, 33] {
                on_error(format!(
                    "Verbatim tags aren't resolved, so {} is invalid.",
                    lossy(source)
                ));
                return None;
            }
            if source.last() != Some(&62) {
                on_error("Verbatim tags must end with a >".into());
            }
            return Some(verbatim);
        }
        let last_bang = source.iter().rposition(|c| *c == 33).expect("bang");
        let handle = &source[..=last_bang];
        let suffix = &source[last_bang + 1..];
        if suffix.is_empty() {
            on_error(format!("The {} tag has no suffix", lossy(source)));
        }
        if let Some(prefix) = self.tag_prefix(handle).filter(|p| !p.is_empty()) {
            return match decode_uri_component(suffix) {
                Some(d) => {
                    let mut r = prefix.clone();
                    r.extend(d);
                    Some(r)
                }
                None => {
                    on_error("URIError: URI malformed".into());
                    None
                }
            };
        }
        if handle == [33] {
            return Some(source.to_vec());
        }
        on_error(format!("Could not resolve tag: {}", lossy(source)));
        None
    }
}

fn is_js_ws(c: u16) -> bool {
    char::from_u32(u32::from(c)).is_some_and(crate::text_merge::js_whitespace)
}

fn js_trim(s: &[u16]) -> &[u16] {
    let mut a = 0;
    let mut b = s.len();
    while a < b && is_js_ws(s[a]) {
        a += 1;
    }
    while b > a && is_js_ws(s[b - 1]) {
        b -= 1;
    }
    &s[a..b]
}

/// `s.split(/[ \t]+/)`.
fn split_ws(s: &[u16]) -> Vec<Vec<u16>> {
    let mut out = vec![Vec::new()];
    let mut i = 0;
    while i < s.len() {
        if s[i] == 32 || s[i] == 9 {
            while i < s.len() && (s[i] == 32 || s[i] == 9) {
                i += 1;
            }
            out.push(Vec::new());
        } else {
            out.last_mut().expect("part").push(s[i]);
            i += 1;
        }
    }
    out
}

/// `decodeURIComponent` (None = URIError).
fn decode_uri_component(s: &[u16]) -> Option<Vec<u16>> {
    let hex = |c: u16| -> Option<u8> {
        let c = char::from_u32(u32::from(c))?;
        c.to_digit(16).map(|d| d as u8)
    };
    let byte_at = |k: usize| -> Option<u8> {
        if s.get(k) != Some(&37) {
            return None;
        }
        Some(hex(*s.get(k + 1)?)? * 16 + hex(*s.get(k + 2)?)?)
    };
    let mut out = Vec::new();
    let mut k = 0;
    while k < s.len() {
        if s[k] != 37 {
            out.push(s[k]);
            k += 1;
            continue;
        }
        let b = byte_at(k)?;
        k += 3;
        if b < 0x80 {
            out.push(u16::from(b));
            continue;
        }
        let n = if b & 0xE0 == 0xC0 {
            1
        } else if b & 0xF0 == 0xE0 {
            2
        } else if b & 0xF8 == 0xF0 {
            3
        } else {
            return None;
        };
        let mut bytes = vec![b];
        for _ in 0..n {
            let c = byte_at(k)?;
            if c & 0xC0 != 0x80 {
                return None;
            }
            bytes.push(c);
            k += 3;
        }
        let st = std::str::from_utf8(&bytes).ok()?;
        out.extend(st.encode_utf16());
    }
    Some(out)
}

// ---------------------------------------------------------------------------------------------
// Schema (core) + known tags
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum TagId {
    Map,
    Seq,
    Str,
    Null,
    Bool,
    IntOct,
    Int,
    IntHex,
    FloatNaN,
    FloatExp,
    Float,
    Binary,
    Merge,
    Omap,
    Pairs,
    Set,
    Timestamp,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Dflt {
    Yes,
    No,
    Key,
}

#[derive(Clone, Copy, Debug)]
struct TagDef {
    id: TagId,
    default: Dflt,
    has_test: bool,
}

impl TagId {
    fn tag(self) -> &'static str {
        match self {
            TagId::Map => "tag:yaml.org,2002:map",
            TagId::Seq => "tag:yaml.org,2002:seq",
            TagId::Str => "tag:yaml.org,2002:str",
            TagId::Null => "tag:yaml.org,2002:null",
            TagId::Bool => "tag:yaml.org,2002:bool",
            TagId::IntOct | TagId::Int | TagId::IntHex => "tag:yaml.org,2002:int",
            TagId::FloatNaN | TagId::FloatExp | TagId::Float => "tag:yaml.org,2002:float",
            TagId::Binary => "tag:yaml.org,2002:binary",
            TagId::Merge => "tag:yaml.org,2002:merge",
            TagId::Omap => "tag:yaml.org,2002:omap",
            TagId::Pairs => "tag:yaml.org,2002:pairs",
            TagId::Set => "tag:yaml.org,2002:set",
            TagId::Timestamp => "tag:yaml.org,2002:timestamp",
        }
    }
    fn collection(self) -> Option<&'static str> {
        match self {
            TagId::Map | TagId::Set => Some("map"),
            TagId::Seq | TagId::Omap | TagId::Pairs => Some("seq"),
            _ => None,
        }
    }
    fn known(tag: &[u16]) -> Option<TagId> {
        [
            TagId::Binary,
            TagId::Merge,
            TagId::Omap,
            TagId::Pairs,
            TagId::Set,
            TagId::Timestamp,
        ]
        .into_iter()
        .find(|t| u(t.tag()) == tag)
    }
    fn def(self) -> TagDef {
        TagDef {
            id: self,
            default: match self {
                TagId::Binary | TagId::Omap | TagId::Pairs | TagId::Set => Dflt::No,
                TagId::Merge => Dflt::Key,
                _ => Dflt::Yes,
            },
            has_test: !matches!(
                self,
                TagId::Map
                    | TagId::Seq
                    | TagId::Str
                    | TagId::Binary
                    | TagId::Omap
                    | TagId::Pairs
                    | TagId::Set
            ),
        }
    }
}

fn ascii(v: &[u16]) -> Option<String> {
    v.iter()
        .all(|c| *c < 128)
        .then(|| v.iter().map(|c| *c as u8 as char).collect())
}

fn digits(s: &[u8], f: impl Fn(u8) -> bool) -> bool {
    !s.is_empty() && s.iter().all(|c| f(*c))
}

fn sign_len(s: &[u8]) -> usize {
    usize::from(matches!(s.first(), Some(b'+' | b'-')))
}

/// `[0-9]+(?:\.[0-9]*)?` / `\.[0-9]+` / `[0-9]+\.[0-9]*` mantissa forms.
fn mantissa(m: &[u8], need_dot: bool) -> Option<usize> {
    if m.first() == Some(&b'.') {
        let n = m[1..].iter().take_while(|c| c.is_ascii_digit()).count();
        return (n > 0).then_some(1 + n);
    }
    let n = m.iter().take_while(|c| c.is_ascii_digit()).count();
    if n == 0 {
        return None;
    }
    if m.get(n) == Some(&b'.') {
        let f = m[n + 1..].iter().take_while(|c| c.is_ascii_digit()).count();
        return Some(n + 1 + f);
    }
    (!need_dot).then_some(n)
}

fn timestamp_match(v: &[u16]) -> Option<[Option<String>; 9]> {
    let s = ascii(v)?;
    let b = s.as_bytes();
    let mut i = 0;
    let take_digits = |i: &mut usize, min: usize, max: usize| -> Option<String> {
        let st = *i;
        while *i < b.len() && *i - st < max && b[*i].is_ascii_digit() {
            *i += 1;
        }
        (*i - st >= min).then(|| s[st..*i].to_string())
    };
    let mut m: [Option<String>; 9] = Default::default();
    m[1] = Some(take_digits(&mut i, 4, 4)?);
    if b.get(i) != Some(&b'-') {
        return None;
    }
    i += 1;
    m[2] = Some(take_digits(&mut i, 1, 2)?);
    if b.get(i) != Some(&b'-') {
        return None;
    }
    i += 1;
    m[3] = Some(take_digits(&mut i, 1, 2)?);
    if i == b.len() {
        m[0] = Some(s.clone());
        return Some(m);
    }
    // time part (backtracking-free: each component is bounded and anchored by ':')
    let try_time = |mut i: usize| -> Option<[Option<String>; 9]> {
        let mut m2 = m.clone();
        if matches!(b.get(i), Some(b't' | b'T')) {
            i += 1;
        } else {
            let st = i;
            while matches!(b.get(i), Some(b' ' | b'\t')) {
                i += 1;
            }
            if i == st {
                return None;
            }
        }
        m2[4] = Some(take_digits(&mut i, 1, 2)?);
        if b.get(i) != Some(&b':') {
            return None;
        }
        i += 1;
        m2[5] = Some(take_digits(&mut i, 1, 2)?);
        if b.get(i) != Some(&b':') {
            return None;
        }
        i += 1;
        let ss = i;
        take_digits(&mut i, 1, 2)?;
        if b.get(i) == Some(&b'.') && b.get(i + 1).is_some_and(u8::is_ascii_digit) {
            let fs = i;
            i += 1;
            while b.get(i).is_some_and(u8::is_ascii_digit) {
                i += 1;
            }
            m2[7] = Some(s[fs..i].to_string());
        }
        m2[6] = Some(s[ss..i].to_string());
        if i == b.len() {
            m2[0] = Some(s.clone());
            return Some(m2);
        }
        // (?:[ \t]*(Z|[-+][012]?[0-9](?::[0-9]{2})?))?$
        while matches!(b.get(i), Some(b' ' | b'\t')) {
            i += 1;
        }
        let zs = i;
        if b.get(i) == Some(&b'Z') {
            i += 1;
        } else if matches!(b.get(i), Some(b'-' | b'+')) {
            i += 1;
            // [012]?[0-9] — with backtracking on the optional digit
            let rest = &b[i..];
            let ok = |k: usize| -> Option<usize> {
                let mut j = k;
                if !rest.get(j).is_some_and(u8::is_ascii_digit) {
                    return None;
                }
                j += 1;
                if rest.get(j) == Some(&b':') {
                    if rest.get(j + 1).is_some_and(u8::is_ascii_digit)
                        && rest.get(j + 2).is_some_and(u8::is_ascii_digit)
                        && j + 3 == rest.len()
                    {
                        return Some(j + 3);
                    }
                    return None;
                }
                (j == rest.len()).then_some(j)
            };
            let used = if matches!(rest.first(), Some(b'0'..=b'2')) {
                ok(1).or_else(|| ok(0))
            } else {
                ok(0)
            }?;
            i += used;
        } else {
            return None;
        }
        if i != b.len() {
            return None;
        }
        m2[8] = Some(s[zs..i].to_string());
        m2[0] = Some(s.clone());
        Some(m2)
    };
    try_time(i)
}

fn test(id: TagId, v: &[u16]) -> bool {
    match id {
        TagId::Null => {
            v.is_empty()
                || [u("~"), u("null"), u("Null"), u("NULL")]
                    .iter()
                    .any(|x| x == v)
        }
        TagId::Bool => ["true", "True", "TRUE", "false", "False", "FALSE"]
            .iter()
            .any(|x| u(x) == v),
        TagId::IntOct => ascii(v).is_some_and(|s| {
            s.strip_prefix("0o")
                .is_some_and(|r| digits(r.as_bytes(), |c| (b'0'..=b'7').contains(&c)))
        }),
        TagId::Int => ascii(v).is_some_and(|s| {
            let b = s.as_bytes();
            digits(&b[sign_len(b)..], |c| c.is_ascii_digit())
        }),
        TagId::IntHex => ascii(v).is_some_and(|s| {
            s.strip_prefix("0x")
                .is_some_and(|r| digits(r.as_bytes(), |c| c.is_ascii_hexdigit()))
        }),
        TagId::FloatNaN => ascii(v).is_some_and(|s| {
            let r = &s[sign_len(s.as_bytes())..];
            matches!(r, ".inf" | ".Inf" | ".INF") || matches!(s.as_str(), ".nan" | ".NaN" | ".NAN")
        }),
        TagId::FloatExp => ascii(v).is_some_and(|s| {
            let b = s.as_bytes();
            let m = &b[sign_len(b)..];
            mantissa(m, false).is_some_and(|e| {
                let rest = &m[e..];
                matches!(rest.first(), Some(b'e' | b'E'))
                    && digits(&rest[1 + sign_len(&rest[1..])..], |c| c.is_ascii_digit())
            })
        }),
        TagId::Float => ascii(v).is_some_and(|s| {
            let b = s.as_bytes();
            let m = &b[sign_len(b)..];
            mantissa(m, true) == Some(m.len())
        }),
        TagId::Merge => v == [60, 60],
        TagId::Timestamp => timestamp_match(v).is_some(),
        _ => false,
    }
}

fn parse_int(s: &str, radix: u32) -> f64 {
    let (neg, d) = match s.as_bytes().first() {
        Some(b'-') => (true, &s[1..]),
        Some(b'+') => (false, &s[1..]),
        _ => (false, s),
    };
    let v = if radix == 10 {
        d.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        match u128::from_str_radix(d, radix) {
            Ok(n) => n as f64,
            Err(_) => d.chars().fold(0f64, |a, c| {
                a * f64::from(radix) + f64::from(c.to_digit(radix).unwrap_or(0))
            }),
        }
    };
    if neg {
        -v
    } else {
        v
    }
}

fn parse_float(s: &str) -> f64 {
    s.parse::<f64>().unwrap_or(f64::NAN)
}

struct Ctx {
    at_key: bool,
    at_root: bool,
    directives: Directives,
    tags: Vec<TagDef>,
    next_obj: usize,
}

impl Ctx {
    fn other(&mut self, kind: &'static str) -> Val {
        self.next_obj += 1;
        Val::Other(self.next_obj, kind)
    }
}

/// Scalar resolve; `Err(message)` = thrown inside `tag.resolve` (caught by composeScalar).
fn resolve_scalar(ctx: &mut Ctx, id: TagId, v: &[u16]) -> Result<Val, String> {
    let s = || ascii(v).unwrap_or_default();
    Ok(match id {
        TagId::Str => Val::Str(v.to_vec()),
        TagId::Null => Val::Null,
        TagId::Bool => Val::Bool(matches!(v.first(), Some(116 | 84))),
        TagId::IntOct => Val::Num(parse_int(&s()[2..], 8)),
        TagId::Int => Val::Num(parse_int(&s(), 10)),
        TagId::IntHex => Val::Num(parse_int(&s()[2..], 16)),
        TagId::FloatNaN => {
            let s = s();
            let low = s[s.len().saturating_sub(3)..].to_ascii_lowercase();
            Val::Num(if low == "nan" {
                f64::NAN
            } else if s.starts_with('-') {
                f64::NEG_INFINITY
            } else {
                f64::INFINITY
            })
        }
        TagId::FloatExp | TagId::Float => Val::Num(parse_float(&s())),
        TagId::Binary => ctx.other("Buffer"),
        TagId::Merge => ctx.other("Symbol"),
        TagId::Timestamp => {
            if timestamp_match(v).is_none() {
                return Err("!!timestamp expects a date, starting with yyyy-mm-dd".into());
            }
            ctx.other("Date")
        }
        TagId::Map | TagId::Seq | TagId::Omap | TagId::Pairs | TagId::Set => Val::Str(v.to_vec()),
    })
}

// ---------------------------------------------------------------------------------------------
// resolve-props / resolve-end
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Default)]
struct Props {
    comma: Option<Token>,
    found: Option<Token>,
    space_before: bool,
    comment: Vec<u16>,
    has_newline: bool,
    anchor: Option<Token>,
    tag: Option<Token>,
    newline_after_prop: Option<Token>,
    end: usize,
    start: usize,
}

struct PropsOpts<'a> {
    flow: Option<&'static str>,
    indicator: Ty,
    next: Option<&'a Token>,
    offset: usize,
    parent_indent: i64,
    start_on_newline: bool,
}

fn resolve_props(tokens: &[Token], o: PropsOpts, e: &mut Errs) -> Props {
    let mut p = Props::default();
    let mut at_newline = o.start_on_newline;
    let mut has_space = o.start_on_newline;
    let mut comment_sep: Vec<u16> = Vec::new();
    let mut req_space = false;
    let mut tab: Option<Token> = None;
    let mut start: Option<usize> = None;
    for token in tokens {
        if req_space {
            if !matches!(token.ty, Ty::Space | Ty::Newline | Ty::Comma) {
                e.err(
                    ESrc::At(token.offset),
                    "MISSING_CHAR",
                    "Tags and anchors must be separated from the next token by white space",
                );
            }
            req_space = false;
        }
        if let Some(t) = tab.take() {
            if at_newline && token.ty != Ty::Comment && token.ty != Ty::Newline {
                e.err(
                    tok_src(&t),
                    "TAB_AS_INDENT",
                    "Tabs are not allowed as indentation",
                );
            }
        }
        match token.ty {
            Ty::Space => {
                if o.flow.is_none()
                    && (o.indicator != Ty::DocStart
                        || o.next.map(|n| n.ty) != Some(Ty::FlowCollection))
                    && token.source.contains(&9)
                {
                    tab = Some(token.clone());
                }
                has_space = true;
            }
            Ty::Comment => {
                if !has_space {
                    e.err(
                        tok_src(token),
                        "MISSING_CHAR",
                        "Comments must be separated from other tokens by white space characters",
                    );
                }
                let cb = if token.source.len() > 1 {
                    token.source[1..].to_vec()
                } else {
                    vec![32]
                };
                if p.comment.is_empty() {
                    p.comment = cb;
                } else {
                    p.comment.extend(&comment_sep);
                    p.comment.extend(cb);
                }
                comment_sep.clear();
                at_newline = false;
            }
            Ty::Newline => {
                if at_newline {
                    if !p.comment.is_empty() {
                        p.comment.extend(&token.source);
                    } else if p.found.is_none() || o.indicator != Ty::SeqItemInd {
                        p.space_before = true;
                    }
                } else {
                    comment_sep.extend(&token.source);
                }
                at_newline = true;
                p.has_newline = true;
                if p.anchor.is_some() || p.tag.is_some() {
                    p.newline_after_prop = Some(token.clone());
                }
                has_space = true;
            }
            Ty::Anchor => {
                if p.anchor.is_some() {
                    e.err(
                        tok_src(token),
                        "MULTIPLE_ANCHORS",
                        "A node can have at most one anchor",
                    );
                }
                if token.source.last() == Some(&58) {
                    e.warn(
                        ESrc::At(token.offset + token.source.len() - 1),
                        "BAD_ALIAS",
                        "Anchor ending in : is ambiguous",
                    );
                }
                p.anchor = Some(token.clone());
                start.get_or_insert(token.offset);
                at_newline = false;
                has_space = false;
                req_space = true;
            }
            Ty::Tag => {
                if p.tag.is_some() {
                    e.err(
                        tok_src(token),
                        "MULTIPLE_TAGS",
                        "A node can have at most one tag",
                    );
                }
                p.tag = Some(token.clone());
                start.get_or_insert(token.offset);
                at_newline = false;
                has_space = false;
                req_space = true;
            }
            t if t == o.indicator => {
                if p.anchor.is_some() || p.tag.is_some() {
                    e.err(
                        tok_src(token),
                        "BAD_PROP_ORDER",
                        format!(
                            "Anchors and tags must be after the {} indicator",
                            lossy(&token.source)
                        ),
                    );
                }
                if p.found.is_some() {
                    e.err(
                        tok_src(token),
                        "UNEXPECTED_TOKEN",
                        format!(
                            "Unexpected {} in {}",
                            lossy(&token.source),
                            o.flow.unwrap_or("collection")
                        ),
                    );
                }
                p.found = Some(token.clone());
                at_newline = matches!(o.indicator, Ty::SeqItemInd | Ty::ExplicitKeyInd);
                has_space = false;
            }
            Ty::Comma if o.flow.is_some() => {
                if p.comma.is_some() {
                    e.err(
                        tok_src(token),
                        "UNEXPECTED_TOKEN",
                        format!("Unexpected , in {}", o.flow.unwrap_or("")),
                    );
                }
                p.comma = Some(token.clone());
                at_newline = false;
                has_space = false;
            }
            _ => {
                e.err(
                    tok_src(token),
                    "UNEXPECTED_TOKEN",
                    format!("Unexpected {} token", token.ty.name()),
                );
                at_newline = false;
                has_space = false;
            }
        }
    }
    let end = tokens.last().map_or(o.offset, |l| {
        l.offset
            + if l.is_collection() || l.ty == Ty::Document {
                0
            } else {
                l.source.len()
            }
    });
    if req_space {
        if let Some(n) = o.next {
            if !matches!(n.ty, Ty::Space | Ty::Newline | Ty::Comma)
                && (n.ty != Ty::Scalar || !n.source.is_empty())
            {
                e.err(
                    ESrc::At(n.offset),
                    "MISSING_CHAR",
                    "Tags and anchors must be separated from the next token by white space",
                );
            }
        }
    }
    if let Some(t) = &tab {
        if (at_newline && t.indent.unwrap_or(0) <= o.parent_indent)
            || matches!(o.next.map(|n| n.ty), Some(Ty::BlockMap | Ty::BlockSeq))
        {
            e.err(
                tok_src(t),
                "TAB_AS_INDENT",
                "Tabs are not allowed as indentation",
            );
        }
    }
    p.end = end;
    p.start = start.unwrap_or(end);
    p
}

fn resolve_end(
    end: Option<&[Token]>,
    mut offset: usize,
    req_space: bool,
    e: &mut Errs,
) -> (Vec<u16>, usize) {
    let mut comment: Vec<u16> = Vec::new();
    if let Some(end) = end {
        let mut has_space = false;
        let mut sep: Vec<u16> = Vec::new();
        for token in end {
            match token.ty {
                Ty::Space => has_space = true,
                Ty::Comment => {
                    if req_space && !has_space {
                        e.err(
                            tok_src(token),
                            "MISSING_CHAR",
                            "Comments must be separated from other tokens by white space characters",
                        );
                    }
                    let cb = if token.source.len() > 1 {
                        token.source[1..].to_vec()
                    } else {
                        vec![32]
                    };
                    if comment.is_empty() {
                        comment = cb;
                    } else {
                        comment.extend(&sep);
                        comment.extend(cb);
                    }
                    sep.clear();
                }
                Ty::Newline => {
                    if !comment.is_empty() {
                        sep.extend(&token.source);
                    }
                    has_space = true;
                }
                t => e.err(
                    tok_src(token),
                    "UNEXPECTED_TOKEN",
                    format!("Unexpected {} at node end", t.name()),
                ),
            }
            offset += token.source.len();
        }
    }
    (comment, offset)
}

fn opt_comment(c: Vec<u16>) -> Option<Vec<u16>> {
    (!c.is_empty()).then_some(c)
}

fn append_comment(target: &mut Option<Vec<u16>>, c: &[u16]) {
    match target {
        Some(t) if !t.is_empty() => {
            t.push(10);
            t.extend(c);
        }
        _ => *target = Some(c.to_vec()),
    }
}

// ---------------------------------------------------------------------------------------------
// Flow / block scalars
// ---------------------------------------------------------------------------------------------

fn fold_lines(source: &[u16]) -> Vec<u16> {
    let ws = |c: u16| c == 32 || c == 9;
    let Some(first_nl) = source.iter().position(|c| *c == 10) else {
        return source.to_vec();
    };
    let trim_end = |seg: &[u16]| -> Vec<u16> {
        let mut seg = seg;
        if seg.last() == Some(&13) {
            seg = &seg[..seg.len() - 1];
        }
        let mut e = seg.len();
        while e > 0 && ws(seg[e - 1]) {
            e -= 1;
        }
        seg[..e].to_vec()
    };
    let mut res = trim_end(&source[..first_nl]);
    let mut sep: Vec<u16> = vec![32];
    let mut pos = first_nl + 1;
    while let Some(rel) = source[pos..].iter().position(|c| *c == 10) {
        let mut seg = &source[pos..pos + rel];
        let mut a = 0;
        while a < seg.len() && ws(seg[a]) {
            a += 1;
        }
        seg = &seg[a..];
        let line = trim_end(seg);
        if line.is_empty() {
            if sep == [10] {
                res.extend(&sep);
            } else {
                sep = vec![10];
            }
        } else {
            res.extend(&sep);
            res.extend(line);
            sep = vec![32];
        }
        pos += rel + 1;
    }
    let mut a = pos;
    while a < source.len() && ws(source[a]) {
        a += 1;
    }
    res.extend(&sep);
    res.extend(&source[a..]);
    res
}

struct Flow {
    value: Vec<u16>,
    ty: Option<SType>,
    comment: Vec<u16>,
    range: [usize; 3],
}

fn resolve_flow_scalar(scalar: &Token, strict: bool, e: &mut Errs) -> R<Flow> {
    let offset = scalar.offset;
    let source = &scalar.source;
    let (ty, value) = match scalar.ty {
        Ty::Scalar => {
            let bad = match source.first() {
                Some(9) => Some("a tab character".to_string()),
                Some(44) => Some("flow indicator character ,".into()),
                Some(37) => Some("directive indicator character %".into()),
                Some(c @ (124 | 62)) => {
                    Some(format!("block scalar indicator {}", *c as u8 as char))
                }
                Some(c @ (64 | 96)) => Some(format!("reserved character {}", *c as u8 as char)),
                _ => None,
            };
            if let Some(b) = bad {
                e.err(
                    ESrc::At(offset),
                    "BAD_SCALAR_START",
                    format!("Plain value cannot start with {b}"),
                );
            }
            (SType::Plain, fold_lines(source))
        }
        Ty::SingleQuotedScalar => {
            if source.last() != Some(&39) || source.len() == 1 {
                e.err(
                    ESrc::At(offset + source.len()),
                    "MISSING_CHAR",
                    "Missing closing 'quote",
                );
            }
            let inner = if source.len() >= 2 {
                &source[1..source.len() - 1]
            } else {
                &[][..]
            };
            let f = fold_lines(inner);
            let mut out = Vec::with_capacity(f.len());
            let mut i = 0;
            while i < f.len() {
                if f[i] == 39 && f.get(i + 1) == Some(&39) {
                    out.push(39);
                    i += 2;
                } else {
                    out.push(f[i]);
                    i += 1;
                }
            }
            (SType::QuoteSingle, out)
        }
        Ty::DoubleQuotedScalar => (SType::QuoteDouble, double_quoted_value(source, offset, e)?),
        _ => {
            e.err(
                tok_src(scalar),
                "UNEXPECTED_TOKEN",
                format!(
                    "Expected a flow scalar value, but found: {}",
                    scalar.ty.name()
                ),
            );
            let end = offset + source.len();
            return Ok(Flow {
                value: Vec::new(),
                ty: None,
                comment: Vec::new(),
                range: [offset, end, end],
            });
        }
    };
    let value_end = offset + source.len();
    let (comment, re) = resolve_end(scalar.end.as_deref(), value_end, strict, e);
    Ok(Flow {
        value,
        ty: Some(ty),
        comment,
        range: [offset, value_end, re],
    })
}

fn double_quoted_value(source: &[u16], offset: usize, e: &mut Errs) -> R<Vec<u16>> {
    let g = |i: usize| source.get(i).copied();
    let mut res: Vec<u16> = Vec::new();
    let mut i = 1usize;
    while i + 1 < source.len() {
        let ch = source[i];
        if ch == 13 && g(i + 1) == Some(10) {
            i += 1;
            continue;
        }
        if ch == 10 {
            // foldNewline
            let mut fold: Vec<u16> = Vec::new();
            let mut off = i;
            let mut c = g(off + 1);
            while matches!(c, Some(32 | 9 | 10 | 13)) {
                if c == Some(13) && g(off + 2) != Some(10) {
                    break;
                }
                if c == Some(10) {
                    fold.push(10);
                }
                off += 1;
                c = g(off + 1);
            }
            if fold.is_empty() {
                fold.push(32);
            }
            res.extend(fold);
            i = off;
        } else if ch == 92 {
            i += 1;
            let next = g(i);
            let cc: Option<&[u16]> = match next {
                Some(48) => Some(&[0]),
                Some(97) => Some(&[7]),
                Some(98) => Some(&[8]),
                Some(101) => Some(&[0x1b]),
                Some(102) => Some(&[12]),
                Some(110) => Some(&[10]),
                Some(114) => Some(&[13]),
                Some(116) => Some(&[9]),
                Some(118) => Some(&[11]),
                Some(78) => Some(&[0x85]),
                Some(95) => Some(&[0xa0]),
                Some(76) => Some(&[0x2028]),
                Some(80) => Some(&[0x2029]),
                Some(32) => Some(&[32]),
                Some(34) => Some(&[34]),
                Some(47) => Some(&[47]),
                Some(92) => Some(&[92]),
                Some(9) => Some(&[9]),
                _ => None,
            };
            if let Some(cc) = cc {
                res.extend(cc);
            } else if next == Some(10) {
                let mut n = g(i + 1);
                while n == Some(32) || n == Some(9) {
                    i += 1;
                    n = g(i + 1);
                }
            } else if next == Some(13) && g(i + 1) == Some(10) {
                i += 1;
                let mut n = g(i + 1);
                while n == Some(32) || n == Some(9) {
                    i += 1;
                    n = g(i + 1);
                }
            } else if matches!(next, Some(120 | 117 | 85)) {
                let length = match next {
                    Some(120) => 2,
                    Some(117) => 4,
                    _ => 8,
                };
                let o = i + 1;
                let cc: Vec<u16> =
                    source[o.min(source.len())..(o + length).min(source.len())].to_vec();
                let ok = cc.len() == length
                    && cc
                        .iter()
                        .all(|c| *c < 128 && (*c as u8).is_ascii_hexdigit());
                if ok {
                    let code = u32::from_str_radix(&lossy(&cc), 16).unwrap_or(u32::MAX);
                    if code > 0x10FFFF {
                        return Err(ParseError::Thrown(format!(
                            "RangeError: Invalid code point {code}"
                        )));
                    }
                    if let Some(c) = char::from_u32(code) {
                        let mut b = [0u16; 2];
                        res.extend_from_slice(c.encode_utf16(&mut b));
                    } else {
                        res.push(code as u16); // lone surrogate
                    }
                } else {
                    let raw: Vec<u16> = source[(o - 2)..(o + length).min(source.len())].to_vec();
                    e.err(
                        ESrc::At(offset + o - 2),
                        "BAD_DQ_ESCAPE",
                        format!("Invalid escape sequence {}", lossy(&raw)),
                    );
                    res.extend(raw);
                }
                i += length;
            } else {
                let raw: Vec<u16> = source[i - 1..(i + 1).min(source.len())].to_vec();
                e.err(
                    ESrc::At(offset + i - 1),
                    "BAD_DQ_ESCAPE",
                    format!("Invalid escape sequence {}", lossy(&raw)),
                );
                res.extend(raw);
            }
        } else if ch == 32 || ch == 9 {
            let ws_start = i;
            let mut next = g(i + 1);
            while next == Some(32) || next == Some(9) {
                i += 1;
                next = g(i + 1);
            }
            if next != Some(10) && !(next == Some(13) && g(i + 2) == Some(10)) {
                if i > ws_start {
                    res.extend(&source[ws_start..=i]);
                } else {
                    res.push(ch);
                }
            }
        } else {
            res.push(ch);
        }
        i += 1;
    }
    if source.last() != Some(&34) || source.len() == 1 {
        e.err(
            ESrc::At(offset + source.len()),
            "MISSING_CHAR",
            "Missing closing \"quote",
        );
    }
    Ok(res)
}

struct Header {
    mode: u16,
    indent: i64,
    chomp: u16,
    comment: Vec<u16>,
    length: usize,
}

fn block_scalar_header(t: &Token, strict: bool, e: &mut Errs) -> Option<Header> {
    let first = t.props.first()?;
    if first.ty != Ty::BlockScalarHeader {
        e.err(
            tok_src(first),
            "IMPOSSIBLE",
            "Block scalar header not found",
        );
        return None;
    }
    let source = &first.source;
    let mode = source[0];
    let mut indent = 0i64;
    let mut chomp = 0u16;
    let mut error: i64 = -1;
    for (i, &ch) in source.iter().enumerate().skip(1) {
        if chomp == 0 && (ch == 45 || ch == 43) {
            chomp = ch;
        } else {
            // Number(ch): digits → value, whitespace → 0, otherwise NaN
            let n: Option<i64> = if (48..=57).contains(&ch) {
                Some(i64::from(ch - 48))
            } else if is_js_ws(ch) {
                Some(0)
            } else {
                None
            };
            if indent == 0 && n.is_some_and(|n| n != 0) {
                indent = n.unwrap_or(0);
            } else if error == -1 {
                error = (t.offset + i) as i64;
            }
        }
    }
    if error != -1 {
        e.err(
            ESrc::At(error as usize),
            "UNEXPECTED_TOKEN",
            format!(
                "Block scalar header includes extra characters: {}",
                lossy(source)
            ),
        );
    }
    let mut has_space = false;
    let mut comment = Vec::new();
    let mut length = source.len();
    for token in &t.props[1..] {
        match token.ty {
            Ty::Space => {
                has_space = true;
                length += token.source.len();
            }
            Ty::Newline => length += token.source.len(),
            Ty::Comment => {
                if strict && !has_space {
                    e.err(
                        tok_src(token),
                        "MISSING_CHAR",
                        "Comments must be separated from other tokens by white space characters",
                    );
                }
                length += token.source.len();
                comment = token.source[1..].to_vec();
            }
            Ty::Error => {
                e.err(tok_src(token), "UNEXPECTED_TOKEN", token.message.clone());
                length += token.source.len();
            }
            ty => {
                e.err(
                    tok_src(token),
                    "UNEXPECTED_TOKEN",
                    format!("Unexpected token in block scalar header: {}", ty.name()),
                );
                if !token.is_collection() && ty != Ty::Document {
                    length += token.source.len();
                }
            }
        }
    }
    Some(Header {
        mode,
        indent,
        chomp,
        comment,
        length,
    })
}

fn split_lines(source: &[u16]) -> Vec<(Vec<u16>, Vec<u16>)> {
    let mut parts: Vec<Vec<u16>> = Vec::new();
    let mut cur = Vec::new();
    let mut i = 0;
    while i < source.len() {
        if source[i] == 10 {
            parts.push(std::mem::take(&mut cur));
            let st = i + 1;
            let mut j = st;
            while j < source.len() && source[j] == 32 {
                j += 1;
            }
            parts.push(source[st..j].to_vec());
            i = j;
        } else {
            cur.push(source[i]);
            i += 1;
        }
    }
    parts.push(cur);
    let first = &parts[0];
    let lead = first.iter().take_while(|c| **c == 32).count();
    let mut lines = vec![(first[..lead].to_vec(), first[lead..].to_vec())];
    let mut k = 1;
    while k + 1 < parts.len() {
        lines.push((parts[k].clone(), parts[k + 1].clone()));
        k += 2;
    }
    lines
}

fn resolve_block_scalar(ctx: &Ctx, scalar: &Token, e: &mut Errs) -> Flow {
    let start = scalar.offset;
    let Some(header) = block_scalar_header(scalar, true, e) else {
        return Flow {
            value: Vec::new(),
            ty: None,
            comment: Vec::new(),
            range: [start, start, start],
        };
    };
    let ty = if header.mode == 62 {
        SType::BlockFolded
    } else {
        SType::BlockLiteral
    };
    let lines = if scalar.source.is_empty() {
        Vec::new()
    } else {
        split_lines(&scalar.source)
    };
    let mut chomp_start = lines.len();
    for i in (0..lines.len()).rev() {
        let c = &lines[i].1;
        if c.is_empty() || *c == [13] {
            chomp_start = i;
        } else {
            break;
        }
    }
    if chomp_start == 0 {
        let value = if header.chomp == 43 && !lines.is_empty() {
            vec![10; (lines.len().max(2) - 1).max(1)]
        } else {
            Vec::new()
        };
        let mut end = start + header.length;
        end += scalar.source.len();
        return Flow {
            value,
            ty: Some(ty),
            comment: header.comment,
            range: [start, end, end],
        };
    }
    let mut trim_indent = scalar.indent.unwrap_or(0) + header.indent;
    let mut offset = scalar.offset + header.length;
    let mut content_start = 0;
    for (i, (indent, content)) in lines.iter().enumerate().take(chomp_start) {
        if content.is_empty() || *content == [13] {
            if header.indent == 0 && indent.len() as i64 > trim_indent {
                trim_indent = indent.len() as i64;
            }
        } else {
            if (indent.len() as i64) < trim_indent {
                e.err(
                    ESrc::At(offset + indent.len()),
                    "MISSING_CHAR",
                    "Block scalars with more-indented leading empty lines must use an explicit indentation indicator",
                );
            }
            if header.indent == 0 {
                trim_indent = indent.len() as i64;
            }
            content_start = i;
            if trim_indent == 0 && !ctx.at_root {
                e.err(
                    ESrc::At(offset),
                    "BAD_INDENT",
                    "Block scalar values in collections must be indented",
                );
            }
            break;
        }
        offset += indent.len() + content.len() + 1;
    }
    for i in (chomp_start..lines.len()).rev() {
        if lines[i].0.len() as i64 > trim_indent {
            chomp_start = i + 1;
        }
    }
    let slice_from = |s: &[u16], n: i64| -> Vec<u16> {
        if n < 0 {
            let k = (s.len() as i64 + n).max(0) as usize;
            s[k..].to_vec()
        } else {
            s[(n as usize).min(s.len())..].to_vec()
        }
    };
    let mut value: Vec<u16> = Vec::new();
    let mut sep: Vec<u16> = Vec::new();
    let mut prev_more_indented = false;
    for line in lines.iter().take(content_start) {
        value.extend(slice_from(&line.0, trim_indent));
        value.push(10);
    }
    for (indent, content) in lines.iter().take(chomp_start).skip(content_start) {
        let mut indent = indent.clone();
        let mut content = content.clone();
        offset += indent.len() + content.len() + 1;
        let crlf = content.last() == Some(&13);
        if crlf {
            content.pop();
        }
        if !content.is_empty() && (indent.len() as i64) < trim_indent {
            let src = if header.indent != 0 {
                "explicit indentation indicator"
            } else {
                "first line"
            };
            e.err(
                ESrc::At(offset - content.len() - if crlf { 2 } else { 1 }),
                "BAD_INDENT",
                format!("Block scalar lines must not be less indented than their {src}"),
            );
            indent = Vec::new();
        }
        if ty == SType::BlockLiteral {
            value.extend(&sep);
            value.extend(slice_from(&indent, trim_indent));
            value.extend(&content);
            sep = vec![10];
        } else if indent.len() as i64 > trim_indent || content.first() == Some(&9) {
            if sep == [32] {
                sep = vec![10];
            } else if !prev_more_indented && sep == [10] {
                sep = vec![10, 10];
            }
            value.extend(&sep);
            value.extend(slice_from(&indent, trim_indent));
            value.extend(&content);
            sep = vec![10];
            prev_more_indented = true;
        } else if content.is_empty() {
            if sep == [10] {
                value.push(10);
            } else {
                sep = vec![10];
            }
        } else {
            value.extend(&sep);
            value.extend(&content);
            sep = vec![32];
            prev_more_indented = false;
        }
    }
    match header.chomp {
        45 => {}
        43 => {
            for line in lines.iter().skip(chomp_start) {
                value.push(10);
                value.extend(slice_from(&line.0, trim_indent));
            }
            if value.last() != Some(&10) {
                value.push(10);
            }
        }
        _ => value.push(10),
    }
    let end = start + header.length + scalar.source.len();
    Flow {
        value,
        ty: Some(ty),
        comment: header.comment,
        range: [start, end, end],
    }
}

// ---------------------------------------------------------------------------------------------
// compose-scalar / compose-node
// ---------------------------------------------------------------------------------------------

fn tag_name_of(ctx: &Ctx, tag: &Token, e: &mut Errs) -> Option<Vec<u16>> {
    let mut msgs = Vec::new();
    let r = ctx.directives.tag_name(&tag.source, &mut |m| msgs.push(m));
    for m in msgs {
        e.err(tok_src(tag), "TAG_RESOLVE_FAILED", m);
    }
    // An empty tag name (`!<>`-like verbatim tags) is falsy in JS and acts as "no tag".
    r.filter(|t| !t.is_empty())
}

fn compose_scalar(
    ctx: &mut Ctx,
    token: &Token,
    tag_token: Option<&Token>,
    e: &mut Errs,
) -> R<Node> {
    let f = if token.ty == Ty::BlockScalar {
        resolve_block_scalar(ctx, token, e)
    } else {
        resolve_flow_scalar(token, true, e)?
    };
    let tag_name = tag_token.and_then(|t| tag_name_of(ctx, t, e));
    let tag: TagDef = if let Some(tn) = &tag_name {
        find_scalar_tag_by_name(ctx, &f.value, tn, tag_token.expect("tag"), e)
    } else if token.ty == Ty::Scalar {
        let at_key = ctx.at_key;
        ctx.tags
            .iter()
            .copied()
            .find(|t| {
                (t.default == Dflt::Yes || (at_key && t.default == Dflt::Key))
                    && t.has_test
                    && test(t.id, &f.value)
            })
            .unwrap_or(TagId::Str.def())
    } else {
        TagId::Str.def()
    };
    let value = match resolve_scalar(ctx, tag.id, &f.value) {
        Ok(v) => v,
        Err(msg) => {
            let src = tag_token.map_or_else(|| tok_src(token), tok_src);
            e.err(src, "TAG_RESOLVE_FAILED", msg);
            Val::Str(f.value.clone())
        }
    };
    let mut n = Node::new(Kind::Scalar { value, ty: f.ty });
    n.range = f.range;
    n.tag = tag_name;
    n.comment = opt_comment(f.comment);
    Ok(n)
}

fn find_scalar_tag_by_name(
    ctx: &mut Ctx,
    value: &[u16],
    tag_name: &[u16],
    tag_token: &Token,
    e: &mut Errs,
) -> TagDef {
    if tag_name == [33] {
        return TagId::Str.def();
    }
    let mut match_with_test = Vec::new();
    for t in &ctx.tags {
        if t.id.collection().is_none() && u(t.id.tag()) == tag_name {
            if t.default != Dflt::No && t.has_test {
                match_with_test.push(*t);
            } else {
                return *t;
            }
        }
    }
    for t in match_with_test {
        if test(t.id, value) {
            return t;
        }
    }
    if let Some(kt) = TagId::known(tag_name) {
        if kt.collection().is_none() {
            ctx.tags.push(TagDef {
                id: kt,
                default: Dflt::No,
                has_test: false,
            });
            return kt.def();
        }
    }
    let is_str = tag_name == u(TagId::Str.tag()).as_slice();
    e.on(
        tok_src(tag_token),
        "TAG_RESOLVE_FAILED",
        format!("Unresolved tag: {}", lossy(tag_name)),
        !is_str,
    );
    TagId::Str.def()
}

fn empty_scalar_position(mut offset: usize, before: Option<&[Token]>, pos: Option<usize>) -> usize {
    if let Some(before) = before {
        let pos = pos.unwrap_or(before.len());
        let mut i = pos as i64 - 1;
        while i >= 0 {
            let st = &before[i as usize];
            if matches!(st.ty, Ty::Space | Ty::Comment | Ty::Newline) {
                offset -= st.source.len();
                i -= 1;
                continue;
            }
            let mut k = (i + 1) as usize;
            while let Some(st) = before.get(k).filter(|t| t.ty == Ty::Space) {
                offset += st.source.len();
                k += 1;
            }
            break;
        }
    }
    offset
}

fn compose_empty_node(
    ctx: &mut Ctx,
    offset: usize,
    before: Option<&[Token]>,
    props: &Props,
    e: &mut Errs,
) -> R<Node> {
    let mut token = Token::leaf_pub(
        Ty::Scalar,
        empty_scalar_position(offset, before, None),
        Some(-1),
        Vec::new(),
    );
    token.end = None;
    let mut node = compose_scalar(ctx, &token, props.tag.as_ref(), e)?;
    if let Some(a) = &props.anchor {
        node.anchor = Some(a.source[1..].to_vec());
        if a.source.len() == 1 {
            e.err(tok_src(a), "BAD_ALIAS", "Anchor cannot be an empty string");
        }
    }
    if props.space_before {
        node.space_before = true;
    }
    if !props.comment.is_empty() {
        node.comment = Some(props.comment.clone());
        node.range[2] = props.end;
    }
    Ok(node)
}

fn compose_node(ctx: &mut Ctx, token: &Token, props: &Props, e: &mut Errs) -> R<Node> {
    let mut is_src = true;
    let mut node = match token.ty {
        Ty::Alias => {
            let source = token.source[1..].to_vec();
            if source.is_empty() {
                e.err(
                    ESrc::At(token.offset),
                    "BAD_ALIAS",
                    "Alias cannot be an empty string",
                );
            }
            if source.last() == Some(&58) {
                e.warn(
                    ESrc::At(token.offset + token.source.len() - 1),
                    "BAD_ALIAS",
                    "Alias ending in : is ambiguous",
                );
            }
            let value_end = token.offset + token.source.len();
            let (comment, re) = resolve_end(token.end.as_deref(), value_end, true, e);
            let mut n = Node::new(Kind::Alias { source });
            n.range = [token.offset, value_end, re];
            n.comment = opt_comment(comment);
            if props.anchor.is_some() || props.tag.is_some() {
                e.err(
                    tok_src(token),
                    "ALIAS_PROPS",
                    "An alias node must not specify any properties",
                );
            }
            n
        }
        Ty::Scalar | Ty::SingleQuotedScalar | Ty::DoubleQuotedScalar | Ty::BlockScalar => {
            let mut n = compose_scalar(ctx, token, props.tag.as_ref(), e)?;
            if let Some(a) = &props.anchor {
                n.anchor = Some(a.source[1..].to_vec());
            }
            n
        }
        Ty::BlockMap | Ty::BlockSeq | Ty::FlowCollection => {
            let mut n = compose_collection(ctx, token, props, e)?;
            if let Some(a) = &props.anchor {
                n.anchor = Some(a.source[1..].to_vec());
            }
            n
        }
        _ => {
            let message = if token.ty == Ty::Error {
                token.message.clone()
            } else {
                format!("Unsupported token (type: {})", token.ty.name())
            };
            e.err(tok_src(token), "UNEXPECTED_TOKEN", message);
            is_src = false;
            compose_empty_node(ctx, token.offset, None, props, e)?
        }
    };
    if let Some(a) = &props.anchor {
        if node.anchor.as_ref().is_some_and(|x| x.is_empty()) {
            e.err(tok_src(a), "BAD_ALIAS", "Anchor cannot be an empty string");
        }
    }
    if props.space_before {
        node.space_before = true;
    }
    if !props.comment.is_empty() {
        if token.ty == Ty::Scalar && token.source.is_empty() {
            node.comment = Some(props.comment.clone());
        } else {
            node.comment_before = Some(props.comment.clone());
        }
    }
    if is_src {
        node.src = Some((token.ty, token.indent));
    }
    Ok(node)
}

// ---------------------------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------------------------

fn contains_newline(key: Option<&Token>) -> Option<bool> {
    let key = key?;
    Some(match key.ty {
        Ty::Alias | Ty::Scalar | Ty::DoubleQuotedScalar | Ty::SingleQuotedScalar => {
            key.source.contains(&10)
                || key
                    .end
                    .as_ref()
                    .is_some_and(|e| e.iter().any(|t| t.ty == Ty::Newline))
        }
        Ty::FlowCollection => key.items.iter().any(|it| {
            it.start.iter().any(|t| t.ty == Ty::Newline)
                || it
                    .sep
                    .as_ref()
                    .is_some_and(|s| s.iter().any(|t| t.ty == Ty::Newline))
                || contains_newline(it.key.as_ref().and_then(|k| k.as_deref())) == Some(true)
                || contains_newline(it.value.as_deref()) == Some(true)
        }),
        _ => true,
    })
}

fn map_includes(items: &[Pair], search: &Node) -> bool {
    items
        .iter()
        .any(|p| match (p.key.scalar_value(), search.scalar_value()) {
            (Some(a), Some(b)) => a.strict_eq(b),
            _ => false,
        })
}

fn compose_collection(ctx: &mut Ctx, token: &Token, props: &Props, e: &mut Errs) -> R<Node> {
    let tag_token = props.tag.as_ref();
    let tag_name = tag_token.and_then(|t| tag_name_of(ctx, t, e));
    if token.ty == Ty::BlockSeq {
        let last_prop = match (&props.anchor, tag_token) {
            (Some(a), Some(t)) => Some(if a.offset > t.offset { a } else { t }),
            (Some(a), None) => Some(a),
            (None, t) => t,
        };
        if let Some(lp) = last_prop {
            if props
                .newline_after_prop
                .as_ref()
                .is_none_or(|nl| nl.offset < lp.offset)
            {
                e.err(
                    tok_src(lp),
                    "MISSING_CHAR",
                    "Missing newline after block sequence props",
                );
            }
        }
    }
    let exp = match token.ty {
        Ty::BlockMap => "map",
        Ty::BlockSeq => "seq",
        _ => {
            if token.start.first().map(|t| t.source.as_slice()) == Some(&[123]) {
                "map"
            } else {
                "seq"
            }
        }
    };
    let tn = tag_name.clone().unwrap_or_default();
    if tag_token.is_none()
        || tag_name.is_none()
        || tn == [33]
        || (tn == u(TagId::Map.tag()) && exp == "map")
        || (tn == u(TagId::Seq.tag()) && exp == "seq")
    {
        return resolve_collection(ctx, token, e, tag_name);
    }
    let mut tag = ctx
        .tags
        .iter()
        .copied()
        .find(|t| u(t.id.tag()) == tn && t.id.collection() == Some(exp));
    if tag.is_none() {
        let kt = TagId::known(&tn);
        if let Some(kt) = kt.filter(|k| k.collection() == Some(exp)) {
            ctx.tags.push(TagDef {
                id: kt,
                default: Dflt::No,
                has_test: false,
            });
            tag = Some(kt.def());
        } else {
            if let Some(kt) = kt {
                e.warn(
                    tok_src(tag_token.expect("tag")),
                    "BAD_COLLECTION_TYPE",
                    format!(
                        "{} used for {exp} collection, but expects {}",
                        kt.tag(),
                        kt.collection().unwrap_or("scalar")
                    ),
                );
            } else {
                e.warn(
                    tok_src(tag_token.expect("tag")),
                    "TAG_RESOLVE_FAILED",
                    format!("Unresolved tag: {}", lossy(&tn)),
                );
            }
            return resolve_collection(ctx, token, e, tag_name);
        }
    }
    let tag = tag.expect("tag");
    let mut coll = resolve_collection(ctx, token, e, tag_name.clone())?;
    let tt = tag_token.expect("tag");
    let fail = |e: &mut Errs, m: String| e.err(tok_src(tt), "TAG_RESOLVE_FAILED", m);
    match tag.id {
        TagId::Pairs | TagId::Omap => {
            if let Kind::Seq { items, .. } = &mut coll.kind {
                let old = std::mem::take(items);
                for it in old {
                    let pair = match it {
                        Elem::Pair(p) => p,
                        Elem::Node(n) => match n.kind {
                            Kind::Map { items: mut mi, .. } => {
                                if mi.len() > 1 {
                                    fail(
                                        e,
                                        "Each pair must have its own sequence indicator".into(),
                                    );
                                }
                                let mut pair = if mi.is_empty() {
                                    Pair {
                                        key: Box::new(Node::new(Kind::Scalar {
                                            value: Val::Null,
                                            ty: None,
                                        })),
                                        value: None,
                                        src: None,
                                    }
                                } else {
                                    mi.remove(0)
                                };
                                if let Some(cb) = &n.comment_before {
                                    let k = &mut pair.key.comment_before;
                                    *k = Some(match k.take().filter(|c| !c.is_empty()) {
                                        Some(old) => [cb.clone(), vec![10], old].concat(),
                                        None => cb.clone(),
                                    });
                                }
                                if let Some(c) = n.comment.as_ref().filter(|c| !c.is_empty()) {
                                    let cn = match &mut pair.value {
                                        Some(v) => &mut v.comment,
                                        None => &mut pair.key.comment,
                                    };
                                    *cn = Some(match cn.take().filter(|x| !x.is_empty()) {
                                        Some(old) => [c.clone(), vec![10], old].concat(),
                                        None => c.clone(),
                                    });
                                }
                                pair
                            }
                            _ => Pair {
                                key: Box::new(n),
                                value: None,
                                src: None,
                            },
                        },
                    };
                    items.push(Elem::Pair(pair));
                }
                if tag.id == TagId::Omap {
                    let mut seen: Vec<Val> = Vec::new();
                    for it in items.iter() {
                        if let Elem::Pair(p) = it {
                            if let Some(v) = p.key.scalar_value() {
                                if seen.iter().any(|s| s.same_value_zero(v)) {
                                    let shown = match v {
                                        Val::Null => "null".to_string(),
                                        Val::Bool(b) => b.to_string(),
                                        Val::Num(n) => crate::jsonc::js_number_to_string(*n),
                                        Val::Str(s) => lossy(s),
                                        Val::Other(..) => "[object]".into(),
                                    };
                                    fail(
                                        e,
                                        format!(
                                            "Ordered maps must not include duplicate keys: {shown}"
                                        ),
                                    );
                                } else {
                                    seen.push(v.clone());
                                }
                            }
                        }
                    }
                }
            } else {
                fail(e, "Expected a sequence for this tag".into());
            }
        }
        TagId::Set => {
            if let Kind::Map { items, .. } = &coll.kind {
                let all_null = items.iter().all(|p| match &p.value {
                    None => true,
                    Some(v) => {
                        matches!(v.scalar_value(), Some(Val::Null))
                            && v.comment_before.is_none()
                            && v.comment.is_none()
                            && v.tag.is_none()
                    }
                });
                if !all_null {
                    fail(e, "Set items must all have null values".into());
                }
            } else {
                fail(e, "Expected a mapping for this tag".into());
            }
        }
        _ => {}
    }
    coll.tag = tag_name;
    Ok(coll)
}

fn resolve_collection(
    ctx: &mut Ctx,
    token: &Token,
    e: &mut Errs,
    tag_name: Option<Vec<u16>>,
) -> R<Node> {
    let mut coll = match token.ty {
        Ty::BlockMap => resolve_block_map(ctx, token, e)?,
        Ty::BlockSeq => resolve_block_seq(ctx, token, e)?,
        _ => resolve_flow_collection(ctx, token, e)?,
    };
    let own = if coll.is_map() {
        TagId::Map.tag()
    } else {
        TagId::Seq.tag()
    };
    if let Some(tn) = tag_name {
        coll.tag = Some(if tn == [33] { u(own) } else { tn });
    }
    Ok(coll)
}

const START_COL: &str = "All mapping items must start at the same column";

fn resolve_block_map(ctx: &mut Ctx, bm: &Token, e: &mut Errs) -> R<Node> {
    let mut map_items: Vec<Pair> = Vec::new();
    let mut map_comment: Option<Vec<u16>> = None;
    ctx.at_root = false;
    let bm_indent = bm.indent.unwrap_or(0);
    let mut offset = bm.offset;
    let mut comment_end: Option<usize> = None;
    for item in &bm.items {
        let key = item.key.as_ref().and_then(|k| k.as_deref());
        let sep = item.sep.as_deref();
        let next = key.or_else(|| sep.and_then(|s| s.first()));
        let key_props = resolve_props(
            &item.start,
            PropsOpts {
                flow: None,
                indicator: Ty::ExplicitKeyInd,
                next,
                offset,
                parent_indent: bm_indent,
                start_on_newline: true,
            },
            e,
        );
        let implicit = key_props.found.is_none();
        if implicit {
            if let Some(k) = key {
                if k.ty == Ty::BlockSeq {
                    e.err(
                        ESrc::At(offset),
                        "BLOCK_AS_IMPLICIT_KEY",
                        "A block sequence may not be used as an implicit map key",
                    );
                } else if k.indent.is_some_and(|i| i != bm_indent) {
                    e.err(ESrc::At(offset), "BAD_INDENT", START_COL);
                }
            }
            if key_props.anchor.is_none() && key_props.tag.is_none() && sep.is_none() {
                comment_end = Some(key_props.end);
                if !key_props.comment.is_empty() {
                    append_comment(&mut map_comment, &key_props.comment);
                }
                continue;
            }
            if key_props.newline_after_prop.is_some() || contains_newline(key) == Some(true) {
                let src = key.map_or_else(|| tok_src(item.start.last().expect("start")), tok_src);
                e.err(
                    src,
                    "MULTILINE_IMPLICIT_KEY",
                    "Implicit keys need to be on a single line",
                );
            }
        } else if key_props.found.as_ref().and_then(|f| f.indent) != Some(bm_indent) {
            e.err(ESrc::At(offset), "BAD_INDENT", START_COL);
        }
        ctx.at_key = true;
        let key_start = key_props.end;
        let key_node = match key {
            Some(k) => compose_node(ctx, k, &key_props, e)?,
            None => compose_empty_node(ctx, key_start, Some(&item.start), &key_props, e)?,
        };
        ctx.at_key = false;
        if map_includes(&map_items, &key_node) {
            e.err(
                ESrc::At(key_start),
                "DUPLICATE_KEY",
                "Map keys must be unique",
            );
        }
        let value = item.value.as_deref();
        let value_props = resolve_props(
            sep.unwrap_or(&[]),
            PropsOpts {
                flow: None,
                indicator: Ty::MapValueInd,
                next: value,
                offset: key_node.range[2],
                parent_indent: bm_indent,
                start_on_newline: key.is_none_or(|k| k.ty == Ty::BlockScalar),
            },
            e,
        );
        offset = value_props.end;
        if let Some(found) = &value_props.found {
            if implicit {
                if value.is_some_and(|v| v.ty == Ty::BlockMap) && !value_props.has_newline {
                    e.err(
                        ESrc::At(offset),
                        "BLOCK_AS_IMPLICIT_KEY",
                        "Nested mappings are not allowed in compact mappings",
                    );
                }
                if key_props.start + 1024 < found.offset {
                    e.err(
                        ESrc::Range(key_node.range[0], key_node.range[1]),
                        "KEY_OVER_1024_CHARS",
                        "The : indicator must be at most 1024 chars after the start of an implicit block mapping key",
                    );
                }
            }
            let value_node = match value {
                Some(v) => compose_node(ctx, v, &value_props, e)?,
                None => compose_empty_node(ctx, offset, sep, &value_props, e)?,
            };
            offset = value_node.range[2];
            map_items.push(Pair {
                key: Box::new(key_node),
                value: Some(Box::new(value_node)),
                src: Some(item.clone()),
            });
        } else {
            let mut key_node = key_node;
            if implicit {
                e.err(
                    ESrc::Range(key_node.range[0], key_node.range[1]),
                    "MISSING_CHAR",
                    "Implicit map keys need to be followed by map values",
                );
            }
            if !value_props.comment.is_empty() {
                append_comment(&mut key_node.comment, &value_props.comment);
            }
            map_items.push(Pair {
                key: Box::new(key_node),
                value: None,
                src: Some(item.clone()),
            });
        }
    }
    if let Some(ce) = comment_end {
        if ce < offset {
            e.err(
                ESrc::At(ce),
                "IMPOSSIBLE",
                "Map comment with trailing content",
            );
        }
    }
    let mut n = Node::new(Kind::Map {
        items: map_items,
        flow: false,
    });
    n.comment = map_comment;
    n.range = [bm.offset, offset, comment_end.unwrap_or(offset)];
    Ok(n)
}

fn resolve_block_seq(ctx: &mut Ctx, bs: &Token, e: &mut Errs) -> R<Node> {
    let mut items: Vec<Elem> = Vec::new();
    let mut seq_comment: Option<Vec<u16>> = None;
    ctx.at_root = false;
    ctx.at_key = false;
    let mut offset = bs.offset;
    let mut comment_end: Option<usize> = None;
    for item in &bs.items {
        let value = item.value.as_deref();
        let props = resolve_props(
            &item.start,
            PropsOpts {
                flow: None,
                indicator: Ty::SeqItemInd,
                next: value,
                offset,
                parent_indent: bs.indent.unwrap_or(0),
                start_on_newline: true,
            },
            e,
        );
        if props.found.is_none() {
            if props.anchor.is_some() || props.tag.is_some() || value.is_some() {
                if value.is_some_and(|v| v.ty == Ty::BlockSeq) {
                    e.err(
                        ESrc::At(props.end),
                        "BAD_INDENT",
                        "All sequence items must start at the same column",
                    );
                } else {
                    e.err(
                        ESrc::At(offset),
                        "MISSING_CHAR",
                        "Sequence item without - indicator",
                    );
                }
            } else {
                comment_end = Some(props.end);
                if !props.comment.is_empty() {
                    seq_comment = Some(props.comment.clone());
                }
                continue;
            }
        }
        let node = match value {
            Some(v) => compose_node(ctx, v, &props, e)?,
            None => compose_empty_node(ctx, props.end, Some(&item.start), &props, e)?,
        };
        offset = node.range[2];
        items.push(Elem::Node(node));
    }
    let mut n = Node::new(Kind::Seq { items, flow: false });
    n.comment = seq_comment;
    n.range = [bs.offset, offset, comment_end.unwrap_or(offset)];
    Ok(n)
}

const BLOCK_MSG: &str = "Block collections are not allowed within flow collections";

fn is_block(t: Option<&Token>) -> bool {
    t.is_some_and(|t| matches!(t.ty, Ty::BlockMap | Ty::BlockSeq))
}

fn elem_last_comment(e: &mut Elem) -> &mut Option<Vec<u16>> {
    match e {
        Elem::Node(n) => &mut n.comment,
        Elem::Pair(p) => match &mut p.value {
            Some(v) => &mut v.comment,
            None => &mut p.key.comment,
        },
    }
}

fn resolve_flow_collection(ctx: &mut Ctx, fc: &Token, e: &mut Errs) -> R<Node> {
    let start_tok = &fc.start[0];
    let is_map = start_tok.source == [123];
    let fc_name = if is_map { "flow map" } else { "flow sequence" };
    let mut items: Vec<Elem> = Vec::new();
    let mut coll_comment: Option<Vec<u16>> = None;
    let at_root = ctx.at_root;
    ctx.at_root = false;
    ctx.at_key = false;
    let mut offset = fc.offset + start_tok.source.len();
    let n_items = fc.items.len();
    for (i, item) in fc.items.iter().enumerate() {
        let key = item.key.as_ref().and_then(|k| k.as_deref());
        let sep = item.sep.as_deref();
        let value = item.value.as_deref();
        let mut props = resolve_props(
            &item.start,
            PropsOpts {
                flow: Some(fc_name),
                indicator: Ty::ExplicitKeyInd,
                next: key.or_else(|| sep.and_then(|s| s.first())),
                offset,
                parent_indent: fc.indent.unwrap_or(0),
                start_on_newline: false,
            },
            e,
        );
        if props.found.is_none() {
            if props.anchor.is_none() && props.tag.is_none() && sep.is_none() && value.is_none() {
                if let (0, Some(comma)) = (i, props.comma.as_ref()) {
                    e.err(
                        tok_src(comma),
                        "UNEXPECTED_TOKEN",
                        format!("Unexpected , in {fc_name}"),
                    );
                } else if i + 1 < n_items {
                    e.err(
                        ESrc::At(props.start),
                        "UNEXPECTED_TOKEN",
                        format!("Unexpected empty item in {fc_name}"),
                    );
                }
                if !props.comment.is_empty() {
                    append_comment(&mut coll_comment, &props.comment);
                }
                offset = props.end;
                continue;
            }
            if !is_map && contains_newline(key) == Some(true) {
                e.err(
                    tok_src(key.expect("key")),
                    "MULTILINE_IMPLICIT_KEY",
                    "Implicit keys of flow sequence pairs need to be on a single line",
                );
            }
        }
        if i == 0 {
            if let Some(c) = &props.comma {
                e.err(
                    tok_src(c),
                    "UNEXPECTED_TOKEN",
                    format!("Unexpected , in {fc_name}"),
                );
            }
        } else {
            if props.comma.is_none() {
                e.err(
                    ESrc::At(props.start),
                    "MISSING_CHAR",
                    format!("Missing , between {fc_name} items"),
                );
            }
            if !props.comment.is_empty() {
                let mut prev_item_comment: Vec<u16> = Vec::new();
                for st in &item.start {
                    match st.ty {
                        Ty::Comma | Ty::Space => {}
                        Ty::Comment => {
                            prev_item_comment = st.source[1..].to_vec();
                            break;
                        }
                        _ => break,
                    }
                }
                if !prev_item_comment.is_empty() {
                    let Some(prev) = items.last_mut() else {
                        return Err(ParseError::Thrown(
                            "TypeError: Cannot read properties of undefined (reading 'comment')"
                                .into(),
                        ));
                    };
                    append_comment(elem_last_comment(prev), &prev_item_comment);
                    let cut = (prev_item_comment.len() + 1).min(props.comment.len());
                    props.comment = props.comment[cut..].to_vec();
                }
            }
        }
        if !is_map && sep.is_none() && props.found.is_none() {
            let value_node = match value {
                Some(v) => compose_node(ctx, v, &props, e)?,
                None => compose_empty_node(ctx, props.end, sep, &props, e)?,
            };
            offset = value_node.range[2];
            if is_block(value) {
                e.err(
                    ESrc::Range(value_node.range[0], value_node.range[1]),
                    "BLOCK_IN_FLOW",
                    BLOCK_MSG,
                );
            }
            items.push(Elem::Node(value_node));
        } else {
            ctx.at_key = true;
            let key_start = props.end;
            let mut key_node = match key {
                Some(k) => compose_node(ctx, k, &props, e)?,
                None => compose_empty_node(ctx, key_start, Some(&item.start), &props, e)?,
            };
            if is_block(key) {
                e.err(
                    ESrc::Range(key_node.range[0], key_node.range[1]),
                    "BLOCK_IN_FLOW",
                    BLOCK_MSG,
                );
            }
            ctx.at_key = false;
            let value_props = resolve_props(
                sep.unwrap_or(&[]),
                PropsOpts {
                    flow: Some(fc_name),
                    indicator: Ty::MapValueInd,
                    next: value,
                    offset: key_node.range[2],
                    parent_indent: fc.indent.unwrap_or(0),
                    start_on_newline: false,
                },
                e,
            );
            if let Some(found) = &value_props.found {
                if !is_map && props.found.is_none() {
                    if let Some(sep) = sep {
                        for st in sep {
                            if st.offset == found.offset && st.ty == found.ty {
                                break;
                            }
                            if st.ty == Ty::Newline {
                                e.err(
                                    tok_src(st),
                                    "MULTILINE_IMPLICIT_KEY",
                                    "Implicit keys of flow sequence pairs need to be on a single line",
                                );
                                break;
                            }
                        }
                    }
                    if props.start + 1024 < found.offset {
                        e.err(
                            tok_src(found),
                            "KEY_OVER_1024_CHARS",
                            "The : indicator must be at most 1024 chars after the start of an implicit flow sequence key",
                        );
                    }
                }
            } else if let Some(v) = value {
                let has_source = !v.is_collection() && v.ty != Ty::Document;
                if has_source && v.source.first() == Some(&58) {
                    e.err(
                        tok_src(v),
                        "MISSING_CHAR",
                        format!("Missing space after : in {fc_name}"),
                    );
                } else {
                    e.err(
                        ESrc::At(value_props.start),
                        "MISSING_CHAR",
                        format!("Missing , or : between {fc_name} items"),
                    );
                }
            }
            let value_node = match value {
                Some(v) => Some(compose_node(ctx, v, &value_props, e)?),
                None if value_props.found.is_some() => Some(compose_empty_node(
                    ctx,
                    value_props.end,
                    sep,
                    &value_props,
                    e,
                )?),
                None => None,
            };
            if let Some(vn) = &value_node {
                if is_block(value) {
                    e.err(
                        ESrc::Range(vn.range[0], vn.range[1]),
                        "BLOCK_IN_FLOW",
                        BLOCK_MSG,
                    );
                }
            } else if !value_props.comment.is_empty() {
                append_comment(&mut key_node.comment, &value_props.comment);
            }
            let end_range = value_node.as_ref().map_or(key_node.range, |v| v.range);
            offset = value_node.as_ref().map_or(value_props.end, |v| v.range[2]);
            let key_range0 = key_node.range[0];
            let pair = Pair {
                key: Box::new(key_node),
                value: value_node.map(Box::new),
                src: Some(item.clone()),
            };
            if is_map {
                let dup = items.iter().any(|it| match (it, pair.key.scalar_value()) {
                    (Elem::Pair(p), Some(b)) => {
                        p.key.scalar_value().is_some_and(|a| a.strict_eq(b))
                    }
                    _ => false,
                });
                if dup {
                    e.err(
                        ESrc::At(key_start),
                        "DUPLICATE_KEY",
                        "Map keys must be unique",
                    );
                }
                items.push(Elem::Pair(pair));
            } else {
                let mut m = Node::new(Kind::Map {
                    items: vec![pair],
                    flow: true,
                });
                m.range = [key_range0, end_range[1], end_range[2]];
                items.push(Elem::Node(m));
            }
        }
    }
    let expected: u16 = if is_map { 125 } else { 93 };
    let end = fc.end.as_deref().unwrap_or(&[]);
    let ce = end.first();
    let mut ee: Vec<Token> = end.iter().skip(1).cloned().collect();
    let mut ce_pos = offset;
    if ce.is_some_and(|c| c.source == [expected]) {
        let c = ce.expect("ce");
        ce_pos = c.offset + c.source.len();
    } else {
        let name = if is_map { "Flow map" } else { "Flow sequence" };
        let exp = if is_map { "}" } else { "]" };
        let msg = if at_root {
            format!("{name} must end with a {exp}")
        } else {
            format!("{name} in block collection must be sufficiently indented and end with a {exp}")
        };
        e.err(
            ESrc::At(offset),
            if at_root {
                "MISSING_CHAR"
            } else {
                "BAD_INDENT"
            },
            msg,
        );
        if let Some(c) = ce {
            if c.source.len() != 1 {
                ee.insert(0, c.clone());
            }
        }
    }
    let range = if !ee.is_empty() {
        let (comment, eo) = resolve_end(Some(&ee), ce_pos, true, e);
        if !comment.is_empty() {
            append_comment(&mut coll_comment, &comment);
        }
        [fc.offset, ce_pos, eo]
    } else {
        [fc.offset, ce_pos, ce_pos]
    };
    let kind = if is_map {
        Kind::Map {
            items: items
                .into_iter()
                .filter_map(|x| match x {
                    Elem::Pair(p) => Some(p),
                    Elem::Node(_) => None,
                })
                .collect(),
            flow: true,
        }
    } else {
        Kind::Seq { items, flow: true }
    };
    let mut n = Node::new(kind);
    n.comment = coll_comment;
    n.range = range;
    Ok(n)
}

// ---------------------------------------------------------------------------------------------
// compose-doc / Composer / parseDocument
// ---------------------------------------------------------------------------------------------

fn compose_doc(directives: &mut Directives, token: &Token, e: &mut Errs) -> R<(Document, bool)> {
    let dirs = directives.at_document();
    let yaml11 = dirs.explicit && dirs.version == "1.1";
    let mut ctx = Ctx {
        at_key: false,
        at_root: true,
        directives: dirs,
        tags: [
            TagId::Map,
            TagId::Seq,
            TagId::Str,
            TagId::Null,
            TagId::Bool,
            TagId::IntOct,
            TagId::Int,
            TagId::IntHex,
            TagId::FloatNaN,
            TagId::FloatExp,
            TagId::Float,
        ]
        .into_iter()
        .map(TagId::def)
        .collect(),
        next_obj: 0,
    };
    let value = token.value.as_deref();
    let end = token.end.as_deref();
    let props = resolve_props(
        &token.start,
        PropsOpts {
            flow: None,
            indicator: Ty::DocStart,
            next: value.or_else(|| end.and_then(|x| x.first())),
            offset: token.offset,
            parent_indent: 0,
            start_on_newline: true,
        },
        e,
    );
    let mut doc = Document::default();
    if props.found.is_some() {
        doc.doc_start = true;
        if value.is_some_and(|v| matches!(v.ty, Ty::BlockMap | Ty::BlockSeq)) && !props.has_newline
        {
            e.err(
                ESrc::At(props.end),
                "MISSING_CHAR",
                "Block collection cannot start on same line with directives-end marker",
            );
        }
    }
    let contents = match value {
        Some(v) => compose_node(&mut ctx, v, &props, e)?,
        None => compose_empty_node(&mut ctx, props.end, Some(&token.start), &props, e)?,
    };
    let content_end = contents.range[2];
    let (_comment, re) = resolve_end(end, content_end, false, e);
    doc.range = [token.offset, content_end, re];
    doc.contents = Some(contents);
    Ok((doc, yaml11))
}

/// `parsePrelude(prelude)` → (comment, afterEmptyLine).
fn parse_prelude(prelude: &[Vec<u16>]) -> (Vec<u16>, bool) {
    let mut comment: Vec<u16> = Vec::new();
    let mut at_comment = false;
    let mut after_empty_line = false;
    let mut i = 0;
    while i < prelude.len() {
        let source = &prelude[i];
        match source.first() {
            Some(35) => {
                if !comment.is_empty() {
                    comment.extend(if after_empty_line {
                        &[10u16, 10][..]
                    } else {
                        &[10u16][..]
                    });
                }
                if source.len() > 1 {
                    comment.extend(&source[1..]);
                } else {
                    comment.push(32);
                }
                at_comment = true;
                after_empty_line = false;
            }
            Some(37) => {
                if prelude.get(i + 1).and_then(|p| p.first()) != Some(&35) {
                    i += 1;
                }
                at_comment = false;
            }
            _ => {
                if !at_comment {
                    after_empty_line = true;
                }
                at_comment = false;
            }
        }
        i += 1;
    }
    (comment, after_empty_line)
}

/// `decorate(doc, false)` comment placement (doc-level comments are not modelled).
fn decorate_before(doc: &mut Document, prelude: &[Vec<u16>]) {
    let (comment, after_empty_line) = parse_prelude(prelude);
    if comment.is_empty() || after_empty_line || doc.doc_start {
        return;
    }
    let Some(dc) = doc.contents.as_mut() else {
        return;
    };
    let prepend = |cb: &mut Option<Vec<u16>>| {
        *cb = Some(match cb.take().filter(|c| !c.is_empty()) {
            Some(old) => [comment.clone(), vec![10], old].concat(),
            None => comment.clone(),
        });
    };
    match &mut dc.kind {
        Kind::Map { items, flow: false } if !items.is_empty() => {
            prepend(&mut items[0].key.comment_before)
        }
        Kind::Seq { items, flow: false } if !items.is_empty() => match &mut items[0] {
            Elem::Node(n) => prepend(&mut n.comment_before),
            Elem::Pair(p) => prepend(&mut p.key.comment_before),
        },
        _ => prepend(&mut dc.comment_before),
    }
}

/// `YAML.parseDocument(source, { keepSourceTokens: true })`.
pub fn parse_document(source: &[u16]) -> R<Document> {
    let tokens = parse(source);
    let mut directives = Directives::new();
    let mut at_directives = false;
    let mut pending = Errs {
        errors: Vec::new(),
        warnings: Vec::new(),
    };
    let mut docs: Vec<Document> = Vec::new();
    let mut current: Option<Document> = None;
    let mut first_yaml11 = false;
    let mut yielded = 0usize;
    let mut multiple = false;
    let mut prelude: Vec<Vec<u16>> = Vec::new();
    for token in &tokens {
        match token.ty {
            Ty::Directive => {
                prelude.push(token.source.clone());
                let mut errs = Vec::new();
                directives.add(&token.source, &mut errs);
                for (off, msg, warn) in errs {
                    let pos = [token.offset + off, token.offset + token.source.len()];
                    let e = YamlError {
                        pos,
                        code: "BAD_DIRECTIVE",
                        message: msg,
                    };
                    if warn {
                        pending.warnings.push(e);
                    } else {
                        pending.errors.push(e);
                    }
                }
                at_directives = true;
            }
            Ty::Document => {
                let (mut doc, yaml11) = compose_doc(&mut directives, token, &mut pending)?;
                if at_directives && !doc.doc_start {
                    pending.err(
                        tok_src(token),
                        "MISSING_CHAR",
                        "Missing directives-end/doc-start indicator line",
                    );
                }
                decorate_before(&mut doc, &prelude);
                prelude.clear();
                doc.errors = std::mem::take(&mut pending.errors);
                doc.warnings = std::mem::take(&mut pending.warnings);
                if let Some(prev) = current.take() {
                    docs.push(prev);
                    yielded += 1;
                    if yielded == 2 {
                        multiple = true;
                        break;
                    }
                } else if docs.is_empty() {
                    first_yaml11 = yaml11;
                }
                current = Some(doc);
                at_directives = false;
            }
            Ty::ByteOrderMark | Ty::Space => {}
            Ty::Comment | Ty::Newline => prelude.push(token.source.clone()),
            Ty::Error => {
                let msg = if token.source.is_empty() {
                    token.message.clone()
                } else {
                    format!(
                        "{}: {}",
                        token.message,
                        serde_json::to_string(&lossy(&token.source)).unwrap_or_default()
                    )
                };
                let e = YamlError {
                    pos: [token.offset, token.offset + token.source.len()],
                    code: "UNEXPECTED_TOKEN",
                    message: msg,
                };
                match &mut current {
                    Some(d) if !at_directives => d.errors.push(e),
                    _ => pending.errors.push(e),
                }
            }
            Ty::DocEnd => {
                let Some(d) = &mut current else {
                    pending.err(
                        tok_src(token),
                        "UNEXPECTED_TOKEN",
                        "Unexpected doc-end without preceding document",
                    );
                    continue;
                };
                let (_c, eo) = resolve_end(
                    token.end.as_deref(),
                    token.offset + token.source.len(),
                    true,
                    &mut pending,
                );
                d.errors.append(&mut pending.errors);
                d.warnings.append(&mut pending.warnings);
                prelude.clear();
                d.range[2] = eo;
            }
            t => pending.err(
                tok_src(token),
                "UNEXPECTED_TOKEN",
                format!("Unsupported token {}", t.name()),
            ),
        }
    }
    if !multiple {
        if let Some(mut d) = current.take() {
            d.errors.append(&mut pending.errors);
            d.warnings.append(&mut pending.warnings);
            docs.push(d);
            yielded += 1;
        } else if docs.is_empty() {
            let d = directives.at_document();
            if d.explicit && d.version == "1.1" {
                return Err(ParseError::Yaml11);
            }
            let end = source.len();
            if at_directives {
                pending.err(
                    ESrc::At(end),
                    "MISSING_CHAR",
                    "Missing directives-end indicator line",
                );
            }
            let d = Document {
                range: [0, end, end],
                errors: std::mem::take(&mut pending.errors),
                warnings: std::mem::take(&mut pending.warnings),
                ..Document::default()
            };
            docs.push(d);
            yielded += 1;
        }
        if yielded >= 2 {
            multiple = true;
        }
    }
    let mut first = docs.remove(0);
    if multiple {
        let second = &docs[0];
        first.errors.push(YamlError {
            pos: [second.range[0], second.range[1]],
            code: "MULTIPLE_DOCS",
            message: "Source contains multiple documents; please use YAML.parseAllDocuments()"
                .into(),
        });
    }
    if first_yaml11 {
        return Err(ParseError::Yaml11);
    }
    Ok(first)
}
