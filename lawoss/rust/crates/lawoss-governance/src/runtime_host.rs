//! The real `org_policy_state::Host` for the Rust server (WP 2.2): reads the `org_policy` row of
//! the Node server's `runtime.sqlite` and the Eigenwelt connection the way
//! `readEigenweltConnection` does under LAWOSS defaults.
//!
//! Read-only by design. Node stays the only writer of `runtime.sqlite`, so `write_row` and
//! `notify` are recorded instead of applied (`pending_writes`); a native route that would write
//! must defer to Node. With `LAWOSS_EIGENWELT_ACCOUNT=1` the stored account would be read and
//! tokens refreshed; that path is not ported, so `open` refuses and callers defer.
use crate::org_policy::Scope;
use crate::org_policy_state::{Connection, Host, Row};
use lawoss_core::jsonc::JsValue;
use rusqlite::{Connection as Sqlite, OpenFlags, OptionalExtension};
use std::path::Path;
use std::time::Duration;

pub struct RuntimeHost {
    db: Option<Sqlite>,
    pub pending_writes: Vec<Row>,
    pub notified: Vec<Vec<Scope>>,
    pub back_office_changed: bool,
    /// Node throws on a database error; the caller must defer when this is set.
    pub read_failed: bool,
}

/// `LAWOSS_EIGENWELT_ACCOUNT=1` (lawoss/commercial-services.ts).
pub fn eigenwelt_account_enabled() -> bool {
    std::env::var("LAWOSS_EIGENWELT_ACCOUNT").as_deref() == Ok("1")
}

impl RuntimeHost {
    /// `None` = not equivalent to Node here (account enabled or the database is unreadable).
    pub fn open(path: &Path, account_enabled: bool) -> Option<RuntimeHost> {
        if account_enabled {
            return None;
        }
        let db = if path.exists() {
            let db = Sqlite::open_with_flags(
                path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .ok()?;
            db.busy_timeout(Duration::from_millis(2000)).ok()?;
            Some(db)
        } else {
            None
        };
        Some(RuntimeHost {
            db,
            pending_writes: Vec::new(),
            notified: Vec::new(),
            back_office_changed: false,
            read_failed: false,
        })
    }

    fn row(&self) -> rusqlite::Result<Option<Row>> {
        let Some(db) = &self.db else { return Ok(None) };
        let exists = db
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'org_policy'",
                [],
                |_| Ok(()),
            )
            .optional()?
            .is_some();
        if !exists {
            return Ok(None);
        }
        db.query_row(
            "SELECT snapshot_json, released_json, restored_json, updated_at FROM org_policy WHERE id = 'current'",
            [],
            |r| {
                Ok(Row {
                    snapshot_json: r.get(0)?,
                    released_json: r.get(1)?,
                    restored_json: r.get(2)?,
                    updated_at: r.get::<_, Option<f64>>(3)?.unwrap_or(0.0),
                })
            },
        )
        .optional()
    }
}

impl Host for RuntimeHost {
    /// `readEigenweltConnection` with the account disabled: every field empty.
    async fn connection(&mut self) -> Connection {
        Connection {
            platform_token: None,
            org_id: None,
            platform_url: None,
            data_access: None,
        }
    }
    /// `ensureFreshPlatformToken` fails without a stored connection.
    async fn fresh_token(&mut self) -> Option<String> {
        None
    }
    /// Never reached without a token; a throwing request in Node terms.
    async fn fetch(
        &mut self,
        _url: &str,
        _etag: Option<&str>,
    ) -> Result<(u16, Option<JsValue>), ()> {
        Err(())
    }
    fn read_row(&mut self) -> Option<Row> {
        self.row().unwrap_or_else(|_| {
            self.read_failed = true;
            None
        })
    }
    fn write_row(&mut self, row: Row) {
        self.pending_writes.push(row);
    }
    fn now(&self) -> f64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0.0, |d| d.as_millis() as f64)
    }
    fn notify(&mut self, scopes: &[Scope]) {
        self.notified.push(scopes.to_vec());
    }
    fn back_office_policy_changed(&mut self) {
        self.back_office_changed = true;
    }
}
