//! Port of the `yaml` 2.8.2 parsing pipeline (lexer → CST parser → composer) used by
//! `apps/server/src/wiki/properties.ts` (`parseDocument(..., { keepSourceTokens: true })`).

pub mod compose;
pub mod cst;
pub mod lexer;

use cst::{Item, Token, Ty};
use serde_json::{json, Map, Value};

fn src(s: &[u16]) -> Value {
    Value::String(String::from_utf16_lossy(s))
}

fn list(ts: &[Token]) -> Value {
    Value::Array(ts.iter().map(token_json).collect())
}

fn item_json(it: &Item) -> Value {
    let mut m = Map::new();
    m.insert("start".into(), list(&it.start));
    if let Some(k) = &it.key {
        m.insert("key".into(), k.as_deref().map_or(Value::Null, token_json));
    }
    if let Some(s) = &it.sep {
        m.insert("sep".into(), list(s));
    }
    if let Some(v) = &it.value {
        m.insert("value".into(), token_json(v));
    }
    if it.explicit_key {
        m.insert("explicitKey".into(), Value::Bool(true));
    }
    Value::Object(m)
}

/// The CST token as the JavaScript object would `JSON.stringify` (key order not significant).
pub fn token_json(t: &Token) -> Value {
    let mut m = Map::new();
    m.insert("type".into(), json!(t.ty.name()));
    m.insert("offset".into(), json!(t.offset));
    match t.ty {
        Ty::Directive => {
            m.insert("source".into(), src(&t.source));
        }
        Ty::Error => {
            m.insert("message".into(), json!(t.message));
            m.insert("source".into(), src(&t.source));
        }
        Ty::DocEnd if t.indent.is_none() => {
            m.insert("source".into(), src(&t.source));
            if let Some(e) = &t.end {
                m.insert("end".into(), list(e));
            }
        }
        Ty::Document => {
            m.insert("start".into(), list(&t.start));
            if let Some(v) = &t.value {
                m.insert("value".into(), token_json(v));
            }
            if let Some(e) = &t.end {
                m.insert("end".into(), list(e));
            }
        }
        Ty::BlockScalar => {
            m.insert("indent".into(), json!(t.indent));
            m.insert("props".into(), list(&t.props));
            m.insert("source".into(), src(&t.source));
        }
        Ty::BlockMap | Ty::BlockSeq => {
            m.insert("indent".into(), json!(t.indent));
            m.insert(
                "items".into(),
                Value::Array(t.items.iter().map(item_json).collect()),
            );
        }
        Ty::FlowCollection => {
            m.insert("indent".into(), json!(t.indent));
            m.insert("start".into(), token_json(&t.start[0]));
            m.insert(
                "items".into(),
                Value::Array(t.items.iter().map(item_json).collect()),
            );
            m.insert("end".into(), list(t.end.as_deref().unwrap_or(&[])));
        }
        _ => {
            m.insert("indent".into(), json!(t.indent));
            m.insert("source".into(), src(&t.source));
            if let Some(e) = &t.end {
                m.insert("end".into(), list(e));
            }
        }
    }
    Value::Object(m)
}

use compose::{Document, Elem, Kind, Node, Pair, ParseError, Val};

fn val_json(v: &Val) -> Value {
    match v {
        Val::Null => Value::Null,
        Val::Bool(b) => json!(b),
        Val::Num(n) => {
            let s = if *n == 0.0 && n.is_sign_negative() {
                "-0".to_string()
            } else {
                crate::jsonc::js_number_to_string(*n)
            };
            json!(format!("n({s})"))
        }
        Val::Str(s) => src(s),
        Val::Other(_, k) => json!(format!("o({k})")),
    }
}

fn opt_src(v: &Option<Vec<u16>>) -> Value {
    v.as_ref().map_or(Value::Null, |s| src(s))
}

fn pair_json(p: &Pair) -> Value {
    json!({
        "key": node_json(&p.key),
        "value": p.value.as_deref().map_or(Value::Null, node_json),
        "src": p.src.as_ref().map_or(Value::Null, item_json),
    })
}

/// Node summary shared with the parity script.
pub fn node_json(n: &Node) -> Value {
    let mut m = Map::new();
    match &n.kind {
        Kind::Scalar { value, ty } => {
            m.insert("k".into(), json!("scalar"));
            m.insert("v".into(), val_json(value));
            m.insert("t".into(), ty.map_or(Value::Null, |t| json!(t.name())));
        }
        Kind::Map { items, flow } => {
            m.insert("k".into(), json!("map"));
            m.insert("flow".into(), json!(flow));
            m.insert(
                "items".into(),
                Value::Array(items.iter().map(pair_json).collect()),
            );
        }
        Kind::Seq { items, flow } => {
            m.insert("k".into(), json!("seq"));
            m.insert("flow".into(), json!(flow));
            m.insert(
                "items".into(),
                Value::Array(
                    items
                        .iter()
                        .map(|e| match e {
                            Elem::Node(n) => node_json(n),
                            Elem::Pair(p) => pair_json(p),
                        })
                        .collect(),
                ),
            );
        }
        Kind::Alias { source } => {
            m.insert("k".into(), json!("alias"));
            m.insert("source".into(), src(source));
        }
    }
    m.insert("anchor".into(), opt_src(&n.anchor));
    m.insert("tag".into(), opt_src(&n.tag));
    m.insert("range".into(), json!(n.range));
    m.insert("comment".into(), opt_src(&n.comment));
    m.insert("commentBefore".into(), opt_src(&n.comment_before));
    m.insert("spaceBefore".into(), json!(n.space_before));
    m.insert(
        "src".into(),
        n.src.map_or(Value::Null, |(t, i)| json!([t.name(), i])),
    );
    Value::Object(m)
}

/// `parseDocument` summary: errors/warnings as `[code, start, end]`, contents, range.
pub fn document_json(r: &Result<Document, ParseError>) -> Value {
    match r {
        Err(ParseError::Thrown(m)) => json!({ "thrown": m }),
        Err(ParseError::Yaml11) => json!({ "yaml11": true }),
        Ok(d) => json!({
            "errors": d.errors.iter().map(|e| json!([e.code, e.pos[0], e.pos[1]])).collect::<Vec<_>>(),
            "warnings": d.warnings.iter().map(|e| json!([e.code, e.pos[0], e.pos[1]])).collect::<Vec<_>>(),
            "contents": d.contents.as_ref().map_or(Value::Null, node_json),
            "range": d.range,
        }),
    }
}
