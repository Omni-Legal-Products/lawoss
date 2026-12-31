//! `buildFrontmatter(data)` from `apps/server/src/frontmatter.ts`:
//! `` `---\n${stringify(data).trimEnd()}\n---\n` `` with `yaml` 2.8.2 default options
//! (core schema, `lineWidth` 80, `minContentWidth` 20, indent 2, `aliasDuplicateObjects`).
//!
//! The port follows `createNode` / `stringify` / `stringifyString` / `foldFlowLines` of the
//! library line by line, including its context-object mutation semantics (`indentAtStart` leaks
//! between sibling sequence items). Object identity comes from the `Rc`s in [`YamlValue`]: an
//! object seen twice is emitted as `&aN` on the first occurrence and `*aN` afterwards.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use crate::jsonc::{js_number_to_string, js_quote};
use crate::text_merge::js_whitespace;
use crate::yaml::{iso_string, YamlValue};

const LINE_WIDTH: i64 = 80;
const MIN_CONTENT_WIDTH: i64 = 20;
const DOUBLE_QUOTED_MIN_MULTI_LINE_LENGTH: usize = 40;

const NL: u16 = 10;
const TAB: u16 = 9;
const SP: u16 = 32;
const BSL: u16 = 92;
const DQ: u16 = 34;
const SQ: u16 = 39;

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// `buildFrontmatter(data)`.
pub fn build_frontmatter(data: &YamlValue) -> Vec<u16> {
    let mut doc = stringify_document(data);
    while doc
        .last()
        .is_some_and(|c| char::from_u32(u32::from(*c)).is_some_and(js_whitespace))
    {
        doc.pop();
    }
    let mut out = u("---\n");
    out.extend(doc);
    out.extend(u("\n---\n"));
    out
}

/// `buildFrontmatter(data)` as a Rust string (lone surrogates become U+FFFD).
pub fn build_frontmatter_string(data: &YamlValue) -> String {
    String::from_utf16_lossy(&build_frontmatter(data))
}

/// `new Document(value).toString()` = `stringify(value)`.
pub fn stringify_document(data: &YamlValue) -> Vec<u16> {
    let mut b = Builder::default();
    let root = b.create(data);
    let mut ctx = Ctx::default();
    let mut s = stringify(&root, &mut ctx, &b.anchors);
    s.push(NL);
    s
}

// ---------------------------------------------------------------------------------------------
// createNode
// ---------------------------------------------------------------------------------------------

enum Kind {
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u16>),
    Seq(Vec<SNode>),
    Map(Vec<(Vec<u16>, SNode)>),
    Alias(usize),
}

struct SNode {
    /// Index into `Builder::anchors` (object occurrences only).
    r: Option<usize>,
    kind: Kind,
}

impl SNode {
    fn is_scalar(&self) -> bool {
        matches!(
            self.kind,
            Kind::Null | Kind::Bool(_) | Kind::Num(_) | Kind::Str(_)
        )
    }
    fn collection_len(&self) -> Option<usize> {
        match &self.kind {
            Kind::Seq(a) => Some(a.len()),
            Kind::Map(m) => Some(m.len()),
            _ => None,
        }
    }
}

#[derive(Default)]
struct Builder {
    refs: HashMap<*const (), usize>,
    /// Anchor number (`aN`) per object occurrence, assigned when a duplicate is found.
    anchors: Vec<Option<usize>>,
    next_anchor: usize,
}

impl Builder {
    fn identity(v: &YamlValue) -> Option<*const ()> {
        match v {
            YamlValue::Date(t) => Some(Rc::as_ptr(t).cast()),
            YamlValue::Binary(b) => Some(Rc::as_ptr(b).cast()),
            YamlValue::Seq(a) => Some(Rc::as_ptr(a).cast()),
            YamlValue::Map(m) => Some(Rc::as_ptr(m).cast()),
            _ => None,
        }
    }

