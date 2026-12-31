//! `apps/server/src/wiki/properties.ts` `patchWikiProperties(content, input)` +
//! `properties-schema.ts` (zod 4 validation): lossless typed edits of a Markdown page's YAML
//! frontmatter, based on the `yaml` 2 port in [`crate::yaml2`].
//!
//! Documented deviation: a frontmatter with an explicit `%YAML 1.1` directive (YAML 1.1 schema,
//! not ported) is rejected with `wiki_property_requires_source` instead of being edited.

use crate::jsonc::{js_number_to_string, js_quote, JsValue};
use crate::text_merge::js_whitespace;
use crate::yaml2::compose::{parse_document, Elem, Kind, Node, ParseError, Val};
use crate::yaml2::cst::Ty;

/// `ApiError(400, code, message)` or an unexpected exception (HTTP 500 in the server).
#[derive(Debug, Clone, PartialEq)]
pub enum PropertiesError {
    Api {
        status: u16,
        code: &'static str,
        message: String,
    },
    Internal(String),
}

type R<T> = Result<T, PropertiesError>;

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn api(code: &'static str, message: String) -> PropertiesError {
    PropertiesError::Api {
        status: 400,
        code,
        message,
    }
}

fn invalid_source<T>() -> R<T> {
    Err(api(
        "wiki_properties_invalid_source",
        "Repair the page's YAML properties in Source before updating fields.".into(),
    ))
}

fn requires_source<T>(key: Option<&[u16]>) -> R<T> {
    Err(api(
        "wiki_property_requires_source",
        match key {
            Some(k) => format!(
                "Property {} uses YAML that must be edited in Source to preserve its structure.",
                json_string(k)
            ),
            None => {
                "This properties mapping must be edited in Source to preserve its structure.".into()
            }
        },
    ))
}

fn json_string(s: &[u16]) -> String {
    let mut out = String::new();
    js_quote(s, &mut out);
    out
}

/// A validated property value (`wikiPropertyValueSchema`).
#[derive(Clone, Debug, PartialEq)]
pub enum PropValue {
    Null,
    Bool(bool),
    Num(f64),
    Str(Vec<u16>),
    List(Vec<PropValue>),
}

impl PropValue {
    /// `JSON.stringify(value)`.
    fn json(&self) -> String {
        match self {
            PropValue::Null => "null".into(),
            PropValue::Bool(b) => b.to_string(),
            PropValue::Num(n) => {
                if n.is_finite() {
                    js_number_to_string(*n)
                } else {
                    "null".into()
                }
            }
            PropValue::Str(s) => json_string(s),
            PropValue::List(a) => format!(
                "[{}]",
                a.iter().map(PropValue::json).collect::<Vec<_>>().join(",")
            ),
        }
    }
    /// `!==` against a YAML scalar value.
    fn strict_ne(&self, v: &Val) -> bool {
        let eq = match (self, v) {
            (PropValue::Null, Val::Null) => true,
            (PropValue::Bool(a), Val::Bool(b)) => a == b,
            (PropValue::Num(a), Val::Num(b)) => a == b,
            (PropValue::Str(a), Val::Str(b)) => a == b,
            _ => false,
        };
        !eq
    }
}

pub struct Patch {
    pub set: Vec<(Vec<u16>, PropValue)>,
    pub unset: Vec<Vec<u16>>,
}

const FORBIDDEN: [&str; 4] = ["__proto__", "prototype", "constructor", "<<"];

fn valid_key(k: &[u16]) -> bool {
    let is_ws = |c: &u16| char::from_u32(u32::from(*c)).is_some_and(js_whitespace);
    !k.is_empty()
        && k.len() <= 200
        && !k.iter().all(is_ws)
        && !k.iter().any(|c| *c <= 0x1f || *c == 0x7f)
        && !FORBIDDEN.iter().any(|f| u(f) == k)
}

fn scalar(v: &JsValue) -> Option<PropValue> {
    Some(match v {
        JsValue::Null => PropValue::Null,
        JsValue::Bool(b) => PropValue::Bool(*b),
        JsValue::Number(n) if n.is_finite() => PropValue::Num(*n),
        JsValue::String(s) => PropValue::Str(s.clone()),
        _ => return None,
    })
}

