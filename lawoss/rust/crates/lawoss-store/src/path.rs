//! Node `path.posix` semantics used by the store (`resolve`, `relative`, `isAbsolute`, `dirname`,
//! `basename`, `join`). Strings, not `PathBuf`: the TS code compares strings, so must we.

/// `path.posix.resolve(...parts)` with absolute inputs (the store never resolves against cwd).
pub fn resolve(parts: &[&str]) -> String {
    let mut segments: Vec<&str> = Vec::new();
    let start = parts.iter().rposition(|p| p.starts_with('/')).unwrap_or(0);
    for part in &parts[start..] {
        for seg in part.split('/') {
            match seg {
                "" | "." => {}
                ".." => {
                    segments.pop();
                }
                s => segments.push(s),
            }
        }
    }
    format!("/{}", segments.join("/"))
}

pub fn is_absolute(p: &str) -> bool {
    p.starts_with('/')
}

fn segs(p: &str) -> Vec<&str> {
    p.split('/').filter(|s| !s.is_empty()).collect()
}

/// `path.posix.relative(from, to)`.
pub fn relative(from: &str, to: &str) -> String {
    let (f, t) = (resolve(&[from]), resolve(&[to]));
    if f == t {
        return String::new();
    }
    let (fs, ts) = (segs(&f), segs(&t));
    let common = fs.iter().zip(&ts).take_while(|(a, b)| a == b).count();
    let mut out: Vec<&str> = vec![".."; fs.len() - common];
    out.extend(&ts[common..]);
    out.join("/")
}

/// `path.posix.dirname` for resolved absolute paths.
pub fn dirname(p: &str) -> String {
    match p.rfind('/') {
        Some(0) | None => "/".into(),
        Some(i) => p[..i].into(),
    }
}

/// `path.posix.basename` for resolved absolute paths.
pub fn basename(p: &str) -> String {
    p.rsplit('/').next().unwrap_or("").into()
}

/// `isPathWithin` from `lawoss/path-within.ts`.
pub fn is_path_within(root: &str, candidate: &str) -> bool {
    let rel = relative(root, candidate);
    rel.is_empty() || (!is_absolute(&rel) && rel != ".." && !rel.starts_with("../"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn node_semantics() {
        assert_eq!(resolve(&["/a/b", "../c/./d/"]), "/a/c/d");
        assert_eq!(resolve(&["/a", "/x/.."]), "/");
        assert_eq!(resolve(&["/", "../../x"]), "/x");
        assert_eq!(resolve(&["/a/b", ""]), "/a/b");
        assert_eq!(relative("/a/b", "/a/c/d"), "../c/d");
        assert_eq!(relative("/", "/a"), "a");
        assert_eq!(relative("/a/b", "/a"), "..");
        assert_eq!(dirname("/a"), "/");
        assert!(is_path_within("/a", "/a/b") && !is_path_within("/a", "/ab"));
    }
}