    fn create(&mut self, v: &YamlValue) -> SNode {
        let mut r = None;
        if let Some(p) = Self::identity(v) {
            if let Some(&i) = self.refs.get(&p) {
                if self.anchors[i].is_none() {
                    self.next_anchor += 1;
                    self.anchors[i] = Some(self.next_anchor);
                }
                return SNode {
                    r: None,
                    kind: Kind::Alias(i),
                };
            }
            self.anchors.push(None);
            r = Some(self.anchors.len() - 1);
            self.refs.insert(p, self.anchors.len() - 1);
        }
        let kind = match v {
            YamlValue::Null => Kind::Null,
            YamlValue::Bool(b) => Kind::Bool(*b),
            YamlValue::Number(n) => Kind::Num(*n),
            YamlValue::String(s) => Kind::Str(s.clone()),
            // `Date.prototype.toJSON` (Invalid Date → null).
            YamlValue::Date(t) => iso_string(**t).map_or(Kind::Null, |s| Kind::Str(u(&s))),
            // `Buffer.prototype.toJSON`.
            YamlValue::Binary(b) => Kind::Map(vec![
                (
                    u("type"),
                    SNode {
                        r: None,
                        kind: Kind::Str(u("Buffer")),
                    },
                ),
                (
                    u("data"),
                    SNode {
                        r: None,
                        kind: Kind::Seq(
                            b.iter()
                                .map(|x| SNode {
                                    r: None,
                                    kind: Kind::Num(f64::from(*x)),
                                })
                                .collect(),
                        ),
                    },
                ),
            ]),
            YamlValue::Seq(a) => Kind::Seq(a.iter().map(|x| self.create(x)).collect()),
            YamlValue::Map(m) => {
                Kind::Map(m.iter().map(|(k, x)| (k.clone(), self.create(x))).collect())
            }
        };
        SNode { r, kind }
    }
}

// ---------------------------------------------------------------------------------------------
// stringify
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Default)]
struct Ctx {
    indent: Vec<u16>,
    implicit_key: bool,
    all_null_values: bool,
    indent_at_start: Option<i64>,
    force_block_indent: bool,
}

fn anchor_name(n: usize) -> Vec<u16> {
    u(&format!("a{n}"))
}

fn stringify(n: &SNode, ctx: &mut Ctx, anchors: &[Option<usize>]) -> Vec<u16> {
    if let Kind::Alias(i) = n.kind {
        let mut s = vec![u16::from(b'*')];
        s.extend(anchor_name(anchors[i].expect("alias without anchor")));
        if ctx.implicit_key {
            s.push(SP);
        }
        return s;
    }
    let props = match n.r.and_then(|i| anchors[i]) {
        Some(a) => {
            let mut p = vec![u16::from(b'&')];
            p.extend(anchor_name(a));
            p
        }
        None => Vec::new(),
    };
    if !props.is_empty() {
        ctx.indent_at_start = Some(ctx.indent_at_start.unwrap_or(0) + props.len() as i64 + 1);
    }
    let s = match &n.kind {
        Kind::Null => u("null"),
        Kind::Bool(b) => u(if *b { "true" } else { "false" }),
        Kind::Num(x) => u(&stringify_number(*x)),
        Kind::Str(s) => {
            // The `str` tag stringifies with a copy of the context (`actualString: true`).
            let mut c = ctx.clone();
            stringify_string(s, &mut c)
        }
        Kind::Seq(items) => stringify_seq(items, ctx, anchors),
        Kind::Map(pairs) => stringify_map(pairs, ctx, anchors),
        Kind::Alias(_) => unreachable!(),
    };
    if props.is_empty() {
        return s;
    }
    let mut out = props;
    if n.is_scalar() || s.first() == Some(&u16::from(b'{')) || s.first() == Some(&u16::from(b'[')) {
        out.push(SP);
    } else {
        out.push(NL);
        out.extend(&ctx.indent);
    }
    out.extend(s);
    out
}

fn stringify_number(x: f64) -> String {
    if x.is_nan() {
        ".nan".into()
    } else if x.is_infinite() {
        if x < 0.0 { "-.inf" } else { ".inf" }.into()
    } else if x == 0.0 && x.is_sign_negative() {
        "-0".into()
    } else {
        js_number_to_string(x)
    }
}

fn join_block(lines: Vec<Vec<u16>>, indent: &[u16], empty: &str) -> Vec<u16> {
    let mut it = lines.into_iter();
    let Some(mut s) = it.next() else {
        return u(empty);
    };
    for line in it {
        s.push(NL);
        if !line.is_empty() {
            s.extend(indent);
            s.extend(line);
        }
    }
    s
}

