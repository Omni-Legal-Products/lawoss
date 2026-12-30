//! Port of the `jsonc-parser@3.3.1` write path (MIT, Microsoft): `modify` (= `setProperty` with
//! `withFormatting` → `format`), `applyEdits`, and the `parseTree`/`findNodeAtLocation` they use.
//! Parity with the TypeScript library is checked by `lawoss/rust/parity/jsonc-edit.ts`.
//!
//! All offsets are UTF-16 code units and follow JavaScript `substring`/`charAt` semantics
//! (clamping, swapped bounds, `charAt` out of range is `''`, which `isEOL` treats as a line end).
//! Errors carry the exact message the TypeScript library throws.

use crate::jsonc::{
    js_quote, json_stringify, visit, JsValue, NestingTooDeep, ParseErrorCode, ParseOptions,
    ScanError, Scanner, Tok, Visitor,
};

/// One text edit (`Edit` of jsonc-parser). Offsets may be negative on malformed documents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Edit {
    pub offset: i64,
    pub length: i64,
    pub content: Vec<u16>,
}

/// `FormattingOptions` of jsonc-parser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormattingOptions {
    pub tab_size: u32,
    pub insert_spaces: bool,
    pub eol: Option<Vec<u16>>,
    pub insert_final_newline: bool,
    pub keep_lines: bool,
}

impl FormattingOptions {
    /// `{ insertSpaces: true, tabSize: 2, eol: "\n" }` used by `apps/server/src/jsonc.ts`.
    pub fn server() -> Self {
        Self {
            tab_size: 2,
            insert_spaces: true,
            eol: Some(vec![10]),
            insert_final_newline: false,
            keep_lines: false,
        }
    }
}

/// A path segment (`string | number`).
#[derive(Debug, Clone, PartialEq)]
pub enum Segment {
    Key(Vec<u16>),
    Index(i64),
}

impl Segment {
    pub fn key(k: &str) -> Self {
        Segment::Key(k.encode_utf16().collect())
    }
}

/// Error thrown by `modify`/`applyEdits` (exact JS message) or nesting overflow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditError {
    Thrown(String),
    NestingTooDeep,
}

impl From<NestingTooDeep> for EditError {
    fn from(_: NestingTooDeep) -> Self {
        EditError::NestingTooDeep
    }
}

fn thrown(m: &str) -> EditError {
    EditError::Thrown(m.to_owned())
}

const TYPE_ERROR_OFFSET: &str = "Cannot read properties of undefined (reading 'offset')";

// ---------------------------------------------------------------------------------------------
// JS string helpers
// ---------------------------------------------------------------------------------------------

/// `String.prototype.substring(a, b)`.
pub(crate) fn substring(t: &[u16], a: i64, b: i64) -> &[u16] {
    let len = t.len() as i64;
    let (a, b) = (a.clamp(0, len), b.clamp(0, len));
    let (a, b) = if a > b { (b, a) } else { (a, b) };
    &t[a as usize..b as usize]
}

fn char_at(t: &[u16], i: i64) -> Option<u16> {
    if i < 0 {
        None
    } else {
        t.get(i as usize).copied()
    }
}

/// `isEOL(text, offset)`: `'\r\n'.indexOf(text.charAt(offset)) !== -1` (true out of range).
fn is_eol(t: &[u16], i: i64) -> bool {
    matches!(char_at(t, i), None | Some(10 | 13))
}

fn repeat(s: &[u16], n: i64) -> Vec<u16> {
    let mut out = Vec::new();
    for _ in 0..n.max(0) {
        out.extend_from_slice(s);
    }
    out
}

/// `applyEdit(text, edit)`.
pub fn apply_edit(text: &[u16], e: &Edit) -> Vec<u16> {
    let len = text.len() as i64;
    let mut out = substring(text, 0, e.offset).to_vec();
    out.extend_from_slice(&e.content);
    out.extend_from_slice(substring(text, e.offset + e.length, len));
    out
}

