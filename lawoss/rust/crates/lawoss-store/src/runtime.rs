//! Real host state for native routes (WP 2.2): `runtime.sqlite`, the workspace registry snapshot
//! that Node publishes (`apps/server/src/lawoss/rust/workspace-registry.ts`), workspace resolution
//! (`resolveWorkspace` in `server.ts`) and calendar sharing (`calendarVisible` in
//! `calendar/service.ts`).
//!
//! Every function answers `Defer` when Rust cannot prove it would reach Node's answer; the caller
//! then proxies to Node. Nothing here writes: Node stays the only writer of `runtime.sqlite`.
use crate::path::{basename, dirname, is_path_within, resolve};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const REGISTRY_FILE: &str = "lawoss-rust-registry.json";
pub const REGISTRY_VERSION: u64 = 1;

/// Outcome of a native lookup: an answer, a Node-compatible API error, or "let Node decide".
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome<T> {
    Ok(T),
    Api {
        status: u16,
        code: &'static str,
        message: &'static str,
    },
    Defer(&'static str),
}

/// `canonicalPath` in `runtime-db-lifecycle.ts`: realpath, or the realpath of the nearest
/// existing parent plus the missing tail. Other errors than ENOENT defer (Node throws).
pub fn canonical_path(path: &str) -> Option<String> {
    match std::fs::canonicalize(path) {
        Ok(p) => p.to_str().map(str::to_owned),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let parent = dirname(path);
            if parent == path {
                Some(path.to_owned())
            } else {
                let base = canonical_path(&parent)?;
                Some(resolve(&[&base, &basename(path)]))
            }
        }
        Err(_) => None,
    }
}