fn stringify_seq(items: &[SNode], ctx: &Ctx, anchors: &[Option<usize>]) -> Vec<u16> {
    let mut item_ctx = ctx.clone();
    item_ctx.indent.extend([SP, SP]);
    let mut lines = Vec::new();
    for item in items {
        let mut line = u("- ");
        line.extend(stringify(item, &mut item_ctx, anchors));
        lines.push(line);
    }
    join_block(lines, &ctx.indent, "[]")
}

fn stringify_map(pairs: &[(Vec<u16>, SNode)], ctx: &Ctx, anchors: &[Option<usize>]) -> Vec<u16> {
    // `hasAllNullValues(false)` is only true for an empty map (values are always nodes).
    let item_ctx = ctx.clone();
    let lines = pairs
        .iter()
        .map(|(k, v)| stringify_pair(k, v, &item_ctx, anchors))
        .collect();
    join_block(lines, &ctx.indent, "{}")
}

fn stringify_pair(key: &[u16], value: &SNode, parent: &Ctx, anchors: &[Option<usize>]) -> Vec<u16> {
    let mut explicit_key = false;
    let mut ctx = parent.clone();
    ctx.all_null_values = false;
    ctx.implicit_key = !parent.all_null_values;
    ctx.indent.extend([SP, SP]);
    let mut key_ctx = ctx.clone();
    let mut s = stringify_string(key, &mut key_ctx);
    if s.len() > 1024 {
        explicit_key = true;
    }
    if explicit_key {
        let mut e = u("? ");
        e.extend(s);
        e.push(NL);
        e.extend(&parent.indent);
        e.push(u16::from(b':'));
        s = e;
    } else {
        s.push(u16::from(b':'));
    }
    ctx.implicit_key = false;
    if !explicit_key && value.is_scalar() {
        ctx.indent_at_start = Some(s.len() as i64 + 1);
    }
    let vs = stringify(value, &mut ctx, anchors);
    let mut ws = vec![SP];
    if let (false, Some(len)) = (explicit_key, value.collection_len()) {
        let nl0 = vs.iter().position(|c| *c == NL);
        let flow = len == 0;
        if nl0.is_some() || !flow {
            let mut has_props_line = false;
            if let Some(nl0) = nl0 {
                if vs[0] == u16::from(b'&') || vs[0] == u16::from(b'!') {
                    let sp0 = vs.iter().position(|c| *c == SP);
                    if sp0.is_none_or(|sp0| nl0 < sp0) {
                        has_props_line = true;
                    }
                }
            }
            if !has_props_line {
                ws = vec![NL];
                ws.extend(&ctx.indent);
            }
        }
    } else if vs.is_empty() || vs[0] == NL {
        ws.clear();
    }
    s.extend(ws);
    s.extend(vs);
    s
}

// ---------------------------------------------------------------------------------------------
// stringifyString
// ---------------------------------------------------------------------------------------------

fn is_ws_nl(c: u16) -> bool {
    c == NL || c == TAB || c == SP
}

fn contains(s: &[u16], c: u16) -> bool {
    s.contains(&c)
}

/// `/^(%|---|\.\.\.)/m`.
fn contains_document_marker(s: &[u16]) -> bool {
    let at = |i: usize| {
        let r = &s[i..];
        r.first() == Some(&u16::from(b'%')) || r.starts_with(&u("---")) || r.starts_with(&u("..."))
    };
    if at(0) {
        return true;
    }
    (0..s.len()).any(|i| matches!(s[i], 10 | 13 | 0x2028 | 0x2029) && at(i + 1))
}

/// `/[\x00-\x08\x0b-\x1f\x7f-\x9f\u{D800}-\u{DFFF}]/u` (lone surrogates only).
fn needs_double_quotes(s: &[u16]) -> bool {
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        match c {
            0..=8 | 0x0b..=0x1f | 0x7f..=0x9f => return true,
            0xd800..=0xdbff if s.get(i + 1).is_some_and(|d| (0xdc00..=0xdfff).contains(d)) => {
                i += 1;
            }
            0xd800..=0xdfff => return true,
            _ => {}
        }
        i += 1;
    }
    false
}