/// `applyEdits(text, edits)`.
pub fn apply_edits(text: &[u16], edits: &[Edit]) -> Result<Vec<u16>, EditError> {
    let mut sorted: Vec<&Edit> = edits.iter().collect();
    sorted.sort_by(|a, b| a.offset.cmp(&b.offset).then(a.length.cmp(&b.length)));
    let mut text = text.to_vec();
    let mut last_modified = text.len() as i64;
    for e in sorted.iter().rev() {
        if e.offset + e.length <= last_modified {
            text = apply_edit(&text, e);
        } else {
            return Err(thrown("Overlapping edit"));
        }
        last_modified = e.offset;
    }
    Ok(text)
}

// ---------------------------------------------------------------------------------------------
// parseTree / findNodeAtLocation
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Object,
    Array,
    Property,
    String,
    Number,
    Boolean,
    Null,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Object => "object",
            Kind::Array => "array",
            Kind::Property => "property",
            Kind::String => "string",
            Kind::Number => "number",
            Kind::Boolean => "boolean",
            Kind::Null => "null",
        }
    }
}

#[derive(Debug, Clone)]
struct Node {
    kind: Kind,
    offset: i64,
    length: i64,
    parent: Option<usize>,
    children: Vec<usize>,
    value: Option<Vec<u16>>,
}

struct Tree {
    nodes: Vec<Node>,
    cur: usize,
}

impl Tree {
    fn push(&mut self, kind: Kind, offset: usize, length: i64, value: Option<Vec<u16>>) -> usize {
        let id = self.nodes.len();
        self.nodes.push(Node {
            kind,
            offset: offset as i64,
            length,
            parent: Some(self.cur),
            children: Vec::new(),
            value,
        });
        self.nodes[self.cur].children.push(id);
        id
    }
    fn ensure_property_complete(&mut self, end: i64) {
        if self.nodes[self.cur].kind == Kind::Property {
            self.nodes[self.cur].length = end - self.nodes[self.cur].offset;
            self.cur = self.nodes[self.cur].parent.expect("property parent");
        }
    }
    fn close(&mut self, offset: usize, length: usize) {
        let end = (offset + length) as i64;
        self.nodes[self.cur].length = end - self.nodes[self.cur].offset;
        self.cur = self.nodes[self.cur].parent.expect("container parent");
        self.ensure_property_complete(end);
    }
}

impl Visitor for Tree {
    fn object_begin(&mut self, offset: usize, _: usize) {
        self.cur = self.push(Kind::Object, offset, -1, None);
    }
    fn object_property(&mut self, name: Vec<u16>, offset: usize, length: usize) {
        self.cur = self.push(Kind::Property, offset, -1, None);
        self.push(Kind::String, offset, length as i64, Some(name));
    }
    fn object_end(&mut self, offset: usize, length: usize) {
        self.ensure_property_complete((offset + length) as i64);
        self.close(offset, length);
    }
    fn array_begin(&mut self, offset: usize, _: usize) {
        self.cur = self.push(Kind::Array, offset, -1, None);
    }
    fn array_end(&mut self, offset: usize, length: usize) {
        self.close(offset, length);
    }
    fn literal(&mut self, value: JsValue, offset: usize, length: usize) {
        let (kind, v) = match value {
            JsValue::String(s) => (Kind::String, Some(s)),
            JsValue::Number(_) => (Kind::Number, None),
            JsValue::Bool(_) => (Kind::Boolean, None),
            _ => (Kind::Null, None),
        };
        self.push(kind, offset, length as i64, v);
        self.ensure_property_complete((offset + length) as i64);
    }
    fn separator(&mut self, sep: u16, offset: usize, _: usize) {
        if self.nodes[self.cur].kind == Kind::Property && sep == 44 {
            self.ensure_property_complete(offset as i64);
        }
    }
    fn error(&mut self, _: ParseErrorCode, _: usize, _: usize) {}
}

fn parse_tree(text: &[u16]) -> Result<(Tree, Option<usize>), NestingTooDeep> {
    let tree = Tree {
        nodes: vec![Node {
            kind: Kind::Array,
            offset: -1,
            length: -1,
            parent: None,
            children: Vec::new(),
            value: None,
        }],
        cur: 0,
    };
    let mut tree = visit(text, tree, ParseOptions::default())?;
    let root = tree.nodes[0].children.first().copied();
    if let Some(r) = root {
        tree.nodes[r].parent = None;
    }
    Ok((tree, root))
}