/// `wikiPropertiesPatchSchema.safeParse(input)`.
pub fn validate_patch(input: &JsValue) -> Option<Patch> {
    let JsValue::Object(o) = input else {
        return None;
    };
    for (k, _) in o.entries() {
        if k != u("set").as_slice() && k != u("unset").as_slice() {
            return None;
        }
    }
    let mut set = Vec::new();
    if let Some(s) = o.get_str("set") {
        let JsValue::Object(so) = s else { return None };
        for (k, v) in so.entries() {
            if !valid_key(k) {
                return None;
            }
            let value = match v {
                JsValue::Array(a) => {
                    if a.len() > 1000 {
                        return None;
                    }
                    PropValue::List(a.iter().map(scalar).collect::<Option<Vec<_>>>()?)
                }
                v => scalar(v)?,
            };
            set.push((k.to_vec(), value));
        }
        if set.len() > 200 {
            return None;
        }
    }
    let mut unset: Vec<Vec<u16>> = Vec::new();
    if let Some(un) = o.get_str("unset") {
        let JsValue::Array(a) = un else { return None };
        if a.len() > 200 {
            return None;
        }
        for k in a {
            let JsValue::String(k) = k else { return None };
            if !valid_key(k) || unset.contains(k) || set.iter().any(|(sk, _)| sk == k) {
                return None;
            }
            unset.push(k.clone());
        }
    }
    Some(Patch { set, unset })
}

fn is_lt(c: u16) -> bool {
    matches!(c, 10 | 13 | 0x2028 | 0x2029)
}

/// `/^(\uFEFF?---\r?\n)([\s\S]*?)^((?:---|\.\.\.)(?:\r?\n|$))/m.exec(content)` →
/// (index, group1 end, group2 end, group3 end).
fn find_header(c: &[u16]) -> Option<(usize, usize, usize, usize)> {
    let line_start = |p: usize| p == 0 || is_lt(c[p - 1]);
    let open_at = |p: usize| -> Option<usize> {
        let mut q = p;
        if c.get(q) == Some(&0xFEFF) {
            q += 1;
        }
        if c.get(q..q + 3) != Some(&[45, 45, 45][..]) {
            return None;
        }
        q += 3;
        if c.get(q) == Some(&13) {
            q += 1;
        }
        (c.get(q) == Some(&10)).then_some(q + 1)
    };
    let close_at = |q: usize| -> Option<usize> {
        let m = c.get(q..q + 3)?;
        if m != [45, 45, 45] && m != [46, 46, 46] {
            return None;
        }
        let r = q + 3;
        if c.get(r) == Some(&13) && c.get(r + 1) == Some(&10) {
            return Some(r + 2);
        }
        if c.get(r) == Some(&10) {
            return Some(r + 1);
        }
        (r == c.len() || is_lt(c[r])).then_some(r)
    };
    for p in 0..=c.len() {
        if !line_start(p) {
            continue;
        }
        let Some(g1) = open_at(p) else { continue };
        for q in g1..=c.len() {
            if line_start(q) {
                if let Some(e) = close_at(q) {
                    return Some((p, g1, q, e));
                }
            }
        }
    }
    None
}

fn ends_with(s: &[u16], t: &[u16]) -> bool {
    s.len() >= t.len() && &s[s.len() - t.len()..] == t
}

fn contains_seq(s: &[u16], t: &[u16]) -> bool {
    s.windows(t.len()).any(|w| w == t)
}

fn scalar_prop(v: &Val) -> Option<PropValue> {
    Some(match v {
        Val::Null => PropValue::Null,
        Val::Bool(b) => PropValue::Bool(*b),
        Val::Num(n) if n.is_finite() => PropValue::Num(*n),
        Val::Str(s) => PropValue::Str(s.clone()),
        _ => return None,
    })
}

fn plain_scalar(n: &Node) -> Option<PropValue> {
    let Kind::Scalar { value, ty } = &n.kind else {
        return None;
    };
    if n.anchor.is_some()
        || n.tag.is_some()
        || matches!(
            ty,
            Some(
                crate::yaml2::compose::SType::BlockFolded
                    | crate::yaml2::compose::SType::BlockLiteral
            )
        )
    {
        return None;
    }
    scalar_prop(value)
}

fn editable_value(node: Option<&Node>, key: &[u16]) -> R<PropValue> {
    if let Some(v) = node.and_then(plain_scalar) {
        return Ok(v);
    }
    if let Some(n) = node {
        if let Kind::Seq { items, .. } = &n.kind {
            if n.anchor.is_none() && n.tag.is_none() {
                let mut out = Vec::new();
                for it in items {
                    match it {
                        Elem::Node(x) => match plain_scalar(x) {
                            Some(v) => out.push(v),
                            None => return requires_source(Some(key)),
                        },
                        Elem::Pair(_) => return requires_source(Some(key)),
                    }
                }
                return Ok(PropValue::List(out));
            }
        }
    }
    requires_source(Some(key))
}

