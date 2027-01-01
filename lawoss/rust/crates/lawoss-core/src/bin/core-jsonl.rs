//! Parity driver: one JSON case per stdin line (`{"op":"mergeText","base","mine","theirs"}` or
//! `{"op":"mergeableText","path"}`), one JSON result per stdout line.
use std::io::{BufRead, Write};

fn main() {
    let stdin = std::io::stdin();
    let mut out = std::io::BufWriter::new(std::io::stdout().lock());
    for line in stdin.lock().lines() {
        let line = line.expect("stdin");
        let case: serde_json::Value = serde_json::from_str(&line).expect("json case");
        let s = |k: &str| case[k].as_str().unwrap_or_default().to_owned();
        let result = match case["op"].as_str() {
            Some("mergeText") => serde_json::json!(lawoss_core::text_merge::merge_text(
                &s("base"),
                &s("mine"),
                &s("theirs")
            )),
            Some("mergeableText") => {
                serde_json::json!(lawoss_core::text_merge::mergeable_text(&s("path")))
            }
            Some("jsoncParse") => {
                let units: Vec<u16> = case["units"]
                    .as_array()
                    .map(|a| a.iter().map(|u| u.as_u64().unwrap_or(0) as u16).collect())
                    .unwrap_or_else(|| s("text").encode_utf16().collect());
                match lawoss_core::jsonc::parse_utf16(
                    &units,
                    lawoss_core::jsonc::ParseOptions::READ_JSONC_FILE,
                ) {
                    Ok(p) => serde_json::json!({
                        "value": p.value.map(|v| v.canonical()),
                        "errors": p.errors.iter().map(|e| serde_json::json!({
                            "code": lawoss_core::jsonc::print_parse_error_code(u32::from(e.error.code())),
                            "error": e.error.code(), "offset": e.offset, "length": e.length,
                        })).collect::<Vec<_>>(),
                    }),
                    Err(_) => serde_json::json!({ "tooDeep": true }),
                }
            }
            Some("jsoncModify") => jsonc_modify(&case),
            Some("jsoncFile") => jsonc_file(&case),
            Some("frontmatter") => {
                use lawoss_core::frontmatter::{parse_frontmatter_utf16, FrontmatterError as F};
                match parse_frontmatter_utf16(&units(&case["units"])) {
                    Ok(f) => serde_json::json!({ "data": f.data.canonical(), "body": f.body }),
                    Err(F::Yaml(m)) => serde_json::json!({ "yaml": m }),
                    Err(F::Json) => serde_json::json!({ "json": true }),
                    Err(F::JavaScript) => serde_json::json!({ "api": "invalid_frontmatter" }),
                    Err(F::EngineNotRegistered(m)) => serde_json::json!({ "thrown": m }),
                    Err(e) => serde_json::json!({ "other": format!("{e:?}") }),
                }
            }
            Some("buildFrontmatter") => build_frontmatter(&case),
            Some("audit") => {
                use lawoss_core::audit::*;
                let s = |k: &str| case[k].as_str().unwrap_or("").to_string();
                let dir = data_dir(case["env"].as_str(), &s("home"));
                let root = s("root");
                let mut recorded = Vec::new();
                for e in case["entries"].as_array().cloned().unwrap_or_default() {
                    let v = lawoss_core::jsonc::json_parse(e.as_str().unwrap_or(""))
                        .unwrap_or(lawoss_core::jsonc::JsValue::Null);
                    recorded.push(match record_audit(&dir, &root, &v) {
                        Ok(()) => "ok",
                        Err(AuditError::InvalidWorkspaceId) => "type",
                        Err(AuditError::Io(_)) => "io",
                    });
                }
                let id = s("id");
                let j = |v: &lawoss_core::jsonc::JsValue| lawoss_core::jsonc::json_stringify(v);
                let last = read_last_audit(&dir, &root, &id)
                    .ok()
                    .flatten()
                    .map(|v| j(&v));
                let entries: Vec<String> = read_audit_entries(
                    &dir,
                    &root,
                    &id,
                    case["limit"].as_f64().unwrap_or(f64::NAN),
                )
                .unwrap_or_default()
                .iter()
                .map(j)
                .collect();
                serde_json::json!({ "dir": dir, "path": audit_log_path(&dir, &id), "legacy": legacy_audit_log_path(&root), "recorded": recorded, "last": last, "entries": entries })
            }
            Some("lineChanges") => match lawoss_core::line_diff::line_changes(
                &units(&case["before"]),
                &units(&case["after"]),
            ) {
                Some(c) => serde_json::json!({ "added": c.added, "removed": c.removed }),
                None => serde_json::Value::Null,
            },
            Some("pathKey") => {
                use lawoss_core::path_key::*;
                let s = |k: &str| case[k].as_str().unwrap_or("").to_string();
                let cwd = s("cwd");
                let plat = if s("platform") == "win32" {
                    Platform::Win32
                } else {
                    Platform::Posix
                };
                let (a, b) = (s("a"), s("b"));
                let (ka, kb) = (
                    project_path_key(&a, plat, &cwd),
                    project_path_key(&b, plat, &cwd),
                );
                serde_json::json!({
                    "strip": strip_verbatim_prefix(&a),
                    "posix": posix_resolve(&[&a, &b], &cwd),
                    "win32": win32_resolve(&[&a, &b], &cwd),
                    "ka": ka, "kb": kb, "within": path_key_within(&ka, &kb),
                })
            }
            Some("localeCompare") => {
                let units = |k: &str| -> Vec<u16> {
                    case[k]
                        .as_array()
                        .map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as u16).collect())
                        .unwrap_or_default()
                };
                serde_json::json!(lawoss_core::locale_compare::locale_compare(
                    &units("a"),
                    &units("b")
                )
                .map(|o| o as i8))
            }
            Some("sha256") => serde_json::json!(lawoss_core::hash::sha256_hex(
                &case["bytes"]
                    .as_array()
                    .map(|a| a
                        .iter()
                        .map(|x| x.as_u64().unwrap_or(0) as u8)
                        .collect::<Vec<_>>())
                    .unwrap_or_default()
            )),
            Some("wikiProperties") => {
                use lawoss_core::wiki_properties::{patch_wiki_properties, PropertiesError as P};
                let patch =
                    lawoss_core::jsonc::json_parse(case["patch"].as_str().unwrap_or("null"))
                        .unwrap_or(lawoss_core::jsonc::JsValue::Null);
                match patch_wiki_properties(&units(&case["units"]), &patch) {
                    Ok(out) => serde_json::json!({ "out": out }),
                    Err(P::Api {
                        status,
                        code,
                        message,
                    }) => {
                        serde_json::json!({ "status": status, "code": code, "message": message })
                    }
                    Err(P::Internal(_)) => serde_json::json!({ "internal": true }),
                }
            }
            Some("yaml2Doc") => lawoss_core::yaml2::document_json(
                &lawoss_core::yaml2::compose::parse_document(&units(&case["units"])),
            ),
            Some("yaml2Cst") => serde_json::Value::Array(
                lawoss_core::yaml2::cst::parse(&units(&case["units"]))
                    .iter()
                    .map(lawoss_core::yaml2::token_json)
                    .collect(),
            ),
            _ => serde_json::json!({ "error": "unknown op" }),
        };
        writeln!(out, "{result}").expect("stdout");
    }
}

