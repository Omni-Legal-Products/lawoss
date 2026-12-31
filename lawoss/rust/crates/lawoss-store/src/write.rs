//! Atomic writes and per-file write locks (WP 2.2), ported from `file-write-lock.ts`,
//! `lawoss/advance-mtime.ts`, `lawoss/conditional-text-write.ts` and the write protocol of
//! `routes/files.ts` (`POST /files/raw`, file-session writes).
//!
//! Filesystem calls are synchronous (`std::fs`); async hosts run them in `spawn_blocking` while
//! holding a [`FileLocks`] guard. One deliberate difference: the temporary file is `fsync`ed before
//! `rename`, so a crash cannot leave a renamed but empty document (the bytes on disk are the same).
use crate::path::{basename, dirname, is_path_within, relative, resolve};
use crate::{
    errno_name, recheck_workspace_file_path, resolve_workspace_file_path, PathOptions, StoreError,
};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn io_err(e: io::Error) -> StoreError {
    StoreError::Io(errno_name(&e))
}

/// `canonicalFilePath`: realpath, resolving aliases even when trailing components do not exist yet.
pub fn canonical_file_path(p: &str) -> Result<String, StoreError> {
    match fs::canonicalize(p) {
        Ok(real) => real
            .into_os_string()
            .into_string()
            .map_err(|_| StoreError::Io("EILSEQ".into())),
        Err(e) if matches!(e.raw_os_error(), Some(libc::ENOENT) | Some(libc::ENOTDIR)) => {
            let parent = dirname(p);
            if parent == p {
                return Ok(resolve(&[p]));
            }
            Ok(resolve(&[&canonical_file_path(&parent)?, &basename(p)]))
        }
        Err(e) => Err(io_err(e)),
    }
}

/// Per-canonical-path async write locks (`withFileWriteLock` / `withFileWriteLocks`).
/// Several paths are locked in sorted order, so opposite-direction moves cannot deadlock.
#[derive(Default, Clone)]
pub struct FileLocks {
    map: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
}

/// Held for the duration of one write; released (and the entry pruned) on drop.
pub struct FileWriteGuard {
    locks: FileLocks,
    keys: Vec<String>,
    guards: Vec<tokio::sync::OwnedMutexGuard<()>>,
}