fn fold_options_indent_at_start(ctx: &Ctx) -> Option<i64> {
    ctx.indent_at_start
}

fn stringify_string(value: &[u16], ctx: &mut Ctx) -> Vec<u16> {
    if needs_double_quotes(value) {
        double_quoted(value, ctx)
    } else {
        plain_string(value, ctx)
    }
}

fn line_length_over_limit(s: &[u16], indent_len: i64) -> bool {
    let limit = LINE_WIDTH - indent_len;
    let len = s.len() as i64;
    if len <= limit {
        return false;
    }
    let mut start = 0i64;
    for (i, c) in s.iter().enumerate() {
        let i = i as i64;
        if *c == NL {
            if i - start > limit {
                return true;
            }
            start = i + 1;
            if len - start <= limit {
                return false;
            }
        }
    }
    true
}

fn indent_or_marker(ctx: &Ctx, value: &[u16], force: bool) -> Vec<u16> {
    if !ctx.indent.is_empty() {
        ctx.indent.clone()
    } else if force || contains_document_marker(value) {
        vec![SP, SP]
    } else {
        Vec::new()
    }
}

fn double_quoted(value: &[u16], ctx: &Ctx) -> Vec<u16> {
    let mut js = String::new();
    js_quote(value, &mut js);
    let json = u(&js);
    let implicit = ctx.implicit_key;
    let indent = indent_or_marker(ctx, value, false);
    let g = |i: usize| json.get(i).copied();
    let mut out: Vec<u16> = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < json.len() {
        let mut ch = json[i];
        if ch == SP && g(i + 1) == Some(BSL) && g(i + 2) == Some(u16::from(b'n')) {
            out.extend(&json[start..i]);
            out.extend([BSL, SP]);
            i += 1;
            start = i;
            ch = BSL;
        }
        if ch == BSL {
            match g(i + 1).map(|c| c as u8 as char) {
                Some('u') if g(i + 1) == Some(u16::from(b'u')) => {
                    out.extend(&json[start..i]);
                    let code = String::from_utf16_lossy(&json[i + 2..i + 6]);
                    let rep = match code.as_str() {
                        "0000" => "\\0".to_string(),
                        "0007" => "\\a".to_string(),
                        "000b" => "\\v".to_string(),
                        "001b" => "\\e".to_string(),
                        "0085" => "\\N".to_string(),
                        "00a0" => "\\_".to_string(),
                        "2028" => "\\L".to_string(),
                        "2029" => "\\P".to_string(),
                        c if c.starts_with("00") => format!("\\x{}", &c[2..]),
                        _ => String::from_utf16_lossy(&json[i..i + 6]),
                    };
                    out.extend(u(&rep));
                    i += 5;
                    start = i + 1;
                }
                Some('n') if g(i + 1) == Some(u16::from(b'n')) => {
                    if implicit
                        || g(i + 2) == Some(DQ)
                        || json.len() < DOUBLE_QUOTED_MIN_MULTI_LINE_LENGTH
                    {
                        i += 1;
                    } else {
                        out.extend(&json[start..i]);
                        out.extend([NL, NL]);
                        while g(i + 2) == Some(BSL)
                            && g(i + 3) == Some(u16::from(b'n'))
                            && g(i + 4) != Some(DQ)
                        {
                            out.push(NL);
                            i += 2;
                        }
                        out.extend(&indent);
                        if g(i + 2) == Some(SP) {
                            out.push(BSL);
                        }
                        i += 1;
                        start = i + 1;
                    }
                }
                _ => i += 1,
            }
        }
        i += 1;
    }
    let s = if start > 0 {
        out.extend(&json[start.min(json.len())..]);
        out
    } else {
        json
    };
    if implicit {
        s
    } else {
        fold_flow_lines(&s, &indent, Mode::Quoted, fold_options_indent_at_start(ctx)).0
    }
}

