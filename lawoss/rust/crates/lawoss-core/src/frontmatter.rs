//! Port of `parseFrontmatter` from `apps/server/src/frontmatter.ts`: `gray-matter@4.0.3`
//! (`matter(content, safeOptions)`, YAML via [`crate::yaml`] = js-yaml 3.15.2 `safeLoad`, JSON via
//! `JSON.parse`, the JavaScript engine disabled) with the OpenCode `sanitize` retry. Parity:
//! `lawoss/rust/parity/frontmatter.ts`.

use crate::jsonc::{json_parse_utf16, JsValue};
use crate::text_merge::js_whitespace;
use crate::yaml::{safe_load_utf16, YamlError, YamlValue};
use std::rc::Rc;

/// Result of [`parse_frontmatter`].
#[derive(Debug, Clone, PartialEq)]
pub struct Frontmatter {
    /// `parsed.data` (a mapping in practice, but js-yaml/JSON may return any value).
    pub data: YamlValue,
    /// `parsed.content` as UTF-16 code units (lossless; see [`Frontmatter::body_string`]).
    pub body: Vec<u16>,
}

impl Frontmatter {
    /// `parsed.content` as a Rust string (lone surrogates become U+FFFD).
    pub fn body_string(&self) -> String {
        String::from_utf16_lossy(&self.body)
    }
}

/// Errors thrown by `parseFrontmatter` (from the second, sanitized attempt).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FrontmatterError {
    /// `YAMLException` with its exact message.
    Yaml(String),
    /// `JSON.parse` SyntaxError (V8 message not reproduced).
    Json,
    /// `ApiError(400, "invalid_frontmatter", "JavaScript frontmatter is not supported")`.
    JavaScript,
    /// `Error('gray-matter engine "<name>" is not registered')` (exact message).
    EngineNotRegistered(String),
    /// Language names that hit `Object.prototype` members in gray-matter (`constructor`, …);
    /// their JavaScript behaviour (String wrappers, TypeErrors) is not reproduced.
    UnsupportedEngine(String),
    /// See [`YamlError::Cyclic`] / [`YamlError::TooLarge`] / [`YamlError::TooDeep`].
    Limit(&'static str),
}

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn js_ws(c: u16) -> bool {
    char::from_u32(u32::from(c)).is_some_and(js_whitespace)
}

fn js_trim(s: &[u16]) -> &[u16] {
    let a = s.iter().position(|c| !js_ws(*c)).unwrap_or(s.len());
    let b = s.iter().rposition(|c| !js_ws(*c)).map_or(a, |i| i + 1);
    &s[a..b.max(a)]
}

fn index_of(h: &[u16], n: &[u16]) -> Option<usize> {
    if n.is_empty() {
        return Some(0);
    }
    h.windows(n.len()).position(|w| w == n)
}

fn is_line_terminator(c: u16) -> bool {
    matches!(c, 10 | 13 | 0x2028 | 0x2029)
}

/// `file.matter.replace(/^\s*#[^\n]+/gm, '').trim() === ''`.
fn block_is_empty(m: &[u16]) -> bool {
    let n = m.len();
    let mut out: Vec<u16> = Vec::new();
    let mut last = 0;
    let mut i = 0;
    while i < n {
        if i == 0 || is_line_terminator(m[i - 1]) {
            let mut j = i;
            while j < n && js_ws(m[j]) {
                j += 1;
            }
            if j < n && m[j] == 35 {
                let mut k = j + 1;
                while k < n && m[k] != 10 {
                    k += 1;
                }
                if k > j + 1 {
                    out.extend_from_slice(&m[last..i]);
                    last = k;
                    i = k;
                    continue;
                }
            }
        }
        i += 1;
    }
    out.extend_from_slice(&m[last..]);
    js_trim(&out).is_empty()
}

