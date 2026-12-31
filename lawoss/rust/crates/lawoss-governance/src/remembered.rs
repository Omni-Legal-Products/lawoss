//! `apps/server/src/remembered-approvals.ts`: opaque key hashes per workspace in
//! `<runtime storage>/remembered-approvals.sqlite` (mode 0600), same schema and statements.

use rusqlite::{params, Connection};
use std::path::Path;
use std::sync::Mutex;

#[derive(Debug)]
pub struct StoreError(pub String);

impl<E: std::fmt::Display> From<E> for StoreError {
    fn from(e: E) -> Self {
        StoreError(e.to_string())
    }
}

/// Keys are opaque hashes; request bodies, credentials and commands stay out of this database.
pub trait RememberedApprovalStore: Send + Sync {
    fn has(&self, workspace_id: &str, key_hash: &str) -> Result<bool, StoreError>;
    fn remember(&self, workspace_id: &str, key_hash: &str) -> Result<(), StoreError>;
    fn forget(&self, workspace_id: Option<&str>) -> Result<(), StoreError>;
    fn close(&self);
}

const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS remembered_approvals (workspace_id TEXT NOT NULL, key_hash TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(workspace_id, key_hash))";
const LOOKUP: &str =
    "SELECT 1 AS found FROM remembered_approvals WHERE workspace_id = ? AND key_hash = ?";
const INSERT: &str = "INSERT OR IGNORE INTO remembered_approvals (workspace_id, key_hash, created_at) VALUES (?, ?, ?)";
const REMOVE: &str = "DELETE FROM remembered_approvals WHERE workspace_id = ?";

pub struct SqliteStore {
    db: Mutex<Option<Connection>>,
}

impl SqliteStore {
    /// `openRememberedApprovalStore`: `directory` is `runtimeStorageDir(config)`.
    pub fn open(directory: &Path) -> Result<Self, StoreError> {
        std::fs::create_dir_all(directory)?;
        let path = directory.join("remembered-approvals.sqlite");
        let db = Connection::open(&path)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
        }
        db.execute_batch(SCHEMA)?;
        Ok(SqliteStore {
            db: Mutex::new(Some(db)),
        })
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T, StoreError> {
        let guard = self.db.lock().map_err(|_| StoreError("poisoned".into()))?;
        let db = guard
            .as_ref()
            .ok_or_else(|| StoreError("database is closed".into()))?;
        Ok(f(db)?)
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

impl RememberedApprovalStore for SqliteStore {
    fn has(&self, workspace_id: &str, key_hash: &str) -> Result<bool, StoreError> {
        self.with(|db| {
            let mut st = db.prepare_cached(LOOKUP)?;
            st.exists(params![workspace_id, key_hash])
        })
    }
    fn remember(&self, workspace_id: &str, key_hash: &str) -> Result<(), StoreError> {
        self.with(|db| {
            db.prepare_cached(INSERT)?
                .execute(params![workspace_id, key_hash, now_ms()])
                .map(|_| ())
        })
    }
    fn forget(&self, workspace_id: Option<&str>) -> Result<(), StoreError> {
        self.with(|db| match workspace_id {
            None => db.execute_batch("DELETE FROM remembered_approvals"),
            Some(w) => db.prepare_cached(REMOVE)?.execute(params![w]).map(|_| ()),
        })
    }
    fn close(&self) {
        if let Ok(mut g) = self.db.lock() {
            g.take();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roundtrip() {
        let dir = std::env::temp_dir().join(format!("lawoss-remembered-{}", std::process::id()));
        let s = SqliteStore::open(&dir).unwrap();
        assert!(!s.has("w", "k").unwrap());
        s.remember("w", "k").unwrap();
        s.remember("w", "k").unwrap();
        s.remember("v", "k").unwrap();
        assert!(s.has("w", "k").unwrap());
        s.forget(Some("w")).unwrap();
        assert!(!s.has("w", "k").unwrap() && s.has("v", "k").unwrap());
        s.forget(None).unwrap();
        assert!(!s.has("v", "k").unwrap());
        s.close();
        assert!(s.has("v", "k").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod visibility {
    use super::*;
    /// A second connection must see a remembered key right away (no transaction left open).
    #[test]
    fn other_connection_sees_writes() {
        let dir =
            std::env::temp_dir().join(format!("lawoss-remembered-vis-{}", std::process::id()));
        let s = SqliteStore::open(&dir).unwrap();
        assert!(!s.has("w", "k").unwrap());
        s.remember("w", "k").unwrap();
        let other = Connection::open(dir.join("remembered-approvals.sqlite")).unwrap();
        let n: i64 = other
            .query_row("SELECT COUNT(*) FROM remembered_approvals", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(n, 1, "write not visible to another connection");
        s.forget(Some("w")).unwrap();
        let n: i64 = other
            .query_row("SELECT COUNT(*) FROM remembered_approvals", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(n, 0, "forget not visible to another connection");
        s.close();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