fn single_quoted(value: &[u16], ctx: &Ctx) -> Vec<u16> {
    let ws_nl = value.windows(2).any(|w| {
        ((w[0] == SP || w[0] == TAB) && w[1] == NL) || (w[0] == NL && (w[1] == SP || w[1] == TAB))
    });
    if (ctx.implicit_key && contains(value, NL)) || ws_nl {
        return double_quoted(value, ctx);
    }
    let indent = indent_or_marker(ctx, value, false);
    let mut res = vec![SQ];
    let mut i = 0;
    while i < value.len() {
        let c = value[i];
        if c == SQ {
            res.extend([SQ, SQ]);
        } else if c == NL {
            while i < value.len() && value[i] == NL {
                res.push(NL);
                i += 1;
            }
            res.push(NL);
            res.extend(&indent);
            continue;
        } else {
            res.push(c);
        }
        i += 1;
    }
    res.push(SQ);
    if ctx.implicit_key {
        res
    } else {
        fold_flow_lines(&res, &indent, Mode::Flow, fold_options_indent_at_start(ctx)).0
    }
}

fn quoted_string(value: &[u16], ctx: &Ctx) -> Vec<u16> {
    let has_double = contains(value, DQ);
    let has_single = contains(value, SQ);
    if has_double && !has_single {
        single_quoted(value, ctx)
    } else {
        double_quoted(value, ctx)
    }
}

/// `s.replace(/\n+/g, `$&${indent}`)`.
fn indent_newline_runs(s: &[u16], indent: &[u16]) -> Vec<u16> {
    let mut out = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if s[i] == NL {
            while i < s.len() && s[i] == NL {
                out.push(NL);
                i += 1;
            }
            out.extend(indent);
        } else {
            out.push(s[i]);
            i += 1;
        }
    }
    out
}

fn is_line_terminator(c: u16) -> bool {
    matches!(c, 10 | 13 | 0x2028 | 0x2029)
}

/// `.replace(/(?:^|\n)([\t ].*)(?:([\n\t ]*)\n(?![\n\t ]))?/g, '$1$2')`.
fn unfold_more_indented(v: &[u16]) -> Vec<u16> {
    let ts = |c: u16| c == TAB || c == SP;
    let mut out = Vec::with_capacity(v.len());
    let mut last = 0;
    let mut p = 0;
    while p < v.len() {
        let g1 = if p == 0 && ts(v[0]) {
            Some(0)
        } else if v[p] == NL && v.get(p + 1).is_some_and(|c| ts(*c)) {
            Some(p + 1)
        } else {
            None
        };
        let Some(g1s) = g1 else {
            p += 1;
            continue;
        };
        let mut g1e = g1s + 1;
        while g1e < v.len() && !is_line_terminator(v[g1e]) {
            g1e += 1;
        }
        let mut r = g1e;
        while r < v.len() && is_ws_nl(v[r]) {
            r += 1;
        }
        let (g2, mend) = if r > g1e && v[r - 1] == NL {
            (&v[g1e..r - 1], r)
        } else {
            (&v[g1e..g1e], g1e)
        };
        out.extend(&v[last..p]);
        out.extend(&v[g1s..g1e]);
        out.extend(g2);
        last = mend;
        p = mend;
    }
    out.extend(&v[last..]);
    out
}