fn units(v: &serde_json::Value) -> Vec<u16> {
    v.as_array()
        .map(|a| a.iter().map(|u| u.as_u64().unwrap_or(0) as u16).collect())
        .unwrap_or_default()
}

/// `{"op":"jsoncModify","units":[..],"path":[..],"value":"<json>"|null,"formatting":{..}|null}`
/// → `{"edits":[{offset,length,content:[units]}],"result":[units]}` or `{"thrown":"msg"}`.
fn jsonc_modify(case: &serde_json::Value) -> serde_json::Value {
    use lawoss_core::jsonc_edit::{apply_edits, modify, EditError, FormattingOptions, Segment};
    let text = units(&case["units"]);
    let path: Vec<Segment> = case["path"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|s| match s {
                    serde_json::Value::Number(n) => Segment::Index(n.as_i64().unwrap_or(0)),
                    other => Segment::Key(units(other)),
                })
                .collect()
        })
        .unwrap_or_default();
    let value = case["value"]
        .as_str()
        .map(|v| lawoss_core::jsonc::json_parse(v).expect("value json"));
    let fmt = case["formatting"].as_object().map(|f| FormattingOptions {
        tab_size: f.get("tabSize").and_then(|v| v.as_u64()).unwrap_or(0) as u32,
        insert_spaces: f
            .get("insertSpaces")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        eol: f.get("eol").map(units),
        insert_final_newline: f
            .get("insertFinalNewline")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        keep_lines: f
            .get("keepLines")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
    });
    let thrown = |e: EditError| match e {
        EditError::Thrown(m) => serde_json::json!({ "thrown": m }),
        EditError::NestingTooDeep => serde_json::json!({ "tooDeep": true }),
    };
    match modify(&text, &path, value.as_ref(), fmt.as_ref()) {
        Err(e) => thrown(e),
        Ok(edits) => {
            let list: Vec<_> = edits
                .iter()
                .map(|e| serde_json::json!({ "offset": e.offset, "length": e.length, "content": e.content }))
                .collect();
            match apply_edits(&text, &edits) {
                Ok(r) => serde_json::json!({ "edits": list, "result": r }),
                Err(e) => thrown(e),
            }
        }
    }
}