fn find(tree: &Tree, root: Option<usize>, path: &[Segment]) -> Option<usize> {
    let mut node = root?;
    for seg in path {
        let n = &tree.nodes[node];
        match seg {
            Segment::Key(k) => {
                if n.kind != Kind::Object {
                    return None;
                }
                node = n.children.iter().find_map(|&p| {
                    let pc = &tree.nodes[p].children;
                    (pc.len() == 2 && tree.nodes[pc[0]].value.as_deref() == Some(k.as_slice()))
                        .then(|| pc[1])
                })?;
            }
            Segment::Index(i) => {
                if n.kind != Kind::Array || *i < 0 || *i >= n.children.len() as i64 {
                    return None;
                }
                node = n.children[*i as usize];
            }
        }
    }
    Some(node)
}

// ---------------------------------------------------------------------------------------------
// format
// ---------------------------------------------------------------------------------------------

fn compute_indent_level(content: &[u16], tab_size: i64) -> i64 {
    let mut n = 0;
    for &c in content {
        match c {
            32 => n += 1,
            9 => n += tab_size,
            _ => break,
        }
    }
    n / tab_size
}

fn get_eol(opts: &FormattingOptions, text: &[u16]) -> Vec<u16> {
    for (i, &c) in text.iter().enumerate() {
        if c == 13 {
            return if text.get(i + 1) == Some(&10) {
                vec![13, 10]
            } else {
                vec![13]
            };
        } else if c == 10 {
            return vec![10];
        }
    }
    match &opts.eol {
        Some(e) if !e.is_empty() => e.clone(),
        _ => vec![10],
    }
}