fn has_item_comments(node: &Node) -> bool {
    let Kind::Seq { items, .. } = &node.kind else {
        return false;
    };
    items.iter().any(|it| match it {
        Elem::Node(n) => n.is_scalar() && (n.comment.is_some() || n.comment_before.is_some()),
        Elem::Pair(_) => false,
    })
}

struct Edit {
    start: usize,
    end: usize,
    content: Vec<u16>,
}

fn scalar_edit(yaml: &[u16], node: &Node, value: &PropValue) -> Edit {
    let [start, end, _] = node.range;
    let at = |i: i64| -> Option<u16> {
        if i < 0 {
            None
        } else {
            yaml.get(i as usize).copied()
        }
    };
    let before =
        at(start as i64 - 1) == Some(58) || (start == end && at(start as i64 - 1) == Some(45));
    let after = start == end && at(end as i64) == Some(35);
    let newline: &[u16] =
        if node.is_seq() && ends_with(&yaml[start.min(yaml.len())..end.min(yaml.len())], &[10]) {
            if at(end as i64 - 2) == Some(13) {
                &[13, 10]
            } else {
                &[10]
            }
        } else {
            &[]
        };
    let mut content = Vec::new();
    if before {
        content.push(32);
    }
    content.extend(u(&value.json()));
    if after {
        content.push(32);
    }
    content.extend(newline);
    Edit {
        start,
        end,
        content,
    }
}

fn parse(yaml: &[u16]) -> R<Result<crate::yaml2::compose::Document, ()>> {
    match parse_document(yaml) {
        Ok(d) => Ok(Ok(d)),
        Err(ParseError::Yaml11) => Ok(Err(())),
        Err(ParseError::Thrown(m)) => Err(PropertiesError::Internal(m)),
    }
}

