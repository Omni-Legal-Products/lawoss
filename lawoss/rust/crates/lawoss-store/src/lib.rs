//! LAWOSS file-store core, WP 2.2 (docs/rust/PORTING.md). POSIX hosts only for now; Windows
//! (`win32` path rules, share roots in `canonical-path.ts`) is tracked as a follow-up in PORTING.md.
pub mod calendar;
pub mod ical;
pub mod ical_recur;
pub mod ical_write;
pub mod ical_zone;
pub mod path;
pub mod runtime;
pub mod tasks;
pub mod write;

use path::{basename, dirname, is_path_within, relative, resolve};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io;

/// Mirrors the TS outcomes: `ApiError(status, code)` or a Node errno that the TS code rethrows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    Api { status: u16, code: &'static str },
    Io(String),
}
impl StoreError {
    pub fn to_json(&self) -> Value {
        match self {
            StoreError::Api { status, code } => json!({ "status": status, "code": code }),
            StoreError::Io(code) => json!({ "io": code }),
        }
    }
}
const INVALID_PATH: StoreError = StoreError::Api {
    status: 400,
    code: "invalid_path",
};

pub fn errno_name(e: &io::Error) -> String {
    let name = match e.raw_os_error() {
        Some(libc::ENOENT) => "ENOENT",
        Some(libc::ENOTDIR) => "ENOTDIR",
        Some(libc::ELOOP) => "ELOOP",
        Some(libc::EACCES) => "EACCES",
        Some(libc::ENAMETOOLONG) => "ENAMETOOLONG",
        Some(libc::EPERM) => "EPERM",
        Some(libc::EISDIR) => "EISDIR",
        Some(libc::EEXIST) => "EEXIST",
        Some(libc::ENOTEMPTY) => "ENOTEMPTY",
        Some(n) => return format!("errno{n}"),
        // Node rejects NUL bytes before the syscall (ERR_INVALID_ARG_VALUE).
        None => "ERR_INVALID_ARG_VALUE",
    };
    name.into()
}

fn realpath(p: &str) -> io::Result<String> {
    if p.contains('\0') {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "nul"));
    }
    let real = std::fs::canonicalize(p)?;
    real.into_os_string()
        .into_string()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "non-utf8"))
}

fn lstat_exists(p: &str) -> io::Result<bool> {
    if p.contains('\0') {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "nul"));
    }
    match std::fs::symlink_metadata(p) {
        Ok(_) => Ok(true),
        Err(e) if e.raw_os_error() == Some(libc::ENOENT) => Ok(false),
        Err(e) => Err(e),
    }
}

#[derive(Debug, Default, Clone, Copy)]
pub struct PathOptions {
    pub allow_root: bool,
    pub preserve_leaf: bool,
}

/// `resolveWorkspaceFilePath` (lawoss/filesystem-boundary.ts).
pub fn resolve_workspace_file_path(
    root: &str,
    child: &str,
    options: PathOptions,
) -> Result<String, StoreError> {
    let canonical_root = realpath(root).map_err(|e| StoreError::Io(errno_name(&e)))?;
    let requested = resolve(&[root, child]);
    if !is_path_within(&resolve(&[root]), &requested)
        && !is_path_within(&canonical_root, &requested)
    {
        return Err(INVALID_PATH);
    }
    let mut cursor = requested.clone();
    let mut missing: Vec<String> = Vec::new();
    loop {
        match lstat_exists(&cursor) {
            Ok(true) => break,
            Ok(false) => {}
            Err(e) if e.raw_os_error() == Some(libc::ENOTDIR) => return Err(INVALID_PATH),
            Err(e) => return Err(StoreError::Io(errno_name(&e))),
        }
        let parent = dirname(&cursor);
        if parent == cursor {
            return Err(INVALID_PATH);
        }
        missing.insert(0, basename(&cursor));
        cursor = parent;
    }
    let canonical_ancestor = realpath(&cursor).map_err(|_| INVALID_PATH)?;
    let mut parts: Vec<&str> = vec![&canonical_ancestor];
    parts.extend(missing.iter().map(String::as_str));
    let candidate = resolve(&parts);
    if !is_path_within(&canonical_root, &candidate)
        || (!options.allow_root && candidate == canonical_root)
    {
        return Err(INVALID_PATH);
    }
    if options.preserve_leaf && requested != resolve(&[root]) {
        let parent = resolve_workspace_file_path(
            root,
            &dirname(&requested),
            PathOptions {
                allow_root: true,
                preserve_leaf: false,
            },
        )?;
        let leaf = basename(&requested);
        return Ok(resolve(&[&parent, &leaf]));
    }
    Ok(candidate)
}