/// `format(documentText, range, options)` with a range (the only form `modify` uses).
pub fn format(
    doc: &[u16],
    range_offset: i64,
    range_length: i64,
    o: &FormattingOptions,
) -> Vec<Edit> {
    let tab_size = if o.tab_size == 0 {
        4
    } else {
        i64::from(o.tab_size)
    };
    let range_start = range_offset;
    let range_end = range_start + range_length;
    let mut fts = range_start;
    while fts > 0 && !is_eol(doc, fts - 1) {
        fts -= 1;
    }
    let mut end_offset = range_end;
    while end_offset < doc.len() as i64 && !is_eol(doc, end_offset) {
        end_offset += 1;
    }
    let format_text = substring(doc, fts, end_offset);
    let initial_level = compute_indent_level(format_text, tab_size);
    let eol = get_eol(o, doc);
    let indent: Vec<u16> = if o.insert_spaces {
        vec![32; tab_size as usize]
    } else {
        vec![9]
    };
    let mut sc = Scanner::new(format_text);
    let mut has_error = false;
    let mut nlb: i64 = 0;
    let mut level: i64 = 0;
    let mut edits = Vec::new();

    let new_lines_and_indent = |nlb: i64, level: i64| -> Vec<u16> {
        if nlb > 1 {
            let mut v = repeat(&eol, nlb);
            v.extend(repeat(&indent, initial_level + level));
            return v;
        }
        let mut v = eol.clone();
        v.extend(repeat(&indent, initial_level + level));
        v
    };
    let scan_next = |sc: &mut Scanner, nlb: &mut i64, has_error: &mut bool| -> Tok {
        let mut t = sc.scan();
        *nlb = 0;
        while t == Tok::Trivia || t == Tok::LineBreak {
            if t == Tok::LineBreak && o.keep_lines {
                *nlb += 1;
            } else if t == Tok::LineBreak {
                *nlb = 1;
            }
            t = sc.scan();
        }
        *has_error = t == Tok::Unknown || sc.scan_error != ScanError::None;
        t
    };
    let add_edit = |edits: &mut Vec<Edit>, has_error: bool, text: Vec<u16>, s: i64, e: i64| {
        if !has_error && s < range_end && e > range_start && substring(doc, s, e) != text.as_slice()
        {
            edits.push(Edit {
                offset: s,
                length: e - s,
                content: text,
            });
        }
    };
    let tok_off = |sc: &Scanner| sc.token_offset as i64 + fts;
    let tok_end = |sc: &Scanner| sc.pos as i64 + fts;

    let mut first = scan_next(&mut sc, &mut nlb, &mut has_error);
    if o.keep_lines && nlb > 0 {
        add_edit(&mut edits, has_error, repeat(&eol, nlb), 0, 0);
    }
    if first != Tok::Eof {
        let first_start = tok_off(&sc);
        add_edit(
            &mut edits,
            has_error,
            repeat(&indent, initial_level),
            fts,
            first_start,
        );
    }
    while first != Tok::Eof {
        let mut first_end = tok_end(&sc);
        let mut second = scan_next(&mut sc, &mut nlb, &mut has_error);
        let mut replace: Vec<u16> = Vec::new();
        let mut needs_line_break = false;
        while nlb == 0 && (second == Tok::LineComment || second == Tok::BlockComment) {
            let comment_start = tok_off(&sc);
            add_edit(&mut edits, has_error, vec![32], first_end, comment_start);
            first_end = tok_end(&sc);
            needs_line_break = second == Tok::LineComment;
            replace = if needs_line_break {
                new_lines_and_indent(nlb, level)
            } else {
                Vec::new()
            };
            second = scan_next(&mut sc, &mut nlb, &mut has_error);
        }
        let kl = o.keep_lines;
        if second == Tok::CloseBrace || second == Tok::CloseBracket {
            let open = if second == Tok::CloseBrace {
                Tok::OpenBrace
            } else {
                Tok::OpenBracket
            };
            if first != open {
                level -= 1;
            }
            if (kl && nlb > 0) || (!kl && first != open) {
                replace = new_lines_and_indent(nlb, level);
            } else if kl {
                replace = vec![32];
            }
        } else {
            match first {
                Tok::OpenBracket | Tok::OpenBrace | Tok::Comma => {
                    if first != Tok::Comma {
                        level += 1;
                    }
                    if (kl && nlb > 0) || !kl {
                        replace = new_lines_and_indent(nlb, level);
                    } else {
                        replace = vec![32];
                    }
                }
                Tok::LineComment => replace = new_lines_and_indent(nlb, level),
                Tok::BlockComment => {
                    if nlb > 0 {
                        replace = new_lines_and_indent(nlb, level);
                    } else if !needs_line_break {
                        replace = vec![32];
                    }
                }
                Tok::Colon => {
                    if kl && nlb > 0 {
                        replace = new_lines_and_indent(nlb, level);
                    } else if !needs_line_break {
                        replace = vec![32];
                    }
                }
                Tok::String => {
                    if kl && nlb > 0 {
                        replace = new_lines_and_indent(nlb, level);
                    } else if second == Tok::Colon && !needs_line_break {
                        replace = Vec::new();
                    }
                }
                Tok::Null
                | Tok::True
                | Tok::False
                | Tok::Numeric
                | Tok::CloseBrace
                | Tok::CloseBracket => {
                    if kl && nlb > 0 {
                        replace = new_lines_and_indent(nlb, level);
                    } else if (second == Tok::LineComment || second == Tok::BlockComment)
                        && !needs_line_break
                    {
                        replace = vec![32];
                    } else if second != Tok::Comma && second != Tok::Eof {
                        has_error = true;
                    }
                }
                Tok::Unknown => has_error = true,
                _ => {}
            }
            if nlb > 0 && (second == Tok::LineComment || second == Tok::BlockComment) {
                replace = new_lines_and_indent(nlb, level);
            }
        }
        if second == Tok::Eof {
            replace = if kl && nlb > 0 {
                new_lines_and_indent(nlb, level)
            } else if o.insert_final_newline {
                eol.clone()
            } else {
                Vec::new()
            };
        }
        let second_start = tok_off(&sc);
        add_edit(&mut edits, has_error, replace, first_end, second_start);
        first = second;
    }
    edits
}

// ---------------------------------------------------------------------------------------------
// setProperty / modify
// ---------------------------------------------------------------------------------------------