fn block_string(value: &[u16], ctx: &Ctx) -> Vec<u16> {
    // `/\n[\t ]+$/`
    {
        let mut j = value.len();
        while j > 0 && (value[j - 1] == TAB || value[j - 1] == SP) {
            j -= 1;
        }
        if j < value.len() && j > 0 && value[j - 1] == NL {
            return quoted_string(value, ctx);
        }
    }
    let indent = indent_or_marker(ctx, value, ctx.force_block_indent);
    let literal = !line_length_over_limit(value, indent.len() as i64);
    if value.is_empty() {
        return u(if literal { "|\n" } else { ">\n" });
    }
    let mut end_start = value.len();
    while end_start > 0 && is_ws_nl(value[end_start - 1]) {
        end_start -= 1;
    }
    let mut value: Vec<u16> = value.to_vec();
    let mut end: Vec<u16> = value[end_start..].to_vec();
    let chomp = match end.iter().position(|c| *c == NL) {
        None => "-",
        Some(p) if value == end || p != end.len() - 1 => "+",
        Some(_) => "",
    };
    if !end.is_empty() {
        value.truncate(value.len() - end.len());
        if end.last() == Some(&NL) {
            end.pop();
        }
        // `end.replace(/(^|(?<!\n))\n+(?!\n|$)/g, `$&${indent}`)`
        let mut e = Vec::new();
        let mut i = 0;
        while i < end.len() {
            if end[i] == NL {
                while i < end.len() && end[i] == NL {
                    e.push(NL);
                    i += 1;
                }
                if i < end.len() {
                    e.extend(&indent);
                }
            } else {
                e.push(end[i]);
                i += 1;
            }
        }
        end = e;
    }
    let mut start_with_space = false;
    let mut start_nl: i64 = -1;
    for (i, c) in value.iter().enumerate() {
        match *c {
            SP => start_with_space = true,
            NL => start_nl = i as i64,
            _ => break,
        }
    }
    let mut start: Vec<u16> = value[..(start_nl + 1) as usize].to_vec();
    if !start.is_empty() {
        value.drain(..start.len());
        start = indent_newline_runs(&start, &indent);
    }
    let indent_size = if indent.is_empty() { "1" } else { "2" };
    let header = format!("{}{chomp}", if start_with_space { indent_size } else { "" });
    if !literal {
        let mut doubled = Vec::with_capacity(value.len());
        let mut i = 0;
        while i < value.len() {
            if value[i] == NL {
                doubled.push(NL);
                while i < value.len() && value[i] == NL {
                    doubled.push(NL);
                    i += 1;
                }
            } else {
                doubled.push(value[i]);
                i += 1;
            }
        }
        let folded = indent_newline_runs(&unfold_more_indented(&doubled), &indent);
        let mut text = start.clone();
        text.extend(folded);
        text.extend(&end);
        let (body, overflow) =
            fold_flow_lines(&text, &indent, Mode::Block, Some(ctx.indent.len() as i64));
        if !overflow {
            let mut out = u(&format!(">{header}\n"));
            out.extend(&indent);
            out.extend(body);
            return out;
        }
    }
    let value = indent_newline_runs(&value, &indent);
    let mut out = u(&format!("|{header}\n"));
    out.extend(&indent);
    out.extend(start);
    out.extend(value);
    out.extend(end);
    out
}

fn plain_test_regex(v: &[u16]) -> bool {
    let first_set = u("\n\t ,[]{}#&*!|>'\"%@`");
    let qd = |c: u16| c == u16::from(b'?') || c == u16::from(b'-');
    if v.first().is_some_and(|c| first_set.contains(c)) {
        return true;
    }
    if v.len() == 1 && qd(v[0]) {
        return true;
    }
    if v.len() >= 2 && qd(v[0]) && (v[1] == SP || v[1] == TAB) {
        return true;
    }
    for w in v.windows(2) {
        let (a, b) = (w[0], w[1]);
        if (a == NL || a == u16::from(b':')) && (b == SP || b == TAB) {
            return true;
        }
        if (a == SP || a == TAB) && b == NL {
            return true;
        }
        if is_ws_nl(a) && b == u16::from(b'#') {
            return true;
        }
    }
    v.last()
        .is_some_and(|c| is_ws_nl(*c) || *c == u16::from(b':'))
}

/// Core schema tests (`bool`, `int` ×3, `float` ×3, `null`) on a plain scalar.
fn resolves_as_other_type(s: &[u16]) -> bool {
    let Ok(s) = String::from_utf16(s) else {
        return false;
    };
    let b = s.as_bytes();
    let digits = |x: &[u8]| !x.is_empty() && x.iter().all(u8::is_ascii_digit);
    let sign = |x: &[u8]| -> usize { usize::from(matches!(x.first(), Some(b'+' | b'-'))) };
    // bool
    if matches!(
        s.as_str(),
        "true" | "True" | "TRUE" | "false" | "False" | "FALSE"
    ) {
        return true;
    }
    // null
    if matches!(s.as_str(), "" | "~" | "null" | "Null" | "NULL") {
        return true;
    }
    // intOct / intHex
    if let Some(r) = s.strip_prefix("0o") {
        if !r.is_empty() && r.bytes().all(|c| (b'0'..=b'7').contains(&c)) {
            return true;
        }
    }
    if let Some(r) = s.strip_prefix("0x") {
        if !r.is_empty() && r.bytes().all(|c| c.is_ascii_hexdigit()) {
            return true;
        }
    }
    // int
    if digits(&b[sign(b)..]) {
        return true;
    }
    // floatNaN
    let r = &s[sign(b)..];
    if matches!(r, ".inf" | ".Inf" | ".INF") || matches!(s.as_str(), ".nan" | ".NaN" | ".NAN") {
        return true;
    }
    // mantissa: \.[0-9]+ | [0-9]+(\.[0-9]*)?   (floatExp)   /  \.[0-9]+ | [0-9]+\.[0-9]*  (float)
    let m = &b[sign(b)..];
    let mantissa_end = |m: &[u8], need_dot: bool| -> Option<usize> {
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
    };
    if mantissa_end(m, true) == Some(m.len()) {
        return true;
    }
    // floatExp: greedy mantissa then [eE][-+]?[0-9]+$ (mantissa can't absorb 'e').
    if let Some(e) = mantissa_end(m, false) {
        let rest = &m[e..];
        if matches!(rest.first(), Some(b'e' | b'E')) && digits(&rest[1 + sign(&rest[1..])..]) {
            return true;
        }
    }
    false
}

