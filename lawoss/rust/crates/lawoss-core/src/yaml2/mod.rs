//! Port of the `yaml` 2.8.2 parsing pipeline (lexer → CST parser → composer) used by
//! `apps/server/src/wiki/properties.ts` (`parseDocument(..., { keepSourceTokens: true })`).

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