/// `patchWikiProperties(content, input)`.
pub fn patch_wiki_properties(content: &[u16], input: &JsValue) -> R<Vec<u16>> {
    let Some(patch) = validate_patch(input) else {
        return Err(api(
            "invalid_wiki_properties",
            "Provide scalar or scalar-array values and distinct, safe property names.".into(),
        ));
    };
    let additions = &patch.set;
    let unset = &patch.unset;
    if additions.is_empty() && unset.is_empty() {
        return Ok(content.to_vec());
    }
    let header = find_header(content);
    let crlf = match header {
        Some((0, g1, _, _)) => ends_with(&content[..g1], &[13, 10]),
        _ => contains_seq(content, &[13, 10]),
    };
    let newline: Vec<u16> = if crlf { vec![13, 10] } else { vec![10] };
    let Some((0, g1, g2, g3)) = header else {
        let mut q = usize::from(content.first() == Some(&0xFEFF));
        let opens = content.get(q..q + 3) == Some(&[45, 45, 45][..]) && {
            q += 3;
            if content.get(q) == Some(&13) {
                q += 1;
            }
            content.get(q) == Some(&10)
        };
        if opens {
            return invalid_source();
        }
        if additions.is_empty() {
            return Ok(content.to_vec());
        }
        let bom = content.first() == Some(&0xFEFF);
        let mut out: Vec<u16> = Vec::new();
        if bom {
            out.push(0xFEFF);
        }
        out.extend(u("---"));
        out.extend(&newline);
        for (k, v) in additions {
            out.extend(u(&json_string(k)));
            out.extend(u(": "));
            out.extend(u(&v.json()));
            out.extend(&newline);
        }
        out.extend(u("---"));
        out.extend(&newline);
        out.extend(&newline);
        out.extend(&content[usize::from(bom)..]);
        return Ok(out);
    };
    let yaml = &content[g1..g2];
    let Ok(document) = parse(yaml)? else {
        return requires_source(None);
    };
    if !document.errors.is_empty() || document.contents.as_ref().is_some_and(|c| !c.is_map()) {
        return invalid_source();
    }
    struct SP<'a> {
        key: &'a Node,
        value: Option<&'a Node>,
        src: Option<&'a crate::yaml2::cst::Item>,
    }
    let mut pairs: Vec<(Vec<u16>, SP)> = Vec::new();
    let mut indentation: Vec<u16> = Vec::new();
    if let Some(c) = document.contents.as_ref() {
        let Kind::Map { items, flow } = &c.kind else {
            unreachable!()
        };
        if *flow || c.anchor.is_some() || c.tag.is_some() {
            return requires_source(None);
        }
        if let Some((Ty::BlockMap, ind)) = c.src {
            indentation = vec![32; ind.unwrap_or(0).max(0) as usize];
        }
        for p in items {
            let Some(Val::Str(k)) = p.key.scalar_value() else {
                return invalid_source();
            };
            if pairs.iter().any(|(pk, _)| pk == k) {
                return invalid_source();
            }
            pairs.push((
                k.clone(),
                SP {
                    key: &p.key,
                    value: p.value.as_deref(),
                    src: p.src.as_ref(),
                },
            ));
        }
    }
    let get = |k: &[u16]| pairs.iter().find(|(pk, _)| pk == k).map(|(_, v)| v);
    let explicit = |sp: &SP| {
        sp.src
            .is_some_and(|s| s.start.iter().any(|t| t.ty == Ty::ExplicitKeyInd))
    };
    let mut edits: Vec<Edit> = Vec::new();
    let mut appended: Vec<u16> = Vec::new();
    for (key, value) in additions {
        let Some(pair) = get(key) else {
            appended.extend(&indentation);
            appended.extend(u(&json_string(key)));
            appended.extend(u(": "));
            appended.extend(u(&value.json()));
            appended.extend(&newline);
            continue;
        };
        if !pair.key.is_scalar()
            || pair.key.anchor.is_some()
            || pair.key.tag.is_some()
            || explicit(pair)
        {
            return requires_source(Some(key));
        }
        let current = editable_value(pair.value, key)?;
        if current.json() == value.json() {
            continue;
        }
        let Some(node) = pair.value else {
            return requires_source(Some(key));
        };
        match (&node.kind, value) {
            (Kind::Seq { items, .. }, PropValue::List(vs)) if items.len() == vs.len() => {
                for (item, v) in items.iter().zip(vs) {
                    let Elem::Node(item) = item else {
                        return requires_source(Some(key));
                    };
                    let Some(iv) = item.scalar_value() else {
                        return requires_source(Some(key));
                    };
                    if v.strict_ne(iv) {
                        edits.push(scalar_edit(yaml, item, v));
                    }
                }
            }
            _ => {
                if has_item_comments(node) {
                    return requires_source(Some(key));
                }
                edits.push(scalar_edit(yaml, node, value));
            }
        }
    }
    for key in unset {
        let Some(pair) = get(key) else { continue };
        if !pair.key.is_scalar()
            || pair.key.anchor.is_some()
            || pair.key.tag.is_some()
            || explicit(pair)
        {
            return requires_source(Some(key));
        }
        editable_value(pair.value, key)?;
        let Some(node) = pair.value else {
            return requires_source(Some(key));
        };
        if has_item_comments(node) || node.comment_before.is_some() {
            return requires_source(Some(key));
        }
        if pair.src.is_some_and(|s| {
            s.sep
                .as_ref()
                .is_some_and(|sep| sep.iter().any(|t| t.ty == Ty::Comment))
        }) && node.range[0] != node.range[1]
        {
            return requires_source(Some(key));
        }
        let k0 = pair.key.range[0];
        let from = k0.saturating_sub(1).min(yaml.len().saturating_sub(1));
        let line_start = if yaml.is_empty() {
            0
        } else {
            yaml[..=from]
                .iter()
                .rposition(|c| *c == 10)
                .map_or(0, |p| p + 1)
        };
        let between: &[u16] = if line_start < k0 {
            &yaml[line_start..k0.min(yaml.len())]
        } else {
            &[]
        };
        let is_ws = |c: &u16| char::from_u32(u32::from(*c)).is_some_and(js_whitespace);
        let start = if between.iter().all(is_ws) {
            line_start
        } else {
            k0
        };
        edits.push(Edit {
            start,
            end: node.range[1],
            content: Vec::new(),
        });
    }
    if edits.is_empty() && appended.is_empty() {
        return Ok(content.to_vec());
    }
    let mut next: Vec<u16> = yaml.to_vec();
    edits.sort_by_key(|e| std::cmp::Reverse(e.start));
    for e in &edits {
        let a = e.start.min(next.len());
        let b = e.end.min(next.len());
        let mut s = next[..a].to_vec();
        s.extend(&e.content);
        s.extend(&next[b..]);
        next = s;
    }
    if !appended.is_empty() {
        if !next.is_empty() && next.last() != Some(&10) {
            next.extend(&newline);
        }
        next.extend(&appended);
    }
    let Ok(updated) = parse(&next)? else {
        return requires_source(None);
    };
    if !updated.errors.is_empty() || updated.contents.as_ref().is_some_and(|c| !c.is_map()) {
        return requires_source(None);
    }
    let mut out = content[..g1].to_vec();
    out.extend(next);
    out.extend(&content[g2..g3]);
    out.extend(&content[g3..]);
    Ok(out)
}