fn plain_string(value: &[u16], ctx: &mut Ctx) -> Vec<u16> {
    let implicit = ctx.implicit_key;
    let has_nl = contains(value, NL);
    if implicit && has_nl {
        return quoted_string(value, ctx);
    }
    if plain_test_regex(value) {
        return if implicit || !has_nl {
            quoted_string(value, ctx)
        } else {
            block_string(value, ctx)
        };
    }
    if !implicit && has_nl {
        return block_string(value, ctx);
    }
    if contains_document_marker(value) {
        if ctx.indent.is_empty() {
            ctx.force_block_indent = true;
            return block_string(value, ctx);
        } else if implicit && ctx.indent == [SP, SP] {
            return quoted_string(value, ctx);
        }
    }
    if resolves_as_other_type(value) {
        return quoted_string(value, ctx);
    }
    if implicit {
        value.to_vec()
    } else {
        fold_flow_lines(
            value,
            &ctx.indent,
            Mode::Flow,
            fold_options_indent_at_start(ctx),
        )
        .0
    }
}

// ---------------------------------------------------------------------------------------------
// foldFlowLines
// ---------------------------------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Flow,
    Block,
    Quoted,
}

/// JavaScript `String.prototype.slice(a, b)`.
fn js_slice(t: &[u16], a: i64, b: i64) -> &[u16] {
    let len = t.len() as i64;
    let norm = |x: i64| if x < 0 { (len + x).max(0) } else { x.min(len) };
    let (a, b) = (norm(a), norm(b));
    if a >= b {
        &[]
    } else {
        &t[a as usize..b as usize]
    }
}

