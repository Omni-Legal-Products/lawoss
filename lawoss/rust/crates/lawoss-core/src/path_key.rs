//! Lexical project path keys from `apps/server/src/workspace-path-match.ts` (WP 1.3):
//! `projectPathKey`, `pathKeyWithin` and the verbatim-prefix stripping, over a port of Node's
//! `path.posix.resolve` / `path.win32.resolve` (lib/path.js, Node 24). The working directory is an
//! explicit argument instead of `process.cwd()`; per-drive `=C:` environment entries are not consulted.

use crate::text_merge::js_whitespace;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Win32,
    Posix,
}

fn is_sep_win(c: char) -> bool {
    c == '/' || c == '\\'
}
fn is_sep_posix(c: char) -> bool {
    c == '/'
}

/// Node `normalizeString`.
fn normalize_string(
    path: &[char],
    allow_above_root: bool,
    separator: char,
    is_sep: fn(char) -> bool,
) -> Vec<char> {
    let mut res: Vec<char> = Vec::new();
    let mut last_segment_length: isize = 0;
    let mut last_slash: isize = -1;
    let mut dots: i32 = 0;
    let mut code = '\0';
    let mut i: isize = 0;
    while i <= path.len() as isize {
        if (i as usize) < path.len() {
            code = path[i as usize];
        } else if is_sep(code) {
            break;
        } else {
            code = '/';
        }
        if is_sep(code) {
            if last_slash == i - 1 || dots == 1 {
                // noop
            } else if dots == 2 {
                let n = res.len();
                if n < 2 || last_segment_length != 2 || res[n - 1] != '.' || res[n - 2] != '.' {
                    if n > 2 {
                        match res.iter().rposition(|&c| c == separator) {
                            None => {
                                res.clear();
                                last_segment_length = 0;
                            }
                            Some(idx) => {
                                res.truncate(idx);
                                let last = res
                                    .iter()
                                    .rposition(|&c| c == separator)
                                    .map_or(-1, |p| p as isize);
                                last_segment_length = res.len() as isize - 1 - last;
                            }
                        }
                        last_slash = i;
                        dots = 0;
                        i += 1;
                        continue;
                    } else if n != 0 {
                        res.clear();
                        last_segment_length = 0;
                        last_slash = i;
                        dots = 0;
                        i += 1;
                        continue;
                    }
                }
                if allow_above_root {
                    if !res.is_empty() {
                        res.push(separator);
                    }
                    res.extend(['.', '.']);
                    last_segment_length = 2;
                }
            } else {
                if !res.is_empty() {
                    res.push(separator);
                }
                res.extend_from_slice(&path[(last_slash + 1) as usize..i as usize]);
                last_segment_length = i - last_slash - 1;
            }
            last_slash = i;
            dots = 0;
        } else if code == '.' && dots != -1 {
            dots += 1;
        } else {
            dots = -1;
        }
        i += 1;
    }
    res
}

/// `path.posix.resolve(...args)` with `cwd` standing in for `process.cwd()`.
pub fn posix_resolve(args: &[&str], cwd: &str) -> String {
    let mut resolved: Vec<char> = Vec::new();
    let mut absolute = false;
    let mut i = args.len() as isize - 1;
    while i >= -1 && !absolute {
        let path = if i >= 0 { args[i as usize] } else { cwd };
        i -= 1;
        if path.is_empty() {
            continue;
        }
        let mut next: Vec<char> = path.chars().collect();
        next.push('/');
        next.extend(resolved);
        resolved = next;
        absolute = path.starts_with('/');
    }
    let out: String = normalize_string(&resolved, !absolute, '/', is_sep_posix)
        .into_iter()
        .collect();
    if absolute {
        format!("/{out}")
    } else if out.is_empty() {
        ".".into()
    } else {
        out
    }
}

