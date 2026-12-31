//! Port of `apps/server/src/text-merge.ts`: line-then-word three-way merge of notes.

use crate::diff3::{diff3_merge, Region};

/// `mergeableText(path)`: `.md`, `.markdown`, `.txt` (case-insensitive).
pub fn mergeable_text(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    [".md", ".markdown", ".txt"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

/// `MERGEABLE_TEXT_MAX_BYTES`.
pub const MERGEABLE_TEXT_MAX_BYTES: usize = 2 * 1024 * 1024;

/// JavaScript `\s` (ECMAScript WhiteSpace + LineTerminator), not Rust's Unicode `White_Space`:
/// it includes U+FEFF and excludes U+0085.
pub fn js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// `text.match(/[^\n]*\n|[^\n]+$/g) ?? []`: lines with their line breaks.
fn lines(text: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find('\n') {
        parts.push(&rest[..=at]);
        rest = &rest[at + 1..];
    }
    if !rest.is_empty() {
        parts.push(rest);
    }
    parts
}

/// `text.match(/\n|[^\S\n]+|\S+/g) ?? []`: each line break, runs of other whitespace, words.
fn words(text: &str) -> Vec<&str> {
    #[derive(PartialEq, Clone, Copy)]
    enum Kind {
        Break,
        Space,
        Word,
    }
    let kind = |c: char| {
        if c == '\n' {
            Kind::Break
        } else if js_whitespace(c) {
            Kind::Space
        } else {
            Kind::Word
        }
    };
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut current: Option<Kind> = None;
    for (at, c) in text.char_indices() {
        let k = kind(c);
        match current {
            Some(prev) if prev == k && k != Kind::Break => {}
            Some(_) => {
                parts.push(&text[start..at]);
                start = at;
            }
            None => start = at,
        }
        current = Some(k);
    }
    if current.is_some() {
        parts.push(&text[start..]);
    }
    parts
}

type Within = fn(&str, &str, &str) -> Option<String>;

fn merge_parts(
    mine: &[&str],
    base: &[&str],
    theirs: &[&str],
    within: Option<Within>,
) -> Option<String> {
    let mut merged = String::new();
    for region in diff3_merge(mine, base, theirs) {
        match region {
            Region::Ok(tokens) => merged.extend(tokens),
            Region::Conflict { a, o, b } => {
                let inner = within?(&a.concat(), &o.concat(), &b.concat())?;
                merged.push_str(&inner);
            }
        }
    }
    Some(merged)
}

fn merge_words(a: &str, o: &str, b: &str) -> Option<String> {
    merge_parts(&words(a), &words(o), &words(b), None)
}

/// `mergeText(base, mine, theirs)`: merged text, or `None` when both changed the same words.
pub fn merge_text(base: &str, mine: &str, theirs: &str) -> Option<String> {
    if mine == theirs || theirs == base {
        return Some(mine.to_owned());
    }
    if mine == base {
        return Some(theirs.to_owned());
    }
    merge_parts(
        &lines(mine),
        &lines(base),
        &lines(theirs),
        Some(merge_words),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_like_git_and_then_by_words() {
        assert_eq!(
            merge_text("a\nb\nc\n", "A\nb\nc\n", "a\nb\nC\n").as_deref(),
            Some("A\nb\nC\n")
        );
        // The same paragraph (one line) changed in different words.
        assert_eq!(
            merge_text("one two three\n", "ONE two three\n", "one two THREE\n").as_deref(),
            Some("ONE two THREE\n")
        );
        assert_eq!(merge_text("one two\n", "x two\n", "y two\n"), None);
        assert_eq!(merge_text("same", "mine", "same").as_deref(), Some("mine"));
        assert_eq!(
            merge_text("same", "same", "theirs").as_deref(),
            Some("theirs")
        );
    }

    #[test]
    fn splits_like_the_javascript_regexes() {
        assert_eq!(lines("a\n\nb"), ["a\n", "\n", "b"]);
        assert_eq!(lines(""), Vec::<&str>::new());
        assert_eq!(
            words("a  b\n\n\u{A0}c\u{85}d"),
            ["a", "  ", "b", "\n", "\n", "\u{A0}", "c\u{85}d"]
        );
        assert!(mergeable_text("Note.MD") && mergeable_text("x.txt") && !mergeable_text("x.docx"));
    }
}