/// `recheckWorkspaceFilePath`.
pub fn recheck_workspace_file_path(
    root: &str,
    child: &str,
    approved: &str,
) -> Result<(), StoreError> {
    if resolve_workspace_file_path(root, child, PathOptions::default())? != approved {
        return Err(StoreError::Api {
            status: 409,
            code: "path_changed",
        });
    }
    Ok(())
}

fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

/// JS `part.replace(/:.*$/, "")`: earliest colon whose remainder holds no line terminator.
fn strip_stream(part: &str) -> &str {
    let tail_start = part
        .rfind(is_line_terminator)
        .map(|i| i + part[i..].chars().next().unwrap().len_utf8())
        .unwrap_or(0);
    match part[tail_start..].find(':') {
        Some(i) => &part[..tail_start + i],
        None => part,
    }
}

/// `isSensitiveWorkspacePath`.
pub fn is_sensitive_workspace_path(path: &str) -> bool {
    let lowered = path.replace('\\', "/").to_lowercase();
    let parts: Vec<&str> = lowered
        .split('/')
        .map(|p| strip_stream(p).trim_end_matches(['.', ' ']))
        .collect();
    let env_like =
        |p: &str| p == ".env" || (p.starts_with(".env.") && !p[5..].contains(is_line_terminator));
    const NAMES: [&str; 6] = [
        ".npmrc",
        ".netrc",
        "auth.json",
        "credentials.json",
        "opencode.json",
        "opencode.jsonc",
    ];
    if parts.iter().any(|p| env_like(p) || NAMES.contains(p)) {
        return true;
    }
    if let Some(i) = parts.iter().position(|p| *p == ".opencode") {
        let tail = &parts[i + 1..];
        return !(tail.first() == Some(&"legalwork")
            && matches!(tail.get(1), Some(&"inbox") | Some(&"outbox")));
    }
    false
}

/// `viewerProtectedPaths`: precomputed guard for one workspace.
pub struct ViewerGuard {
    root: String,
    canonical_root: String,
    metadata: Option<String>,
    documents: Vec<String>,
    configured: HashSet<String>,
}

impl ViewerGuard {
    pub fn new(root: &str) -> Result<Self, StoreError> {
        let canonical_root = realpath(root).map_err(|e| StoreError::Io(errno_name(&e)))?;
        let allow_root = PathOptions {
            allow_root: true,
            preserve_leaf: false,
        };
        let metadata = resolve_workspace_file_path(root, ".opencode", allow_root).ok();
        let mut documents = Vec::new();
        if let Some(meta) = &metadata {
            for area in ["inbox", "outbox"] {
                if let Ok(location) = resolve_workspace_file_path(
                    root,
                    &format!(".opencode/legalwork/{area}"),
                    PathOptions::default(),
                ) {
                    if location == resolve(&[meta, "legalwork", area]) {
                        documents.push(location);
                    }
                }
            }
        }
        let mut names: Vec<String> = std::fs::read_dir(&canonical_root)
            .map_err(|e| StoreError::Io(errno_name(&e)))?
            .filter_map(|e| e.ok()?.file_name().into_string().ok())
            .filter(|n| is_sensitive_workspace_path(n))
            .collect();
        names.extend(
            [
                ".opencode/opencode.json",
                ".opencode/opencode.jsonc",
                ".opencode/legalwork.json",
            ]
            .map(String::from),
        );
        let configured = names
            .iter()
            .filter_map(|n| resolve_workspace_file_path(root, n, PathOptions::default()).ok())
            .collect();
        Ok(Self {
            root: root.into(),
            canonical_root,
            metadata,
            documents,
            configured,
        })
    }