fn engine_parse(language: &[u16], matter: &[u16]) -> Result<YamlValue, FrontmatterError> {
    let name = String::from_utf16_lossy(language);
    const PROTO: &[&str] = &[
        "constructor",
        "toString",
        "toLocaleString",
        "valueOf",
        "hasOwnProperty",
        "isPrototypeOf",
        "propertyIsEnumerable",
        "__proto__",
        "__defineGetter__",
        "__defineSetter__",
        "__lookupGetter__",
        "__lookupSetter__",
    ];
    if PROTO.contains(&name.as_str()) {
        return Err(FrontmatterError::UnsupportedEngine(name));
    }
    let engine = match name.as_str() {
        "yaml" | "json" | "javascript" => name.clone(),
        _ => match name.to_lowercase().as_str() {
            "js" | "javascript" => "javascript".into(),
            "yaml" | "yml" => "yaml".into(),
            _ => {
                return Err(FrontmatterError::EngineNotRegistered(format!(
                    "gray-matter engine \"{name}\" is not registered"
                )))
            }
        },
    };
    match engine.as_str() {
        "javascript" => Err(FrontmatterError::JavaScript),
        "json" => json_parse_utf16(matter)
            .map(js_to_yaml)
            .ok_or(FrontmatterError::Json),
        _ => match safe_load_utf16(matter) {
            Ok(v) => Ok(v.unwrap_or(YamlValue::Null)),
            Err(YamlError::Exception(m)) => Err(FrontmatterError::Yaml(m)),
            Err(YamlError::Cyclic) => Err(FrontmatterError::Limit("cyclic aliases")),
            Err(YamlError::TooLarge) => Err(FrontmatterError::Limit("alias expansion too large")),
            Err(YamlError::TooDeep) => Err(FrontmatterError::Limit("nesting too deep")),
        },
    }
}

fn js_to_yaml(v: JsValue) -> YamlValue {
    match v {
        JsValue::Null => YamlValue::Null,
        JsValue::Bool(b) => YamlValue::Bool(b),
        JsValue::Number(n) => YamlValue::Number(n),
        JsValue::String(s) => YamlValue::String(s),
        JsValue::Array(a) => YamlValue::Seq(Rc::new(a.into_iter().map(js_to_yaml).collect())),
        JsValue::Object(o) => YamlValue::Map(Rc::new(
            o.entries()
                .into_iter()
                .map(|(k, v)| (k.to_vec(), js_to_yaml(v.clone())))
                .collect(),
        )),
    }
}

/// `matter(input, safeOptions)` → (data, content).
fn matter(input: &[u16]) -> Result<(YamlValue, Vec<u16>), FrontmatterError> {
    let empty = || YamlValue::Map(Rc::new(Vec::new()));
    if input.is_empty() {
        return Ok((empty(), Vec::new()));
    }
    let content = if input[0] == 0xfeff {
        &input[1..]
    } else {
        input
    };
    if !content.starts_with(&u("---")) || content.get(3) == Some(&45) {
        return Ok((empty(), content.to_vec()));
    }
    let mut s = &content[3..];
    let len = s.len();
    // matter.language: str.slice(0, str.search(/\r?\n/))
    let raw_end = match s.iter().position(|c| *c == 10) {
        Some(i) if i > 0 && s[i - 1] == 13 => i - 1,
        Some(i) => i,
        None => len.saturating_sub(1),
    };
    let raw = &s[..raw_end];
    let name = js_trim(raw);
    let language: Vec<u16> = if name.is_empty() {
        u("yaml")
    } else {
        let l = name.to_vec();
        s = &s[raw.len()..];
        l
    };
    let close = u("\n---");
    let close_index = index_of(s, &close).unwrap_or(len);
    let matter = &s[..close_index.min(s.len())];
    let data = if block_is_empty(matter) {
        empty()
    } else {
        engine_parse(&language, matter)?
    };
    let body = if close_index == len {
        Vec::new()
    } else {
        let mut b = &s[(close_index + close.len()).min(s.len())..];
        if b.first() == Some(&13) {
            b = &b[1..];
        }
        if b.first() == Some(&10) {
            b = &b[1..];
        }
        b.to_vec()
    };
    let data = if data == YamlValue::Null {
        empty()
    } else {
        data
    };
    Ok((data, body))
}