fn eq_ignore_case(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// `path.win32.resolve(...args)` with `cwd` standing in for `process.cwd()`.
pub fn win32_resolve(args: &[&str], cwd: &str) -> String {
    let mut resolved_device = String::new();
    let mut resolved_tail: Vec<char> = Vec::new();
    let mut resolved_absolute = false;
    let mut i = args.len() as isize - 1;
    while i >= -1 {
        let path: String = if i >= 0 {
            let p = args[i as usize];
            if p.is_empty() {
                i -= 1;
                continue;
            }
            p.to_string()
        } else if resolved_device.is_empty() {
            cwd.to_string()
        } else {
            let p: Vec<char> = cwd.chars().collect();
            let head: String = p.iter().take(2).collect();
            if head.to_lowercase() != resolved_device.to_lowercase() && p.get(2) == Some(&'\\') {
                format!("{resolved_device}\\")
            } else {
                cwd.to_string()
            }
        };
        i -= 1;
        let p: Vec<char> = path.chars().collect();
        let len = p.len();
        let mut root_end = 0;
        let mut device = String::new();
        let mut is_absolute = false;
        let code = p.first().copied().unwrap_or('\0');
        if len == 1 {
            if is_sep_win(code) {
                root_end = 1;
                is_absolute = true;
            }
        } else if is_sep_win(code) {
            is_absolute = true;
            if is_sep_win(p[1]) {
                let mut j = 2;
                let mut last = j;
                while j < len && !is_sep_win(p[j]) {
                    j += 1;
                }
                if j < len && j != last {
                    let first_part: String = p[last..j].iter().collect();
                    last = j;
                    while j < len && is_sep_win(p[j]) {
                        j += 1;
                    }
                    if j < len && j != last {
                        last = j;
                        while j < len && !is_sep_win(p[j]) {
                            j += 1;
                        }
                        if j == len || j != last {
                            let part: String = p[last..j].iter().collect();
                            if first_part != "." && first_part != "?" {
                                device = format!("\\\\{first_part}\\{part}");
                                root_end = j;
                            } else {
                                device = format!("\\\\{first_part}");
                                root_end = 4;
                            }
                        }
                    }
                }
            } else {
                root_end = 1;
            }
        } else if code.is_ascii_alphabetic() && p.get(1) == Some(&':') {
            device = p[..2].iter().collect();
            root_end = 2;
            if len > 2 && is_sep_win(p[2]) {
                is_absolute = true;
                root_end = 3;
            }
        }
        if !device.is_empty() {
            if !resolved_device.is_empty() {
                if !eq_ignore_case(&device, &resolved_device) {
                    continue;
                }
            } else {
                resolved_device = device;
            }
        }
        if resolved_absolute {
            if !resolved_device.is_empty() {
                break;
            }
        } else {
            let mut next: Vec<char> = p[root_end.min(len)..].to_vec();
            next.push('\\');
            next.extend(resolved_tail);
            resolved_tail = next;
            resolved_absolute = is_absolute;
            if is_absolute && !resolved_device.is_empty() {
                break;
            }
        }
    }
    let tail: String = normalize_string(&resolved_tail, !resolved_absolute, '\\', is_sep_win)
        .into_iter()
        .collect();
    if resolved_absolute {
        format!("{resolved_device}\\{tail}")
    } else {
        let s = format!("{resolved_device}{tail}");
        if s.is_empty() {
            ".".into()
        } else {
            s
        }
    }
}

fn starts_ci(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len()
        && s.is_char_boundary(prefix.len())
        && s[..prefix.len()].eq_ignore_ascii_case(prefix)
}

/// `stripVerbatimPrefix`.
pub fn strip_verbatim_prefix(path: &str) -> String {
    let c: Vec<char> = path.chars().collect();
    let drive = |k: usize, sep: fn(char) -> bool| {
        c.get(k).is_some_and(|x| x.is_ascii_alphabetic())
            && c.get(k + 1) == Some(&':')
            && c.get(k + 2).is_some_and(|&x| sep(x))
    };
    if starts_ci(path, "\\\\?\\UNC\\") {
        return format!("\\\\{}", &path[8..]);
    }
    if path.starts_with("\\\\?\\") && drive(4, is_sep_win) {
        return path[4..].to_string();
    }
    if starts_ci(path, "//?/UNC/") {
        return format!("//{}", &path[8..]);
    }
    if path.starts_with("//?/") && drive(4, |x| x == '/') {
        return path[4..].to_string();
    }
    path.to_string()
}

/// `String.prototype.trim`.
fn js_trim(s: &str) -> &str {
    s.trim_matches(js_whitespace)
}

/// `projectPathKey(path, { platform })`, with `cwd` for relative inputs.
pub fn project_path_key(path: &str, platform: Platform, cwd: &str) -> String {
    let stripped = strip_verbatim_prefix(js_trim(path));
    let resolved = match platform {
        Platform::Win32 => win32_resolve(&[&stripped], cwd),
        Platform::Posix => posix_resolve(&[&stripped], cwd),
    };
    let unified = if platform == Platform::Win32 {
        resolved.replace('\\', "/")
    } else {
        resolved
    };
    let c: Vec<char> = unified.chars().collect();
    let drive_root = c.len() == 3 && c[0].is_ascii_alphabetic() && c[1] == ':' && c[2] == '/';
    let trimmed = if c.len() > 1 && !drive_root {
        unified.trim_end_matches('/').to_string()
    } else {
        unified
    };
    if platform == Platform::Win32 {
        trimmed.to_lowercase()
    } else {
        trimmed
    }
}

/// `pathKeyWithin(root, child)`.
pub fn path_key_within(root: &str, child: &str) -> bool {
    if root == child {
        return true;
    }
    if root.ends_with('/') {
        child.starts_with(root)
    } else {
        child.len() > root.len() && child.starts_with(root) && child.as_bytes()[root.len()] == b'/'
    }
}

/// `path.posix.normalize(path)`.
pub fn posix_normalize(path: &str) -> String {
    if path.is_empty() {
        return ".".into();
    }
    let absolute = path.starts_with('/');
    let trailing = path.ends_with('/');
    let c: Vec<char> = path.chars().collect();
    let mut out: String = normalize_string(&c, !absolute, '/', is_sep_posix)
        .into_iter()
        .collect();
    if out.is_empty() {
        if absolute {
            return "/".into();
        }
        return if trailing { "./".into() } else { ".".into() };
    }
    if trailing {
        out.push('/');
    }
    if absolute {
        format!("/{out}")
    } else {
        out
    }
}

/// `path.posix.join(...args)`.
pub fn posix_join(args: &[&str]) -> String {
    let joined = args
        .iter()
        .filter(|a| !a.is_empty())
        .copied()
        .collect::<Vec<_>>()
        .join("/");
    if joined.is_empty() {
        return ".".into();
    }
    posix_normalize(&joined)
}