/// Returns the folded text and whether `onOverflow` fired.
fn fold_flow_lines(
    text: &[u16],
    indent: &[u16],
    mode: Mode,
    indent_at_start: Option<i64>,
) -> (Vec<u16>, bool) {
    let at = |i: i64| -> Option<u16> {
        if i < 0 {
            None
        } else {
            text.get(i as usize).copied()
        }
    };
    let ind = indent.len() as i64;
    let end_step = (1 + MIN_CONTENT_WIDTH).max(1 + LINE_WIDTH - ind);
    if (text.len() as i64) <= end_step {
        return (text.to_vec(), false);
    }
    let mut folds: Vec<i64> = Vec::new();
    let mut escaped: HashSet<i64> = HashSet::new();
    let mut end = LINE_WIDTH - ind;
    if let Some(ias) = indent_at_start {
        if ias > LINE_WIDTH - 2.max(MIN_CONTENT_WIDTH) {
            folds.push(0);
        } else {
            end = LINE_WIDTH - ias;
        }
    }
    let mut split: Option<i64> = None;
    let mut prev: Option<u16> = None;
    let mut overflow = false;
    let mut i: i64 = -1;
    let mut esc_start: i64 = -1;
    let mut esc_end: i64 = -1;
    if mode == Mode::Block {
        i = consume_more_indented_lines(text, i, ind);
        if i != -1 {
            end = i + end_step;
        }
    }
    loop {
        i += 1;
        let Some(c0) = at(i) else { break };
        let mut ch = Some(c0);
        if mode == Mode::Quoted && c0 == BSL {
            esc_start = i;
            match at(i + 1) {
                Some(120) => i += 3,
                Some(117) => i += 5,
                Some(85) => i += 9,
                _ => i += 1,
            }
            esc_end = i;
        }
        if c0 == NL {
            if mode == Mode::Block {
                i = consume_more_indented_lines(text, i, ind);
            }
            end = i + ind + end_step;
            split = None;
        } else {
            if c0 == SP
                && prev.is_some_and(|p| p != SP && p != NL && p != TAB)
                && at(i + 1).is_some_and(|n| n != SP && n != NL && n != TAB)
            {
                split = Some(i);
            }
            if i >= end {
                if let Some(s) = split.filter(|s| *s != 0) {
                    folds.push(s);
                    end = s + end_step;
                    split = None;
                } else if mode == Mode::Quoted {
                    while prev == Some(SP) || prev == Some(TAB) {
                        prev = ch;
                        i += 1;
                        ch = at(i);
                        overflow = true;
                    }
                    let j = if i > esc_end + 1 {
                        i - 2
                    } else {
                        esc_start - 1
                    };
                    if escaped.contains(&j) {
                        return (text.to_vec(), false);
                    }
                    folds.push(j);
                    escaped.insert(j);
                    end = j + end_step;
                    split = None;
                } else {
                    overflow = true;
                }
            }
        }
        prev = ch;
    }
    if folds.is_empty() {
        return (text.to_vec(), overflow);
    }
    let len = text.len() as i64;
    let mut res: Vec<u16> = js_slice(text, 0, folds[0]).to_vec();
    for (k, &fold) in folds.iter().enumerate() {
        let e = match folds.get(k + 1) {
            Some(&x) if x != 0 => x,
            _ => len,
        };
        if fold == 0 {
            res = indent.to_vec();
            res.insert(0, NL);
            res.extend(js_slice(text, 0, e));
        } else {
            if mode == Mode::Quoted && escaped.contains(&fold) {
                match at(fold) {
                    Some(c) => res.push(c),
                    None => res.extend(u("undefined")),
                }
                res.push(BSL);
            }
            res.push(NL);
            res.extend(indent);
            res.extend(js_slice(text, fold + 1, e));
        }
    }
    (res, overflow)
}

fn consume_more_indented_lines(text: &[u16], mut i: i64, indent: i64) -> i64 {
    let at = |i: i64| -> Option<u16> {
        if i < 0 {
            None
        } else {
            text.get(i as usize).copied()
        }
    };
    let mut end = i;
    let mut start = i + 1;
    let mut ch = at(start);
    while ch == Some(SP) || ch == Some(TAB) {
        if i < start + indent {
            i += 1;
            ch = at(i);
        } else {
            loop {
                i += 1;
                ch = at(i);
                if !(ch.is_some() && ch != Some(NL)) {
                    break;
                }
            }
            end = i;
            start = i + 1;
            ch = at(start);
        }
    }
    end
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(entries: Vec<(&str, YamlValue)>) -> YamlValue {
        YamlValue::Map(Rc::new(
            entries.into_iter().map(|(k, v)| (u(k), v)).collect(),
        ))
    }
    fn s(x: &str) -> YamlValue {
        YamlValue::String(u(x))
    }

    #[test]
    fn basic() {
        let tags = YamlValue::Seq(Rc::new(vec![s("a"), s("true"), YamlValue::Number(1.5)]));
        let v = map(vec![
            ("name", s("x")),
            ("n", YamlValue::Null),
            ("tags", tags.clone()),
            ("again", tags),
            ("empty", YamlValue::Map(Rc::new(vec![]))),
            ("multi", s("line one\nline two\n")),
        ]);
        assert_eq!(
            build_frontmatter_string(&v),
            "---\nname: x\nn: null\ntags: &a1\n  - a\n  - \"true\"\n  - 1.5\nagain: *a1\nempty: {}\nmulti: |\n  line one\n  line two\n---\n"
        );
    }

    #[test]
    fn empty() {
        assert_eq!(build_frontmatter_string(&map(vec![])), "---\n{}\n---\n");
    }
}
