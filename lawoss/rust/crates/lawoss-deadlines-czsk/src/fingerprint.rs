//! Byte-identical port of `hash.ts`: `stableJson`, `fingerprint`, `legalFingerprint`.
//!
//! JS sorts object keys with `String.prototype.localeCompare` (ICU root collation), which is **not**
//! code-point order (`"b" < "C"`, digits before letters, punctuation first). Keys in these documents
//! are ASCII identifiers; [`locale_cmp`] implements root collation for ASCII and falls back to
//! code-point order for anything else, which the parity harness checks against Bun.
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cmp::Ordering;

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// Primary weight class: ICU root orders whitespace/punctuation/symbols < digits < letters.
fn primary(c: char) -> (u8, u32) {
    match c {
        '0'..='9' => (2, c as u32),
        'a'..='z' => (3, c as u32),
        'A'..='Z' => (3, c.to_ascii_lowercase() as u32),
        c if c.is_ascii() => (1, punct_rank(c)),
        c => (4, c as u32),
    }
}
/// ICU root order of ASCII punctuation and symbols (CLDR root collation).
fn punct_rank(c: char) -> u32 {
    const ORDER: &str = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    ORDER.find(c).map(|i| i as u32).unwrap_or(100 + c as u32)
}

pub fn locale_cmp(a: &str, b: &str) -> Ordering {
    let pa = a.chars().map(primary);
    let pb = b.chars().map(primary);
    match pa.cmp(pb) {
        Ordering::Equal => {}
        other => return other,
    }
    // Tertiary: lowercase before uppercase at the first case difference.
    for (x, y) in a.chars().zip(b.chars()) {
        if x != y {
            return match (x.is_ascii_lowercase(), y.is_ascii_lowercase()) {
                (true, false) => Ordering::Less,
                (false, true) => Ordering::Greater,
                _ => x.cmp(&y),
            };
        }
    }
    a.len().cmp(&b.len())
}

/// `JSON.stringify` with recursively sorted object keys; `drop` keys are omitted at any depth.
pub fn stable_json(value: &Value, drop: Option<&str>) -> String {
    let mut out = String::new();
    write(value, drop, &mut out);
    out
}
fn write(value: &Value, drop: Option<&str>, out: &mut String) {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().filter(|k| Some(k.as_str()) != drop).collect();
            keys.sort_by(|a, b| locale_cmp(a, b));
            // JS objects enumerate array-index keys first, ascending, whatever the insertion order.
            let (mut index, named): (Vec<&String>, Vec<&String>) =
                keys.into_iter().partition(|k| array_index(k).is_some());
            index.sort_by_key(|k| array_index(k));
            let keys: Vec<&String> = index.into_iter().chain(named).collect();
            out.push('{');
            for (i, k) in keys.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&serde_json::to_string(k).expect("string"));
                out.push(':');
                write(&map[k.as_str()], drop, out);
            }
            out.push('}');
        }
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write(item, drop, out);
            }
            out.push(']');
        }
        other => out.push_str(&serde_json::to_string(other).expect("scalar")),
    }
}

/// ECMAScript array index: canonical decimal in 0..=2^32-2.
fn array_index(key: &str) -> Option<u32> {
    let n: u32 = key.parse().ok()?;
    (n != u32::MAX && n.to_string() == key).then_some(n)
}

pub fn fingerprint(value: &Value) -> String {
    sha256_hex(stable_json(value, None).as_bytes())
}
/// Retrieval time is observation metadata, not a change to the selected legal evidence.
pub fn legal_fingerprint(value: &Value) -> String {
    sha256_hex(stable_json(value, Some("retrievedAt")).as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn root_collation_basics() {
        let mut keys = vec![
            "sha256", "Sources", "sources", "a_b", "ab", "a1", "B", "c", "aB", "ab2",
        ];
        keys.sort_by(|a, b| locale_cmp(a, b));
        assert_eq!(
            keys,
            ["a_b", "a1", "ab", "aB", "ab2", "B", "c", "sha256", "sources", "Sources"]
        );
    }
}