fn with_formatting(text: &[u16], edit: Edit, fmt: Option<&FormattingOptions>) -> Vec<Edit> {
    let Some(fmt) = fmt else {
        return vec![edit];
    };
    let mut new_text = apply_edit(text, &edit);
    let mut begin = edit.offset;
    let mut end = edit.offset + edit.content.len() as i64;
    if edit.length == 0 || edit.content.is_empty() {
        while begin > 0 && !is_eol(&new_text, begin - 1) {
            begin -= 1;
        }
        while end < new_text.len() as i64 && !is_eol(&new_text, end) {
            end += 1;
        }
    }
    let fmt = FormattingOptions {
        keep_lines: false,
        ..fmt.clone()
    };
    let edits = format(&new_text, begin, end - begin, &fmt);
    for e in edits.iter().rev() {
        new_text = apply_edit(&new_text, e);
        begin = begin.min(e.offset);
        end = end.max(e.offset + e.length);
        end += e.content.len() as i64 - e.length;
    }
    let edit_length = text.len() as i64 - (new_text.len() as i64 - end) - begin;
    vec![Edit {
        offset: begin,
        length: edit_length,
        content: substring(&new_text, begin, end).to_vec(),
    }]
}

fn u16s(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// `modify(text, path, value, { formattingOptions })`; `value: None` removes.
pub fn modify(
    text: &[u16],
    path: &[Segment],
    value: Option<&JsValue>,
    formatting: Option<&FormattingOptions>,
) -> Result<Vec<Edit>, EditError> {
    let mut path = path.to_vec();
    let (tree, root) = parse_tree(text)?;
    // JSON.stringify(value), wrapped as the TS code wraps `value`.
    let mut value: Option<String> = value.map(json_stringify);
    let mut parent = None;
    let mut last: Option<Segment> = None;
    while let Some(seg) = path.pop() {
        parent = find(&tree, root, &path);
        if let (None, Some(v)) = (parent, &value) {
            value = Some(match &seg {
                Segment::Key(k) => {
                    let mut s = String::from("{");
                    js_quote(k, &mut s);
                    s.push(':');
                    s.push_str(v);
                    s.push('}');
                    s
                }
                Segment::Index(_) => format!("[{v}]"),
            });
            last = Some(seg);
        } else {
            last = Some(seg);
            break;
        }
    }
    let n = |i: usize| &tree.nodes[i];
    let Some(parent) = parent else {
        let Some(v) = value else {
            return Err(thrown("Can not delete in empty document"));
        };
        let (offset, length) = root.map_or((0, 0), |r| (n(r).offset, n(r).length));
        return Ok(with_formatting(
            text,
            Edit {
                offset,
                length,
                content: u16s(&v),
            },
            formatting,
        ));
    };
    let p = n(parent);
    match (&last, p.kind) {
        (Some(Segment::Key(k)), Kind::Object) => {
            let existing = find(&tree, Some(parent), &[Segment::Key(k.clone())]);
            if let Some(existing) = existing {
                let Some(v) = value else {
                    let prop = n(existing).parent.ok_or_else(|| thrown("Malformed AST"))?;
                    let idx = p.children.iter().position(|&c| c == prop).expect("child");
                    let mut remove_end = n(prop).offset + n(prop).length;
                    let remove_begin = if idx > 0 {
                        let prev = n(p.children[idx - 1]);
                        prev.offset + prev.length
                    } else {
                        if p.children.len() > 1 {
                            remove_end = n(p.children[1]).offset;
                        }
                        p.offset + 1
                    };
                    return Ok(with_formatting(
                        text,
                        Edit {
                            offset: remove_begin,
                            length: remove_end - remove_begin,
                            content: Vec::new(),
                        },
                        formatting,
                    ));
                };
                let e = n(existing);
                Ok(with_formatting(
                    text,
                    Edit {
                        offset: e.offset,
                        length: e.length,
                        content: u16s(&v),
                    },
                    formatting,
                ))
            } else {
                let Some(v) = value else {
                    return Ok(Vec::new());
                };
                let mut prop = String::new();
                js_quote(k, &mut prop);
                prop.push_str(": ");
                prop.push_str(&v);
                let edit = if let Some(&prev) = p.children.last() {
                    let prev = n(prev);
                    Edit {
                        offset: prev.offset + prev.length,
                        length: 0,
                        content: u16s(&format!(",{prop}")),
                    }
                } else {
                    Edit {
                        offset: p.offset + 1,
                        length: 0,
                        content: u16s(&prop),
                    }
                };
                Ok(with_formatting(text, edit, formatting))
            }
        }
        (Some(Segment::Index(i)), Kind::Array) => {
            let i = *i;
            let len = p.children.len() as i64;
            let child = |j: i64| -> Option<&Node> {
                (j >= 0 && j < len).then(|| n(p.children[j as usize]))
            };
            if i == -1 {
                let content = u16s(value.as_deref().unwrap_or("undefined"));
                let edit = match p.children.last() {
                    None => Edit {
                        offset: p.offset + 1,
                        length: 0,
                        content,
                    },
                    Some(&prev) => {
                        let prev = n(prev);
                        let mut c = vec![44];
                        c.extend(content);
                        Edit {
                            offset: prev.offset + prev.length,
                            length: 0,
                            content: c,
                        }
                    }
                };
                return Ok(with_formatting(text, edit, formatting));
            }
            let Some(v) = value else {
                let edit = if len == 1 {
                    Edit {
                        offset: p.offset + 1,
                        length: p.length - 2,
                        content: Vec::new(),
                    }
                } else if len - 1 == i {
                    let prev = child(i - 1).ok_or_else(|| thrown(TYPE_ERROR_OFFSET))?;
                    let offset = prev.offset + prev.length;
                    Edit {
                        offset,
                        length: p.offset + p.length - 2 - offset,
                        content: Vec::new(),
                    }
                } else {
                    let rm = child(i).ok_or_else(|| thrown(TYPE_ERROR_OFFSET))?;
                    let next = child(i + 1).ok_or_else(|| thrown(TYPE_ERROR_OFFSET))?;
                    Edit {
                        offset: rm.offset,
                        length: next.offset - rm.offset,
                        content: Vec::new(),
                    }
                };
                return Ok(with_formatting(text, edit, formatting));
            };
            let content = u16s(&v);
            let edit = if len > i {
                let m = child(i).ok_or_else(|| thrown(TYPE_ERROR_OFFSET))?;
                Edit {
                    offset: m.offset,
                    length: m.length,
                    content,
                }
            } else if len == 0 || i == 0 {
                let mut c = content;
                if len != 0 {
                    c.push(44);
                }
                Edit {
                    offset: p.offset + 1,
                    length: 0,
                    content: c,
                }
            } else {
                let idx = i.min(len);
                let prev = child(idx - 1).ok_or_else(|| thrown(TYPE_ERROR_OFFSET))?;
                let mut c = vec![44];
                c.extend(content);
                Edit {
                    offset: prev.offset + prev.length,
                    length: 0,
                    content: c,
                }
            };
            Ok(with_formatting(text, edit, formatting))
        }
        _ => Err(EditError::Thrown(format!(
            "Can not add {} to parent of type {}",
            if matches!(last, Some(Segment::Index(_))) {
                "property"
            } else {
                "index"
            },
            p.kind.name()
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(text: &str, path: &[Segment], value: Option<&str>) -> String {
        let t = u16s(text);
        let v = value.map(|v| crate::jsonc::json_parse(v).unwrap());
        let edits = modify(&t, path, v.as_ref(), Some(&FormattingOptions::server())).unwrap();
        String::from_utf16(&apply_edits(&t, &edits).unwrap()).unwrap()
    }

    #[test]
    fn server_style_updates() {
        assert_eq!(
            run("{}\n", &[Segment::key("a")], Some("1")),
            "{\n  \"a\": 1\n}\n"
        );
        assert_eq!(
            run(
                "{\n  // keep\n  \"a\": 1\n}\n",
                &[Segment::key("b")],
                Some("{\"c\":[1]}")
            ),
            "{\n  // keep\n  \"a\": 1,\n  \"b\": {\n    \"c\": [\n      1\n    ]\n  }\n}\n"
        );
        assert_eq!(
            run("{\"a\":1,\"b\":2}", &[Segment::key("a")], None),
            "{\n  \"b\": 2\n}"
        );
        assert_eq!(
            modify(&u16s(""), &[Segment::key("a")], None, None),
            Err(thrown("Can not delete in empty document"))
        );
    }
}
