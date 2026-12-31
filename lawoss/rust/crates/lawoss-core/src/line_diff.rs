//! Port of `packages/types/src/line-diff.ts` `lineChanges` (WP 1.3). Works on UTF-16 code units so
//! lone surrogates compare exactly as in JavaScript.

/// Added/removed line counts, or `None` when the changed block is too large to diff (> 4 000 000 cells).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LineChanges {
    pub added: usize,
    pub removed: usize,
}

/// `text.replace(/\r\n/g, "\n").match(/[^\n]*\n|[^\n]+$/g) ?? []`, empty text → no lines.
fn lines(text: &[u16]) -> Vec<Vec<u16>> {
    let mut norm = Vec::with_capacity(text.len());
    let mut i = 0;
    while i < text.len() {
        if text[i] == 13 && text.get(i + 1) == Some(&10) {
            i += 1;
            continue;
        }
        norm.push(text[i]);
        i += 1;
    }
    let mut out = Vec::new();
    let mut start = 0;
    for (k, &c) in norm.iter().enumerate() {
        if c == 10 {
            out.push(norm[start..=k].to_vec());
            start = k + 1;
        }
    }
    if start < norm.len() {
        out.push(norm[start..].to_vec());
    }
    out
}

pub fn line_changes(before: &[u16], after: &[u16]) -> Option<LineChanges> {
    let (a, b) = (lines(before), lines(after));
    let (mut start, mut end_a, mut end_b) = (0, a.len(), b.len());
    while start < end_a && start < end_b && a[start] == b[start] {
        start += 1;
    }
    while end_a > start && end_b > start && a[end_a - 1] == b[end_b - 1] {
        end_a -= 1;
        end_b -= 1;
    }
    let (removed, added) = (end_a - start, end_b - start);
    if removed == 0 || added == 0 {
        return Some(LineChanges { added, removed });
    }
    if (removed as f64) * (added as f64) > 4_000_000.0 {
        return None;
    }
    let mut row = vec![0u32; added + 1];
    for line in &a[start..end_a] {
        let mut diagonal = 0;
        for j in 1..=added {
            let previous = row[j];
            row[j] = if *line == b[start + j - 1] {
                diagonal + 1
            } else {
                row[j].max(row[j - 1])
            };
            diagonal = previous;
        }
    }
    let common = row[added] as usize;
    Some(LineChanges {
        added: added - common,
        removed: removed - common,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn u(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }
    #[test]
    fn counts() {
        assert_eq!(
            line_changes(&u(""), &u("a")),
            Some(LineChanges {
                added: 1,
                removed: 0
            })
        );
        assert_eq!(
            line_changes(&u("a\nb\nc"), &u("a\r\nx\nc")),
            Some(LineChanges {
                added: 1,
                removed: 1
            })
        );
        assert_eq!(
            line_changes(&u("a"), &u("a\n")),
            Some(LineChanges {
                added: 1,
                removed: 1
            })
        );
    }
}