    pub fn is_protected(&self, path: &str, child: Option<&str>) -> bool {
        let private_metadata = self.metadata.as_deref().is_some_and(|m| {
            is_path_within(m, path) && !self.documents.iter().any(|d| is_path_within(d, path))
        });
        private_metadata
            || self.configured.contains(path)
            || is_sensitive_workspace_path(&relative(&self.canonical_root, path))
            || child.is_some_and(|c| {
                is_sensitive_workspace_path(&relative(
                    &resolve(&[&self.root]),
                    &resolve(&[&self.root, c]),
                ))
            })
    }
}

/// `resolveReadableWorkspaceFilePath`.
pub fn resolve_readable_workspace_file_path(
    root: &str,
    child: &str,
    viewer: bool,
    options: PathOptions,
) -> Result<String, StoreError> {
    let path = resolve_workspace_file_path(root, child, options)?;
    if viewer && ViewerGuard::new(root)?.is_protected(&path, Some(child)) {
        return Err(StoreError::Api {
            status: 403,
            code: "forbidden",
        });
    }
    Ok(path)
}

/// `WorkspaceRoots` from project-storage-paths.ts.
#[derive(Debug, Clone, Default)]
pub struct WorkspaceRoots {
    pub path: String,
    pub content_path: Option<String>,
    pub previous_path: Option<String>,
}

fn is_support(p: &str) -> bool {
    let rest = p
        .strip_prefix(".opencode")
        .or_else(|| p.strip_prefix(".legalwork"));
    rest.is_some_and(|r| r.is_empty() || r.starts_with('/') || r.starts_with('\\'))
}
fn inside(root: &str, p: &str) -> bool {
    let s = relative(root, p);
    s != ".." && !s.starts_with("../") && !path::is_absolute(&s)
}
fn content_path(w: &WorkspaceRoots) -> &str {
    w.content_path
        .as_deref()
        .filter(|c| !c.is_empty())
        .unwrap_or(&w.path)
}

/// `workspaceFileRoot` from @legalwork/types/workspace (relative files).
pub fn relative_workspace_file_root<'a>(w: &'a WorkspaceRoots, file: &str) -> &'a str {
    let n = file.replace('\\', "/");
    let n = n.strip_prefix("./").unwrap_or(&n);
    if is_support(n) {
        &w.path
    } else {
        content_path(w)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedFile {
    pub path: String,
    pub root: String,
    pub relative_path: String,
    pub reference: String,
}

/// `resolveWorkspaceFile` from project-storage-paths.ts.
pub fn resolve_workspace_file(
    w: &WorkspaceRoots,
    file: &str,
    allow_root: bool,
) -> Result<ResolvedFile, StoreError> {
    if file.is_empty() || file.contains('\0') {
        return Err(INVALID_PATH);
    }
    let engine = resolve(&[&w.path]);
    let content = resolve(&[content_path(w)]);
    let (root, suffix) = if path::is_absolute(file) {
        let absolute = resolve(&[file]);
        let mut roots: Vec<String> = vec![content.clone(), engine.clone()];
        if let Some(prev) = w.previous_path.as_deref().filter(|p| !p.is_empty()) {
            roots.push(resolve(&[prev]));
        }
        let mut seen = HashSet::new();
        roots.retain(|r| seen.insert(r.clone()));
        roots.sort_by_key(|a| std::cmp::Reverse(a.len()));
        let Some(matched) = roots.into_iter().find(|c| inside(c, &absolute)) else {
            return Err(StoreError::Api {
                status: 403,
                code: "file_access_denied",
            });
        };
        let suffix = relative(&matched, &absolute);
        (
            if is_support(&suffix) {
                engine.clone()
            } else {
                matched
            },
            suffix,
        )
    } else {
        let root = resolve(&[relative_workspace_file_root(w, file)]);
        let suffix = relative(&root, &resolve(&[&root, file]));
        (root, suffix)
    };
    let p = resolve(&[&root, &suffix]);
    if (suffix.is_empty() && !allow_root) || !inside(&root, &p) {
        return Err(INVALID_PATH);
    }
    let reference = if root == engine && engine != content && !is_support(&suffix) {
        p.clone()
    } else if suffix.is_empty() {
        ".".into()
    } else {
        suffix.clone()
    };
    Ok(ResolvedFile {
        path: p,
        root,
        relative_path: suffix,
        reference,
    })
}
