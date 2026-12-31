//! Port of `apps/server/src/audit.ts` (WP 1.4): per-workspace JSONL audit log. There is no hash
//! chain in the TypeScript source; records are `JSON.stringify(entry) + "\n"` appended as is.
//! Paths use POSIX `path.join` semantics (the macOS/Linux server); `home` and the
//! `LEGALWORK_DATA_DIR` value are explicit arguments.

use crate::jsonc::{json_parse, json_stringify, JsValue};
use crate::path_key::posix_join;
use crate::text_merge::js_whitespace;
use std::io::Write;
use std::path::Path;

fn js_trim(s: &str) -> &str {
    s.trim_matches(js_whitespace)
}

/// `resolveLegalworkDataDir()`.
pub fn data_dir(env_override: Option<&str>, home: &str) -> String {
    if let Some(v) = env_override.map(js_trim).filter(|v| !v.is_empty()) {
        return match v.strip_prefix("~/") {
            Some(rest) => posix_join(&[home, rest]),
            None => v.to_string(),
        };
    }
    posix_join(&[home, ".legalwork", "legalwork-server"])
}

pub fn audit_log_path(data_dir: &str, workspace_id: &str) -> String {
    posix_join(&[data_dir, "audit", &format!("{workspace_id}.jsonl")])
}

pub fn legacy_audit_log_path(workspace_root: &str) -> String {
    posix_join(&[workspace_root, ".opencode", "legalwork", "audit.jsonl"])
}

#[derive(Debug)]
pub enum AuditError {
    Io(std::io::Error),
    /// `entry.workspaceId?.trim()` on a non-string value throws a TypeError in TypeScript.
    InvalidWorkspaceId,
}

impl From<std::io::Error> for AuditError {
    fn from(e: std::io::Error) -> Self {
        AuditError::Io(e)
    }
}

fn readable_path(data_dir: &str, root: &str, workspace_id: &str) -> Option<String> {
    [
        audit_log_path(data_dir, workspace_id),
        legacy_audit_log_path(root),
    ]
    .into_iter()
    .find(|p| std::fs::metadata(p).is_ok())
}

/// `recordAudit(workspaceRoot, entry)`.
pub fn record_audit(
    data_dir: &str,
    workspace_root: &str,
    entry: &JsValue,
) -> Result<(), AuditError> {
    let id = match entry {
        JsValue::Object(o) => match o.get_str("workspaceId") {
            None | Some(JsValue::Null) => None,
            Some(JsValue::String(s)) => Some(String::from_utf16_lossy(s)),
            Some(_) => return Err(AuditError::InvalidWorkspaceId),
        },
        _ => None,
    };
    let path = match id.as_deref().map(js_trim).filter(|s| !s.is_empty()) {
        Some(id) => audit_log_path(data_dir, id),
        None => legacy_audit_log_path(workspace_root),
    };
    if let Some(parent) = Path::new(&path).parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)?;
    f.write_all(format!("{}\n", json_stringify(entry)).as_bytes())?;
    Ok(())
}

fn read_lines(path: &str) -> Result<Vec<String>, AuditError> {
    let content = String::from_utf8_lossy(&std::fs::read(path)?).into_owned();
    Ok(js_trim(&content).split('\n').map(str::to_string).collect())
}

/// `readLastAudit(workspaceRoot, workspaceId)`.
pub fn read_last_audit(
    data_dir: &str,
    root: &str,
    workspace_id: &str,
) -> Result<Option<JsValue>, AuditError> {
    let Some(path) = readable_path(data_dir, root, workspace_id) else {
        return Ok(None);
    };
    let lines = read_lines(&path)?;
    // `JSON.parse("null")` is null, which TypeScript returns as "no entry".
    Ok(lines
        .last()
        .filter(|l| !l.is_empty())
        .and_then(|l| json_parse(l))
        .filter(|v| !matches!(v, JsValue::Null)))
}

/// `readAuditEntries(workspaceRoot, workspaceId, limit)`, newest first.
pub fn read_audit_entries(
    data_dir: &str,
    root: &str,
    workspace_id: &str,
    limit: f64,
) -> Result<Vec<JsValue>, AuditError> {
    let Some(path) = readable_path(data_dir, root, workspace_id) else {
        return Ok(vec![]);
    };
    let lines: Vec<String> = read_lines(&path)?
        .into_iter()
        .filter(|l| !l.is_empty())
        .collect();
    // `slice(-Math.max(1, limit))`: NaN → whole array; fractions truncate toward zero.
    let n = if limit.is_nan() {
        0.0
    } else {
        -(limit.max(1.0))
    };
    let n = n.trunc();
    let len = lines.len() as f64;
    let start = if n < 0.0 {
        (len + n).max(0.0)
    } else {
        n.min(len)
    } as usize;
    Ok(lines[start..]
        .iter()
        .rev()
        .filter_map(|l| json_parse(l))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn data_dir_resolution() {
        assert_eq!(data_dir(None, "/h"), "/h/.legalwork/legalwork-server");
        assert_eq!(data_dir(Some("  "), "/h"), "/h/.legalwork/legalwork-server");
        assert_eq!(data_dir(Some(" ~/x/../y "), "/h"), "/h/y");
        assert_eq!(data_dir(Some("~"), "/h"), "~");
        assert_eq!(audit_log_path("/d", "../esc"), "/d/esc.jsonl");
    }
}
