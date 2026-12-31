//! Port of the file helpers in `apps/server/src/jsonc.ts`: `readJsoncFile`,
//! `updateJsoncTopLevel`, `updateJsoncPath`, `writeJsoncFile`. Byte-identical output is checked
//! by `lawoss/rust/parity/jsonc-file.ts`.

use std::io;
use std::path::Path;

use crate::jsonc::{
    js_number_to_string, js_quote, parse_utf16, print_parse_error_code, JsValue, ParseOptions,
};
use crate::jsonc_edit::{apply_edits, modify, EditError, FormattingOptions, Segment};

/// One entry of the `details` array of the 422 `invalid_jsonc` error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsoncErrorDetail {
    pub code: &'static str,
    pub offset: usize,
    pub length: usize,
}

/// Failures of the helpers. `Invalid` maps to `ApiError(422, "invalid_jsonc",
/// "Failed to parse JSONC", details)`.
#[derive(Debug)]
pub enum JsoncFileError {
    Io(io::Error),
    Invalid(Vec<JsoncErrorDetail>),
    NestingTooDeep,
    Edit(EditError),
}

impl From<io::Error> for JsoncFileError {
    fn from(e: io::Error) -> Self {
        JsoncFileError::Io(e)
    }
}
impl From<EditError> for JsoncFileError {
    fn from(e: EditError) -> Self {
        match e {
            EditError::NestingTooDeep => JsoncFileError::NestingTooDeep,
            other => JsoncFileError::Edit(other),
        }
    }
}

/// `ParseResult<T>` of `readJsoncFile`.
#[derive(Debug, Clone, PartialEq)]
pub struct ReadJsonc {
    /// `None` = the fallback (missing file, or invalid with `allowInvalid`); also `None` when the
    /// file parsed to `undefined` without errors (impossible for non-empty valid input).
    pub data: Option<JsValue>,
    pub raw: String,
    pub invalid: bool,
}

/// `fs.stat` succeeds (`exists` in `utils.ts`).
fn exists(p: &Path) -> bool {
    std::fs::metadata(p).is_ok()
}

/// `readFile(path, "utf8")`: lossy UTF-8 decoding, BOM kept.
fn read_utf8(p: &Path) -> io::Result<String> {
    Ok(String::from_utf8_lossy(&std::fs::read(p)?).into_owned())
}

/// `readJsoncFile(path, fallback, { allowInvalid })`.
pub fn read_jsonc_file(path: &Path, allow_invalid: bool) -> Result<ReadJsonc, JsoncFileError> {
    if !exists(path) {
        return Ok(ReadJsonc {
            data: None,
            raw: String::new(),
            invalid: false,
        });
    }
    let raw = read_utf8(path)?;
    let units: Vec<u16> = raw.encode_utf16().collect();
    let parsed = parse_utf16(&units, ParseOptions::READ_JSONC_FILE)
        .map_err(|_| JsoncFileError::NestingTooDeep)?;
    if !parsed.errors.is_empty() {
        if allow_invalid {
            return Ok(ReadJsonc {
                data: None,
                raw,
                invalid: true,
            });
        }
        return Err(JsoncFileError::Invalid(
            parsed
                .errors
                .iter()
                .map(|e| JsoncErrorDetail {
                    code: print_parse_error_code(u32::from(e.error.code())),
                    offset: e.offset,
                    length: e.length,
                })
                .collect(),
        ));
    }
    Ok(ReadJsonc {
        data: parsed.value,
        raw,
        invalid: false,
    })
}

/// `JSON.stringify(value, null, 2)`.
pub fn json_stringify_pretty(value: &JsValue) -> String {
    fn go(v: &JsValue, depth: usize, out: &mut String) {
        let pad = |d: usize, out: &mut String| {
            out.push('\n');
            out.push_str(&"  ".repeat(d));
        };
        match v {
            JsValue::Null => out.push_str("null"),
            JsValue::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            JsValue::Number(n) if !n.is_finite() => out.push_str("null"),
            JsValue::Number(n) => out.push_str(&js_number_to_string(*n)),
            JsValue::String(s) => js_quote(s, out),
            JsValue::Array(a) if a.is_empty() => out.push_str("[]"),
            JsValue::Array(a) => {
                out.push('[');
                for (i, x) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    pad(depth + 1, out);
                    go(x, depth + 1, out);
                }
                pad(depth, out);
                out.push(']');
            }
            JsValue::Object(o) if o.is_empty() => out.push_str("{}"),
            JsValue::Object(o) => {
                out.push('{');
                for (i, (k, x)) in o.entries().into_iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    pad(depth + 1, out);
                    js_quote(k, out);
                    out.push_str(": ");
                    go(x, depth + 1, out);
                }
                pad(depth, out);
                out.push('}');
            }
        }
    }
    let mut out = String::new();
    go(value, 0, &mut out);
    out
}