/// `{"op":"jsoncFile","kind":"read"|"updateTop"|"updatePath"|"write","path":..,...}`.
fn jsonc_file(case: &serde_json::Value) -> serde_json::Value {
    use lawoss_core::jsonc::json_parse;
    use lawoss_core::jsonc_edit::Segment;
    use lawoss_core::jsonc_file::*;
    let path = std::path::PathBuf::from(case["path"].as_str().unwrap_or_default());
    let val = |v: &serde_json::Value| v.as_str().map(|t| json_parse(t).expect("value json"));
    let res = match case["kind"].as_str() {
        Some("read") => {
            match read_jsonc_file(&path, case["allowInvalid"].as_bool() == Some(true)) {
                Ok(r) => {
                    return serde_json::json!({ "data": r.data.map(|v| v.canonical()), "raw": r.raw, "invalid": r.invalid })
                }
                Err(e) => Err(e),
            }
        }
        Some("updateTop") => {
            let updates: Vec<(Vec<u16>, Option<lawoss_core::jsonc::JsValue>)> = case["updates"]
                .as_array()
                .map(|a| a.iter().map(|p| (units(&p[0]), val(&p[1]))).collect())
                .unwrap_or_default();
            update_jsonc_top_level(&path, &updates)
        }
        Some("updatePath") => {
            let segs: Vec<Segment> = case["jsonPath"]
                .as_array()
                .map(|a| {
                    a.iter()
                        .map(|s| match s {
                            serde_json::Value::Number(n) => Segment::Index(n.as_i64().unwrap_or(0)),
                            other => Segment::Key(units(other)),
                        })
                        .collect()
                })
                .unwrap_or_default();
            update_jsonc_path(&path, &segs, val(&case["value"]).as_ref())
        }
        Some("write") => write_jsonc_file(&path, &val(&case["value"]).expect("value")),
        _ => return serde_json::json!({ "error": "unknown kind" }),
    };
    match res {
        Ok(()) => serde_json::json!({ "ok": true }),
        Err(JsoncFileError::Invalid(d)) => {
            serde_json::json!({ "status": 422, "code": "invalid_jsonc",
            "details": d.iter().map(|e| serde_json::json!({"code": e.code, "offset": e.offset, "length": e.length})).collect::<Vec<_>>() })
        }
        Err(JsoncFileError::Edit(lawoss_core::jsonc_edit::EditError::Thrown(m))) => {
            serde_json::json!({ "thrown": m })
        }
        Err(e) => serde_json::json!({ "other": format!("{e:?}") }),
    }
}

/// `{"op":"buildFrontmatter","units":[..],"extra":[[key,value]..]}` →
/// `buildFrontmatter({...parseFrontmatter(text).data, ...extra})` as `{"out":[units]}`,
/// `{"skip":true}` when the text does not parse to a mapping.
fn build_frontmatter(case: &serde_json::Value) -> serde_json::Value {
    use lawoss_core::frontmatter::parse_frontmatter_utf16;
    use lawoss_core::yaml::YamlValue;
    use lawoss_core::yaml_stringify::build_frontmatter;
    let Ok(f) = parse_frontmatter_utf16(&units(&case["units"])) else {
        return serde_json::json!({ "skip": true });
    };
    // Object spread `{...data}`: own enumerable properties (arrays/Buffers by index, Date none).
    let idx = |i: usize| -> Vec<u16> { i.to_string().encode_utf16().collect() };
    let mut entries: Vec<(Vec<u16>, YamlValue)> = match &f.data {
        YamlValue::Map(m) => (**m).clone(),
        YamlValue::Seq(a) => a
            .iter()
            .enumerate()
            .map(|(i, v)| (idx(i), v.clone()))
            .collect(),
        YamlValue::Binary(b) => b
            .iter()
            .enumerate()
            .map(|(i, v)| (idx(i), YamlValue::Number(f64::from(*v))))
            .collect(),
        YamlValue::Date(_) => Vec::new(),
        _ => return serde_json::json!({ "skip": true }),
    };
    for kv in case["extra"].as_array().into_iter().flatten() {
        let k: Vec<u16> = kv[0].as_str().unwrap_or("").encode_utf16().collect();
        let v = YamlValue::String(units(&kv[1]));
        match entries.iter_mut().find(|(ek, _)| *ek == k) {
            Some(e) => e.1 = v,
            None => entries.push((k, v)),
        }
    }
    let data = YamlValue::Map(std::rc::Rc::new(entries));
    serde_json::json!({ "out": build_frontmatter(&data) })
}