impl FileLocks {
    pub async fn lock(&self, paths: &[&str]) -> Result<FileWriteGuard, StoreError> {
        let keys: BTreeSet<String> = paths
            .iter()
            .map(|p| canonical_file_path(p))
            .collect::<Result<_, _>>()?;
        let keys: Vec<String> = keys.into_iter().collect();
        // A cancelled waiter may already hold earlier paths. Keep the pruning
        // guard alive across every await, including the first one.
        let mut guard = FileWriteGuard {
            locks: self.clone(),
            guards: Vec::with_capacity(keys.len()),
            keys,
        };
        for key in &guard.keys {
            let m = self
                .map
                .lock()
                .expect("lock map")
                .entry(key.clone())
                .or_default()
                .clone();
            guard.guards.push(m.lock_owned().await);
        }
        Ok(guard)
    }
    /// Number of live lock entries (tests: entries never leak).
    pub fn len(&self) -> usize {
        self.map.lock().expect("lock map").len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Drop for FileWriteGuard {
    fn drop(&mut self) {
        self.guards.clear();
        let mut map = self.locks.map.lock().expect("lock map");
        for key in &self.keys {
            // Only this map and no waiter/holder reference the mutex any more.
            if map.get(key).is_some_and(|m| Arc::strong_count(m) == 1) {
                map.remove(key);
            }
        }
    }
}

fn mtime_ms(meta: &fs::Metadata) -> f64 {
    match meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
    {
        Some(d) => d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6,
        None => 0.0,
    }
}

/// `fileRevision`: `${Math.floor(mtimeMs)}:${size}`.
pub fn file_revision(meta: &fs::Metadata) -> String {
    format!("{}:{}", mtime_ms(meta).floor() as i64, meta.len())
}

/// `statWithAdvancedMtime`: a rewrite within the same clock tick must still change the revision.
pub fn stat_with_advanced_mtime(
    p: &str,
    before_mtime_ms: Option<f64>,
) -> Result<fs::Metadata, StoreError> {
    let after = fs::metadata(p).map_err(io_err)?;
    let Some(before) = before_mtime_ms else {
        return Ok(after);
    };
    if mtime_ms(&after).floor() > before.floor() {
        return Ok(after);
    }
    let target = UNIX_EPOCH + Duration::from_millis(before.floor() as u64 + 1);
    let file = File::options().write(true).open(p).map_err(io_err)?;
    file.set_times(fs::FileTimes::new().set_modified(target))
        .map_err(io_err)?;
    fs::metadata(p).map_err(io_err)
}

static COUNTER: AtomicU64 = AtomicU64::new(0);
fn temp_name(target: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{target}.tmp-{:x}-{:x}-{n:x}", std::process::id(), nanos)
}

/// File mode for the replacement: `None` = default (0o666 & umask, as Node `writeFile`).
#[derive(Debug, Clone, Copy)]
pub enum ModePolicy {
    Default,
    Fixed(u32),
}

/// Write `bytes` to a fresh sibling temp file (`O_EXCL`), fsync, optional `check`, then `rename`
/// over `target`. The temp file is always removed on failure.
pub fn atomic_replace(
    target: &str,
    bytes: &[u8],
    mode: ModePolicy,
    check: impl FnOnce() -> Result<(), StoreError>,
) -> Result<(), StoreError> {
    replace_via(target, &temp_name(target), bytes, mode, check)
}

fn replace_via(
    target: &str,
    tmp: &str,
    bytes: &[u8],
    mode: ModePolicy,
    check: impl FnOnce() -> Result<(), StoreError>,
) -> Result<(), StoreError> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    if let ModePolicy::Fixed(m) = mode {
        opts.mode(m);
    }
    // A failed exclusive create gives us no ownership of the existing path.
    let mut f = opts.open(tmp).map_err(io_err)?;
    let result = (|| {
        f.write_all(bytes).map_err(io_err)?;
        if let ModePolicy::Fixed(m) = mode {
            // `mode` at creation is masked by umask; the TS code chmods explicitly.
            f.set_permissions(fs::Permissions::from_mode(m))
                .map_err(io_err)?;
        }
        f.sync_all().map_err(io_err)?;
        drop(f);
        check()?;
        fs::rename(tmp, target).map_err(io_err)
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}

#[derive(Debug, Clone, PartialEq)]
pub enum WriteOutcome {
    Written {
        revision: String,
        bytes: u64,
        updated_at_ms: f64,
    },
    Conflict {
        current_revision: Option<String>,
    },
}

/// File-session write (`routes/files.ts`, `POST …/files/session/:id/write`), run under the lock:
/// recheck the approved path, compare `If-Match` revision, create parents, replace atomically,
/// advance mtime. `approved` is the canonical path returned before approval.
pub fn write_file_session_entry(
    root: &str,
    rel: &str,
    approved: &str,
    bytes: &[u8],
    if_match: Option<&str>,
    force: bool,
) -> Result<WriteOutcome, StoreError> {
    recheck_workspace_file_path(root, rel, approved)?;
    let before = fs::metadata(approved).ok();
    let current = before.as_ref().map(file_revision);
    if !force {
        if let Some(expected) = if_match {
            if current.as_deref() != Some(expected) {
                return Ok(WriteOutcome::Conflict {
                    current_revision: current,
                });
            }
        }
    }
    fs::create_dir_all(dirname(approved)).map_err(io_err)?;
    atomic_replace(approved, bytes, ModePolicy::Default, || Ok(()))?;
    let after = stat_with_advanced_mtime(approved, before.as_ref().map(mtime_ms))?;
    Ok(WriteOutcome::Written {
        revision: file_revision(&after),
        bytes: after.len(),
        updated_at_ms: mtime_ms(&after),
    })
}

/// `POST /workspace/:id/files/raw` core: same as above, but the conflict test is on
/// `baseUpdatedAt` (exact mtimeMs), a directory target is invalid, and `createOnly` refuses.
pub fn write_file_content(
    root: &str,
    rel: &str,
    approved: &str,
    bytes: &[u8],
    base_updated_at: Option<f64>,
    force: bool,
    create_only: bool,
) -> Result<WriteOutcome, StoreError> {
    recheck_workspace_file_path(root, rel, approved)?;
    let before = fs::metadata(approved).ok();
    if before.as_ref().is_some_and(|m| !m.is_file()) {
        return Err(StoreError::Api {
            status: 400,
            code: "invalid_path",
        });
    }
    if create_only && before.is_some() {
        return Err(StoreError::Api {
            status: 409,
            code: "file_exists",
        });
    }
    let before_ms = before.as_ref().map(mtime_ms);
    if let (false, Some(b), Some(base)) = (force, before_ms, base_updated_at) {
        if b != base {
            return Err(StoreError::Api {
                status: 409,
                code: "conflict",
            });
        }
    }
    fs::create_dir_all(dirname(approved)).map_err(io_err)?;
    atomic_replace(approved, bytes, ModePolicy::Default, || Ok(()))?;
    let after = stat_with_advanced_mtime(approved, before_ms)?;
    Ok(WriteOutcome::Written {
        revision: file_revision(&after),
        bytes: after.len(),
        updated_at_ms: mtime_ms(&after),
    })
}

/// `writeConditionalText`. `expected`: `None` = unconditional, `Some(None)` = must not exist,
/// `Some(Some(text))` = current text must equal it. Callers serialise via [`FileLocks`].
/// Text decoding of `okf.config` (BOM/UTF-16) is not ported yet: such files are refused as a conflict
/// unless plain UTF-8 (documented in PORTING.md).
pub fn write_conditional_text(
    root: &str,
    requested: &str,
    content: &str,
    expected: Option<Option<&str>>,
) -> Result<(), StoreError> {
    let target = resolve_workspace_file_path(root, requested, PathOptions::default())?;
    let check = || -> Result<(), StoreError> {
        recheck_workspace_file_path(root, requested, &target)?;
        let Some(expected) = expected else {
            return Ok(());
        };
        let canonical_root = fs::canonicalize(root)
            .map_err(io_err)?
            .to_string_lossy()
            .into_owned();
        let logical = resolve(&[root, requested]);
        let base = if is_path_within(&resolve(&[root]), &logical) {
            resolve(&[root])
        } else {
            canonical_root.clone()
        };
        let rel = relative(&base, &logical);
        let mut cursor = canonical_root;
        for part in rel.split(['/', '\\']) {
            cursor = resolve(&[&cursor, part]);
            match fs::symlink_metadata(&cursor) {
                Ok(m) if m.file_type().is_symlink() => {
                    return Err(StoreError::Api {
                        status: 400,
                        code: "invalid_path",
                    })
                }
                Ok(_) => {}
                Err(e) if e.raw_os_error() == Some(libc::ENOENT) => {}
                Err(e) => return Err(io_err(e)),
            }
        }
        let actual = match fs::read(&target) {
            Ok(b) => Some(String::from_utf8_lossy(&b).into_owned()),
            Err(e) if e.raw_os_error() == Some(libc::ENOENT) => None,
            Err(e) => return Err(io_err(e)),
        };
        if actual.as_deref() != expected {
            return Err(StoreError::Api {
                status: 409,
                code: "conflict",
            });
        }
        Ok(())
    };
    check()?;
    fs::create_dir_all(dirname(&target)).map_err(io_err)?;
    let mode = match fs::metadata(&target) {
        Ok(m) => ModePolicy::Fixed(m.permissions().mode() & 0o777),
        Err(e) if e.raw_os_error() == Some(libc::ENOENT) => {
            if expected.is_none() {
                ModePolicy::Default
            } else {
                ModePolicy::Fixed(0o600)
            }
        }
        Err(e) => return Err(io_err(e)),
    };
    atomic_replace(&target, content.as_bytes(), mode, check)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    fn tmpdir(name: &str) -> String {
        let d = std::env::temp_dir().join(format!("lawoss-write-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        fs::canonicalize(d).unwrap().to_string_lossy().into_owned()
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 8)]
    async fn concurrent_if_match_writers_have_exactly_one_winner_per_revision() {
        let root = tmpdir("race");
        let file = format!("{root}/spis.md");
        fs::write(&file, "v0").unwrap();
        let rev0 = file_revision(&fs::metadata(&file).unwrap());
        let locks = FileLocks::default();
        let wins = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for i in 0..32 {
            let (locks, root, file, rev0, wins) = (
                locks.clone(),
                root.clone(),
                file.clone(),
                rev0.clone(),
                wins.clone(),
            );
            tasks.push(tokio::spawn(async move {
                let _g = locks.lock(&[&file]).await.unwrap();
                let out = write_file_session_entry(
                    &root,
                    "spis.md",
                    &file,
                    format!("{i:02}").as_bytes(),
                    Some(&rev0),
                    false,
                )
                .unwrap();
                if matches!(out, WriteOutcome::Written { .. }) {
                    wins.fetch_add(1, Ordering::SeqCst);
                }
            }));
        }
        for t in tasks {
            t.await.unwrap();
        }
        assert_eq!(wins.load(Ordering::SeqCst), 1);
        assert!(locks.is_empty(), "lock entries leaked");
        let leftovers: Vec<_> = fs::read_dir(&root)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .collect();
        assert!(leftovers.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn opposite_direction_locks_do_not_deadlock() {
        let root = tmpdir("deadlock");
        let (a, b) = (format!("{root}/a"), format!("{root}/b"));
        let locks = FileLocks::default();
        let mut tasks = Vec::new();
        for i in 0..200 {
            let (locks, a, b) = (locks.clone(), a.clone(), b.clone());
            tasks.push(tokio::spawn(async move {
                let paths: [&str; 2] = if i % 2 == 0 { [&a, &b] } else { [&b, &a] };
                let _g = locks.lock(&paths).await.unwrap();
                tokio::task::yield_now().await;
            }));
        }
        tokio::time::timeout(Duration::from_secs(10), async {
            for t in tasks {
                t.await.unwrap();
            }
        })
        .await
        .expect("deadlock");
        assert!(locks.is_empty());
        fs::remove_dir(root).unwrap();
    }

    #[tokio::test]
    async fn cancelling_partial_lock_releases_and_prunes_acquired_paths() {
        let root = tmpdir("cancel");
        let (a, b) = (format!("{root}/a"), format!("{root}/b"));
        let locks = FileLocks::default();
        let held = locks.lock(&[&b]).await.unwrap();
        let paths = [a.as_str(), b.as_str()];
        tokio::select! {
            biased;
            _ = locks.lock(&paths) => panic!("second lock must block"),
            _ = async { assert_eq!(locks.len(), 2) } => (),
        }
        assert_eq!(locks.len(), 1);
        drop(held);
        assert!(locks.is_empty());
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn fractional_mtime_advance_still_changes_equal_size_revision() {
        let root = tmpdir("fractional");
        let file = format!("{root}/a.txt");
        let tick = UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let write_at = |bytes: &[u8], micros| {
            let mut f = File::create(&file).unwrap();
            f.write_all(bytes).unwrap();
            f.set_times(fs::FileTimes::new().set_modified(tick + Duration::from_micros(micros)))
                .unwrap();
        };
        write_at(b"v1", 200);
        let before = fs::metadata(&file).unwrap();
        write_at(b"v2", 700);
        let after = stat_with_advanced_mtime(&file, Some(mtime_ms(&before))).unwrap();
        assert!(mtime_ms(&after).floor() > mtime_ms(&before).floor());
        assert_ne!(file_revision(&after), file_revision(&before));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn content_save_timestamp_is_a_valid_next_precondition() {
        let root = tmpdir("roundtrip");
        let file = format!("{root}/a.txt");
        let save = |base| write_file_content(&root, "a.txt", &file, b"x", base, false, false);
        let WriteOutcome::Written { updated_at_ms, .. } = save(None).unwrap() else {
            panic!("first save failed")
        };
        assert_eq!(updated_at_ms, mtime_ms(&fs::metadata(&file).unwrap()));
        save(Some(updated_at_ms)).unwrap();
        assert!(matches!(
            save(Some(updated_at_ms)),
            Err(StoreError::Api { status: 409, .. })
        ));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_exclusive_create_preserves_the_other_writers_temp() {
        let root = tmpdir("collision");
        let file = format!("{root}/a.txt");
        let tmp = temp_name(&file);
        fs::write(&tmp, b"owned").unwrap();
        assert!(replace_via(&file, &tmp, b"new", ModePolicy::Default, || Ok(())).is_err());
        assert_eq!(fs::read(&tmp).unwrap(), b"owned");
        assert!(!std::path::Path::new(&file).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn same_tick_rewrite_changes_revision_and_failed_check_leaves_no_temp() {
        let root = tmpdir("tick");
        let file = format!("{root}/a.txt");
        fs::write(&file, "1234").unwrap();
        let before = fs::metadata(&file).unwrap();
        let out = write_file_session_entry(&root, "a.txt", &file, b"abcd", None, false).unwrap();
        assert!(matches!(out, WriteOutcome::Written { .. }));
        assert_ne!(
            file_revision(&fs::metadata(&file).unwrap()),
            file_revision(&before)
        );
        let err = atomic_replace(&file, b"zzz", ModePolicy::Default, || {
            Err(StoreError::Api {
                status: 409,
                code: "conflict",
            })
        });
        assert!(err.is_err());
        assert_eq!(fs::read(&file).unwrap(), b"abcd");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