/// `runtimeDbPath(config)` outside a test scope: `LEGALWORK_RUNTIME_DB`, else `runtime.sqlite`
/// beside the server config, else `~/.config/legalwork/runtime.sqlite`.
pub fn runtime_db_path(
    config_path: Option<&str>,
    override_env: Option<&str>,
    home: &str,
) -> Option<String> {
    let config_dir = match config_path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => dirname(&resolve(&[p])),
        None => resolve(&[home, ".config", "legalwork"]),
    };
    let target = match override_env.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => resolve(&[p]),
        None => resolve(&[&config_dir, "runtime.sqlite"]),
    };
    canonical_path(&target)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RegistryWorkspace {
    pub id: String,
    pub path: String,
    pub timekeeping: bool,
    /// `WorkspaceInfo.name`; absent for wiki workspaces and older snapshots (callers defer).
    pub name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Registry {
    pub read_only: bool,
    pub authorized_roots: Vec<String>,
    pub workspaces: Vec<RegistryWorkspace>,
}

impl Registry {
    pub fn parse(text: &str) -> Option<Registry> {
        let v: Value = serde_json::from_str(text).ok()?;
        if v.get("version")?.as_u64()? != REGISTRY_VERSION {
            return None;
        }
        let strings = |a: &Value| -> Option<Vec<String>> {
            a.as_array()?
                .iter()
                .map(|s| s.as_str().map(str::to_owned))
                .collect()
        };
        let workspaces = v
            .get("workspaces")?
            .as_array()?
            .iter()
            .map(|w| {
                Some(RegistryWorkspace {
                    id: w.get("id")?.as_str()?.to_owned(),
                    path: w.get("path")?.as_str()?.to_owned(),
                    timekeeping: w.get("timekeeping")?.as_bool()?,
                    name: w.get("name").and_then(Value::as_str).map(str::to_owned),
                })
            })
            .collect::<Option<Vec<_>>>()?;
        Some(Registry {
            read_only: v.get("readOnly")?.as_bool()?,
            authorized_roots: strings(v.get("authorizedRoots")?)?,
            workspaces,
        })
    }

    /// Reads the snapshot published by the running Node server; `None` when there is none.
    pub fn load(runtime_dir: &Path) -> Option<Registry> {
        Registry::parse(&std::fs::read_to_string(runtime_dir.join(REGISTRY_FILE)).ok()?)
    }

    /// `resolveWorkspaceMetadata` + the read-only checks of `resolveWorkspace`.
    ///
    /// Not ported (so they defer): timekeeping projects (owner check against the account) and
    /// folder errors other than ENOENT/ENOTDIR (`projectFileError`). Bootstrap seeding is
    /// skipped on purpose: it is idempotent and the next Node-served route of the project runs it.
    pub fn resolve_workspace(&self, id: &str) -> Outcome<RegistryWorkspace> {
        let id = id.trim();
        let alias = id.strip_prefix("rem_").unwrap_or("");
        let found = self.workspaces.iter().find(|w| w.id == id).or_else(|| {
            (!alias.is_empty())
                .then(|| self.workspaces.iter().find(|w| w.id == alias))
                .flatten()
        });
        let Some(workspace) = found else {
            return Outcome::Api {
                status: 404,
                code: "workspace_not_found",
                message: "Workspace not found",
            };
        };
        let path = resolve(&[&workspace.path]);
        let unauthorized = Outcome::Api {
            status: 403,
            code: "workspace_unauthorized",
            message: "Workspace is not authorized",
        };
        let within = |p: &str| {
            self.authorized_roots
                .iter()
                .any(|root| is_path_within(&resolve(&[root]), p))
        };
        if !within(&path) {
            return unauthorized;
        }
        if workspace.timekeeping {
            return Outcome::Defer("timekeeping project");
        }
        match std::fs::metadata(&path) {
            Ok(m) if m.is_dir() => {}
            Ok(_) => return folder_unavailable(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return folder_unavailable(),
            Err(e) if e.raw_os_error() == Some(libc::ENOTDIR) => return folder_unavailable(),
            Err(_) => return Outcome::Defer("project folder error"),
        }
        // `isAuthorizedRoot`: equality or containment; `is_path_within` covers both.
        if !within(&path) {
            return unauthorized;
        }
        Outcome::Ok(RegistryWorkspace {
            path,
            ..workspace.clone()
        })
    }
}

fn folder_unavailable<T>() -> Outcome<T> {
    Outcome::Api {
        status: 404,
        code: "project_folder_unavailable",
        message: "Reconnect the project drive or restore its folder to its original location, then retry.",
    }
}

/// Read-only handle on `runtime.sqlite`. Node uses the default rollback journal; a short busy
/// timeout covers its write transactions.
pub struct RuntimeDb {
    conn: Option<Connection>,
}

impl RuntimeDb {
    pub fn open(path: &Path) -> Result<RuntimeDb, String> {
        if !path.exists() {
            return Ok(RuntimeDb { conn: None });
        }
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| e.to_string())?;
        conn.busy_timeout(Duration::from_millis(2000))
            .map_err(|e| e.to_string())?;
        Ok(RuntimeDb { conn: Some(conn) })
    }

    fn table_exists(conn: &Connection, table: &str) -> Result<bool, String> {
        conn.query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
            [table],
            |_| Ok(()),
        )
        .optional()
        .map(|r| r.is_some())
        .map_err(|e| e.to_string())
    }

    /// The `project_links` fields `calendarVisible` reads (`toLink` defaults applied).
    pub fn project_link(&self, workspace_id: &str) -> Result<Option<ProjectLink>, String> {
        let Some(conn) = &self.conn else {
            return Ok(None);
        };
        if !Self::table_exists(conn, "project_links")? {
            return Ok(None);
        }
        conn.query_row(
            "SELECT org_id, role, state, settings_json FROM project_links WHERE workspace_id = ?",
            [workspace_id],
            |row| {
                let text = |i: usize| -> rusqlite::Result<String> {
                    Ok(match row.get_ref(i)? {
                        rusqlite::types::ValueRef::Text(t) => {
                            String::from_utf8_lossy(t).into_owned()
                        }
                        _ => String::new(),
                    })
                };
                Ok(ProjectLink {
                    org_id: text(0)?,
                    owner: text(1)? != "member",
                    active: text(2)? != "revoked",
                    calendar_scope: settings_calendar_scope(&text(3)?),
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// `GET …/calendar` body for `project_id`; `Ok(None)` = a row zod might reject (defer).
    pub fn calendar_list(
        &self,
        project_id: &str,
        include_deleted: bool,
    ) -> Result<Option<lawoss_core::jsonc::JsValue>, String> {
        match &self.conn {
            Some(conn) => crate::calendar::list_with_conflicts(conn, project_id, include_deleted)
                .map_err(|e| e.to_string()),
            None => Ok(lawoss_core::jsonc::json_parse(
                r#"{"items":[],"conflicts":[]}"#,
            )),
        }
    }

    /// `calendarOccurrences(config, workspace, from, to)` after the gate: the expanded calendar
    /// items of the project, then its dated tasks, sorted by start. `Ok(None)` = defer.
    pub fn calendar_occurrences(
        &self,
        project_id: &str,
        project_name: &str,
        from: &str,
        to: &str,
    ) -> Result<Option<lawoss_core::jsonc::JsValue>, String> {
        use lawoss_core::jsonc::{JsObject, JsValue};
        let wrap = |items: Vec<JsValue>| {
            let mut o = JsObject::default();
            o.set(
                "occurrences".encode_utf16().collect(),
                JsValue::Array(items),
            );
            JsValue::Object(o)
        };
        let Some(conn) = &self.conn else {
            return Ok(Some(wrap(Vec::new())));
        };
        let Some(JsValue::Object(body)) =
            crate::calendar::list_with_conflicts(conn, project_id, false)
                .map_err(|e| e.to_string())?
        else {
            return Ok(None);
        };
        let Some(JsValue::Array(items)) = body.get_str("items") else {
            return Ok(None);
        };
        let mut result = Vec::new();
        for item in items {
            match crate::ical::item_occurrences(item, project_name, from, to) {
                Some(found) => result.extend(found),
                None => return Ok(None),
            }
        }
        let tasks = crate::tasks::dated_tasks(conn, project_id).map_err(|e| e.to_string())?;
        let Some(found) =
            crate::tasks::task_occurrences(&tasks, project_id, project_name, from, to)
        else {
            return Ok(None);
        };
        result.extend(found);
        if crate::tasks::sort_by_start(&mut result).is_none() {
            return Ok(None);
        }
        Ok(Some(wrap(result)))
    }

    /// `exportCalendar(calendarExportItems(…), profile)` for one project; `None` defers to Node
    /// (dated tasks go through `ical_write::task_calendar`; VTIMEZONE and rejected calendars stay in Node).
    pub fn calendar_export(
        &self,
        project_id: &str,
        native: bool,
    ) -> Result<Option<String>, String> {
        use lawoss_core::jsonc::JsValue;
        let text = |o: &lawoss_core::jsonc::JsObject, k: &str| match o.get_str(k) {
            Some(JsValue::String(v)) => String::from_utf16(v).ok(),
            _ => None,
        };
        struct Owned {
            ical: String,
            status: String,
            kind: String,
            uid: String,
            start: Option<String>,
            time_zone: String,
            cutoff: Option<String>,
        }
        let mut owned: Vec<Owned> = Vec::new();
        if let Some(conn) = &self.conn {
            let Some(JsValue::Object(body)) =
                crate::calendar::list_with_conflicts(conn, project_id, false)
                    .map_err(|e| e.to_string())?
            else {
                return Ok(None);
            };
            let Some(JsValue::Array(items)) = body.get_str("items") else {
                return Ok(None);
            };
            for item in items {
                let JsValue::Object(o) = item else {
                    return Ok(None);
                };
                if !matches!(o.get_str("deletedAt"), Some(JsValue::Null) | None) {
                    continue;
                }
                let (Some(ical), Some(status), Some(kind), Some(uid), Some(time_zone)) = (
                    text(o, "ical"),
                    text(o, "status"),
                    text(o, "kind"),
                    text(o, "uid"),
                    text(o, "timeZone"),
                ) else {
                    return Ok(None);
                };
                let start = match o.get_str("start") {
                    Some(JsValue::String(v)) => {
                        Some(String::from_utf16(v).map_err(|e| e.to_string())?)
                    }
                    Some(JsValue::Null) | None => None,
                    _ => return Ok(None),
                };
                let Some(JsValue::Object(prov)) = o.get_str("provenance") else {
                    return Ok(None);
                };
                let cutoff = if text(prov, "kind").as_deref() == Some("calculated") {
                    let Some(JsValue::Object(calc)) = prov.get_str("calculation") else {
                        return Ok(None);
                    };
                    let Some(c) = text(calc, "cutoff") else {
                        return Ok(None);
                    };
                    Some(c)
                } else {
                    None
                };
                owned.push(Owned {
                    ical,
                    status,
                    kind,
                    uid,
                    start,
                    time_zone,
                    cutoff,
                });
            }
            for t in crate::tasks::dated_tasks(conn, project_id).map_err(|e| e.to_string())? {
                let Some(due) = t.due_date.as_deref().filter(|d| !d.is_empty()) else {
                    continue;
                };
                if t.status == "cancelled" {
                    continue;
                }
                let status = if t.status == "done" {
                    "completed"
                } else {
                    "active"
                };
                let Some(updated) = t.updated_ms else {
                    return Ok(None);
                };
                let Some(ical) = crate::ical_write::task_calendar(
                    &t.id,
                    &t.title,
                    &t.description,
                    due,
                    updated,
                    status,
                ) else {
                    return Ok(None);
                };
                owned.push(Owned {
                    ical,
                    status: status.to_owned(),
                    kind: "deadline".to_owned(),
                    uid: format!("task-{}@legalwork", t.id),
                    start: Some(due.to_owned()),
                    time_zone: "Europe/Berlin".to_owned(),
                    cutoff: None,
                });
            }
        }
        let items: Vec<crate::ical_write::ExportItem> = owned
            .iter()
            .map(|o| crate::ical_write::ExportItem {
                ical: &o.ical,
                status: &o.status,
                deleted: false,
                kind: &o.kind,
                uid: &o.uid,
                start: o.start.as_deref(),
                time_zone: &o.time_zone,
                cutoff: o.cutoff.as_deref(),
            })
            .collect();
        Ok(crate::ical_write::export_calendar(&items, native))
    }

    /// Raw `org_policy` row (`id = 'current'`) for the org-policy Host.
    pub fn org_policy_row(&self) -> Result<Option<OrgPolicyRow>, String> {
        let Some(conn) = &self.conn else {
            return Ok(None);
        };
        if !Self::table_exists(conn, "org_policy")? {
            return Ok(None);
        }
        conn.query_row(
            "SELECT snapshot_json, released_json, restored_json, updated_at FROM org_policy WHERE id = 'current'",
            [],
            |row| {
                Ok(OrgPolicyRow {
                    snapshot_json: row.get(0)?,
                    released_json: row.get(1)?,
                    restored_json: row.get(2)?,
                    updated_at: row.get(3)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrgPolicyRow {
    pub snapshot_json: String,
    pub released_json: String,
    pub restored_json: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProjectLink {
    pub org_id: String,
    pub owner: bool,
    pub active: bool,
    /// `settings.scope.calendar` after `projectSyncSettingsSchema`; `false` (NO_SCOPE) when the
    /// settings do not parse.
    pub calendar_scope: bool,
}

/// `parseJson(projectSyncSettingsSchema, settings_json)?.scope.calendar ?? false`.
pub fn settings_calendar_scope(text: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return false;
    };
    settings_calendar(&v).unwrap_or(false)
}

fn settings_calendar(v: &Value) -> Option<bool> {
    let o = v.as_object()?;
    if !matches!(o.get("access")?.as_str()?, "org" | "members") {
        return None;
    }
    let ids = o.get("memberIds")?.as_array()?;
    if ids.len() > 500
        || !ids.iter().all(|s| {
            s.as_str()
                .is_some_and(|s| (1..=255).contains(&s.encode_utf16().count()))
        })
    {
        return None;
    }
    let scope = o.get("scope")?.as_object()?;
    for key in ["documents", "notes", "tasks", "recordings", "metadata"] {
        scope.get(key)?.as_bool()?;
    }
    // zod `.default()` applies only to `undefined`; an explicit `null` fails the schema.
    let optional = |key: &str| match scope.get(key) {
        None => Some(None),
        Some(Value::Bool(b)) => Some(Some(*b)),
        Some(_) => None,
    };
    optional("reviews")?;
    Some(optional("calendar")?.unwrap_or(true))
}

/// `calendarVisible`: no link or an owned link shows the calendar. A member link needs the
/// connected firm account, which LAWOSS keeps off unless `LAWOSS_EIGENWELT_FIRM_SERVICES=1`
/// (`connectedTaskOrgId` returns null); with firm services on, Rust defers to Node.
pub fn calendar_visible(link: Option<&ProjectLink>, firm_services: bool) -> Outcome<bool> {
    match link {
        None => Outcome::Ok(true),
        Some(l) if l.owner => Outcome::Ok(true),
        Some(_) if firm_services => Outcome::Defer("firm services enabled"),
        // `null === link.orgId` is false for every stored link (org_id is NOT NULL text).
        Some(_) => Outcome::Ok(false),
    }
}

/// Directory that holds `runtime.sqlite` and the registry snapshot (`runtimeStorageDir`).
pub fn runtime_dir(db_path: &str) -> PathBuf {
    PathBuf::from(dirname(db_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_scope_follows_zod_defaults() {
        let base = |scope: &str| {
            format!(
                r#"{{"access":"org","memberIds":[],"scope":{{"documents":true,"notes":true,"tasks":true,"recordings":true,"metadata":true{scope}}}}}"#
            )
        };
        assert!(settings_calendar_scope(&base("")));
        assert!(!settings_calendar_scope(&base(r#","calendar":false"#)));
        assert!(!settings_calendar_scope(&base(r#","calendar":null"#)));
        assert!(!settings_calendar_scope(&base(r#","reviews":1"#)));
        assert!(!settings_calendar_scope("{"));
        assert!(!settings_calendar_scope(
            r#"{"access":"x","memberIds":[],"scope":{}}"#
        ));
    }

    #[test]
    fn member_links_hide_the_calendar_without_firm_services() {
        let link = ProjectLink {
            org_id: "o".into(),
            owner: false,
            active: true,
            calendar_scope: true,
        };
        assert_eq!(calendar_visible(Some(&link), false), Outcome::Ok(false));
        assert!(matches!(
            calendar_visible(Some(&link), true),
            Outcome::Defer(_)
        ));
        assert_eq!(calendar_visible(None, false), Outcome::Ok(true));
    }

    #[test]
    fn registry_resolves_alias_and_checks_roots() {
        let dir = std::env::temp_dir().join(format!("lawoss-reg-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("p")).unwrap();
        let root = dir.to_str().unwrap().to_owned();
        let text = serde_json::json!({
            "version": 1, "pid": 1, "generation": 1, "readOnly": false,
            "authorizedRoots": [root],
            "workspaces": [
                { "id": "ws_a", "path": format!("{root}/p"), "timekeeping": false },
                { "id": "ws_b", "path": format!("{root}/missing"), "timekeeping": false },
                { "id": "ws_c", "path": "/elsewhere", "timekeeping": false },
            ]
        })
        .to_string();
        let r = Registry::parse(&text).unwrap();
        assert!(matches!(r.resolve_workspace("rem_ws_a"), Outcome::Ok(_)));
        assert!(matches!(
            r.resolve_workspace("ws_b"),
            Outcome::Api {
                status: 404,
                code: "project_folder_unavailable",
                ..
            }
        ));
        assert!(matches!(
            r.resolve_workspace("ws_c"),
            Outcome::Api { status: 403, .. }
        ));
        assert!(matches!(
            r.resolve_workspace("nope"),
            Outcome::Api {
                status: 404,
                code: "workspace_not_found",
                ..
            }
        ));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