fn write_utf16(path: &Path, units: &[u16]) -> io::Result<()> {
    // `writeFile(…, "utf8")` encodes lone surrogates as U+FFFD.
    std::fs::write(path, String::from_utf16_lossy(units))
}

fn ensure_parent(path: &Path) -> io::Result<()> {
    match path.parent() {
        Some(d) if !d.as_os_str().is_empty() => std::fs::create_dir_all(d),
        _ => Ok(()),
    }
}

fn with_final_newline(mut content: Vec<u16>) -> Vec<u16> {
    if content.last() != Some(&10) {
        content.push(10);
    }
    content
}

/// `updateJsoncTopLevel(path, updates)`. `updates` is the object in `Object.entries` order;
/// a `None` value is `undefined` (removes the key, omitted when creating the file).
pub fn update_jsonc_top_level(
    path: &Path,
    updates: &[(Vec<u16>, Option<JsValue>)],
) -> Result<(), JsoncFileError> {
    let ordered = js_entries_order(updates);
    if !exists(path) {
        ensure_parent(path)?;
        let mut obj = crate::jsonc::JsObject::default();
        for (k, v) in &ordered {
            if let Some(v) = v {
                obj.define(k.to_vec(), v.clone());
            }
        }
        let content = json_stringify_pretty(&JsValue::Object(obj)) + "\n";
        std::fs::write(path, content)?;
        return Ok(());
    }
    let mut content: Vec<u16> = read_utf8(path)?.encode_utf16().collect();
    let fmt = FormattingOptions::server();
    for (k, v) in ordered {
        let edits = modify(
            &content,
            &[Segment::Key(k.to_vec())],
            v.as_ref(),
            Some(&fmt),
        )?;
        content = apply_edits(&content, &edits)?;
    }
    write_utf16(path, &with_final_newline(content))?;
    Ok(())
}

/// `updateJsoncPath(path, jsonPath, value)`.
pub fn update_jsonc_path(
    path: &Path,
    json_path: &[Segment],
    value: Option<&JsValue>,
) -> Result<(), JsoncFileError> {
    let fmt = FormattingOptions::server();
    let content: Vec<u16> = if exists(path) {
        read_utf8(path)?.encode_utf16().collect()
    } else {
        ensure_parent(path)?;
        "{}\n".encode_utf16().collect()
    };
    let edits = modify(&content, json_path, value, Some(&fmt))?;
    let content = apply_edits(&content, &edits)?;
    write_utf16(path, &with_final_newline(content))?;
    Ok(())
}

/// `writeJsoncFile(path, value)`.
pub fn write_jsonc_file(path: &Path, value: &JsValue) -> Result<(), JsoncFileError> {
    ensure_parent(path)?;
    std::fs::write(path, json_stringify_pretty(value) + "\n")?;
    Ok(())
}

/// Orders literal-object entries as `Object.entries` would (array indices first, ascending;
/// later duplicates overwrite in place).
fn js_entries_order(updates: &[(Vec<u16>, Option<JsValue>)]) -> Vec<(&[u16], Option<JsValue>)> {
    let mut obj = crate::jsonc::JsObject::default();
    let mut undefined: Vec<Vec<u16>> = Vec::new();
    for (k, v) in updates {
        match v {
            Some(v) => {
                undefined.retain(|u| u != k);
                obj.define(k.clone(), v.clone());
            }
            None => {
                undefined.push(k.clone());
                obj.define(k.clone(), JsValue::Null);
            }
        }
    }
    let keys: Vec<Vec<u16>> = obj.entries().into_iter().map(|(k, _)| k.to_vec()).collect();
    keys.into_iter()
        .map(|k| {
            let i = updates.iter().position(|(uk, _)| *uk == k).expect("key");
            let v = if undefined.contains(&k) {
                None
            } else {
                obj.get(&k).cloned()
            };
            (updates[i].0.as_slice(), v)
        })
        .collect()
}