/// `[a-zA-Z_][a-zA-Z0-9_]*\s*:\s*(.*)$` on one line → (key, entry[2]).
fn entry(line: &[u16]) -> Option<(&[u16], &[u16])> {
    let ident_start = |c: u16| c == 95 || (65..=90).contains(&c) || (97..=122).contains(&c);
    let ident = |c: u16| ident_start(c) || (48..=57).contains(&c);
    if !line.first().copied().is_some_and(ident_start) {
        return None;
    }
    let mut i = 1;
    while i < line.len() && ident(line[i]) {
        i += 1;
    }
    let key = &line[..i];
    while i < line.len() && js_ws(line[i]) {
        i += 1;
    }
    if line.get(i) != Some(&58) {
        return None;
    }
    i += 1;
    while i < line.len() && js_ws(line[i]) {
        i += 1;
    }
    let rest = &line[i..];
    if rest.iter().any(|c| is_line_terminator(*c)) {
        return None;
    }
    Some((key, rest))
}

/// OpenCode `ConfigMarkdown.parse` retry: unquoted values containing colons → block scalars.
pub fn sanitize(content: &[u16]) -> Vec<u16> {
    // /^---\r?\n([\s\S]*?)\r?\n---/
    if !content.starts_with(&u("---")) {
        return content.to_vec();
    }
    let start = if content.get(3) == Some(&13) && content.get(4) == Some(&10) {
        5
    } else if content.get(3) == Some(&10) {
        4
    } else {
        return content.to_vec();
    };
    let mut end = None;
    for j in start..content.len() {
        let rest = &content[j..];
        if rest.starts_with(&u("\r\n---")) || rest.starts_with(&u("\n---")) {
            end = Some(j);
            break;
        }
    }
    let Some(end) = end else {
        return content.to_vec();
    };
    let fm = &content[start..end];
    // split(/\r?\n/)
    let mut lines: Vec<&[u16]> = Vec::new();
    let mut a = 0;
    let mut i = 0;
    while i < fm.len() {
        if fm[i] == 10 {
            let e = if i > a && fm[i - 1] == 13 { i - 1 } else { i };
            lines.push(&fm[a..e]);
            a = i + 1;
        }
        i += 1;
    }
    lines.push(&fm[a..]);
    let mut out: Vec<Vec<u16>> = Vec::new();
    for line in lines {
        let t = js_trim(line);
        if t.first() == Some(&35) || t.is_empty() || line.first().copied().is_some_and(js_ws) {
            out.push(line.to_vec());
            continue;
        }
        let Some((key, raw)) = entry(line) else {
            out.push(line.to_vec());
            continue;
        };
        let value = js_trim(raw);
        if value.is_empty()
            || value == u(">").as_slice()
            || value == u("|").as_slice()
            || value.first() == Some(&34)
            || value.first() == Some(&39)
            || !value.contains(&58)
        {
            out.push(line.to_vec());
            continue;
        }
        out.push([key, &u(": |-")].concat());
        out.push([&u("  ")[..], value].concat());
    }
    let joined = out.join(&10u16);
    // content.replace(frontmatter, () => joined): first occurrence of the substring.
    let at = index_of(content, fm).expect("present");
    [&content[..at], &joined[..], &content[at + fm.len()..]].concat()
}

/// `parseFrontmatter(content)`.
pub fn parse_frontmatter(content: &str) -> Result<Frontmatter, FrontmatterError> {
    let units: Vec<u16> = content.encode_utf16().collect();
    parse_frontmatter_utf16(&units)
}

/// `parseFrontmatter` on UTF-16 code units.
pub fn parse_frontmatter_utf16(units: &[u16]) -> Result<Frontmatter, FrontmatterError> {
    let (data, body) = match matter(units) {
        Ok(r) => r,
        Err(_) => matter(&sanitize(units))?,
    };
    Ok(Frontmatter { data, body })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_file() {
        let f = parse_frontmatter("---\nname: x\ndescription: Use when: a\n---\nBody\n").unwrap();
        assert_eq!(
            f.data.canonical(),
            "{\"name\":\"x\",\"description\":\"Use when: a\"}"
        );
        assert_eq!(f.body_string(), "Body\n");
        let f = parse_frontmatter("no matter").unwrap();
        assert_eq!(f.data.canonical(), "{}");
        assert_eq!(
            parse_frontmatter("---js\n1\n---\n"),
            Err(FrontmatterError::JavaScript)
        );
    }
}
