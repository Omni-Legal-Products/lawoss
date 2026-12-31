//! Port of `node-diff3` 3.2.1 (MIT, `diff3Merge` with its defaults) used by
//! `apps/server/src/text-merge.ts`. The algorithm is kept step for step so that the regions,
//! and therefore every merge result, are identical to the TypeScript library.

use std::collections::HashMap;

struct Candidate {
    buffer1index: isize,
    buffer2index: isize,
    chain: Option<usize>,
}

/// `LCS(buffer1, buffer2)`: the candidate chain (indices into `arena`), Hunt–McIlroy as in node-diff3.
fn lcs<T: AsRef<str>>(buffer1: &[T], buffer2: &[T], arena: &mut Vec<Candidate>) -> usize {
    let mut classes: HashMap<&str, Vec<isize>> = HashMap::new();
    for (j, item) in buffer2.iter().enumerate() {
        classes.entry(item.as_ref()).or_default().push(j as isize);
    }
    arena.push(Candidate {
        buffer1index: -1,
        buffer2index: -1,
        chain: None,
    });
    let mut candidates: Vec<usize> = vec![0];
    let empty: Vec<isize> = Vec::new();
    for (i, item) in buffer1.iter().enumerate() {
        let indices = classes.get(item.as_ref()).unwrap_or(&empty);
        let mut r = 0usize;
        let mut c = candidates[0];
        for &j in indices {
            let mut s = r;
            while s < candidates.len() {
                if arena[candidates[s]].buffer2index < j
                    && (s == candidates.len() - 1 || arena[candidates[s + 1]].buffer2index > j)
                {
                    break;
                }
                s += 1;
            }
            if s < candidates.len() {
                arena.push(Candidate {
                    buffer1index: i as isize,
                    buffer2index: j,
                    chain: Some(candidates[s]),
                });
                let new_candidate = arena.len() - 1;
                if r == candidates.len() {
                    candidates.push(c);
                } else {
                    candidates[r] = c;
                }
                r = s + 1;
                c = new_candidate;
                if r == candidates.len() {
                    break;
                }
            }
        }
        if r == candidates.len() {
            candidates.push(c);
        } else {
            candidates[r] = c;
        }
    }
    candidates[candidates.len() - 1]
}

/// `diffIndices`: `(buffer1 start, length, buffer2 start, length)` of each mismatch, in order.
fn diff_indices<T: AsRef<str>>(buffer1: &[T], buffer2: &[T]) -> Vec<(usize, usize, usize, usize)> {
    let mut arena = Vec::new();
    let mut candidate = Some(lcs(buffer1, buffer2, &mut arena));
    let mut result = Vec::new();
    let (mut tail1, mut tail2) = (buffer1.len() as isize, buffer2.len() as isize);
    while let Some(index) = candidate {
        let current = &arena[index];
        let mismatch1 = tail1 - current.buffer1index - 1;
        let mismatch2 = tail2 - current.buffer2index - 1;
        tail1 = current.buffer1index;
        tail2 = current.buffer2index;
        if mismatch1 != 0 || mismatch2 != 0 {
            result.push((
                (tail1 + 1) as usize,
                mismatch1 as usize,
                (tail2 + 1) as usize,
                mismatch2 as usize,
            ));
        }
        candidate = current.chain;
    }
    result.reverse();
    result
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    A,
    B,
}
struct Hunk {
    ab: Side,
    o_start: usize,
    o_length: usize,
    ab_start: usize,
    ab_length: usize,
}

/// One region of `diff3Merge`: agreed tokens, or a conflict (`a`, `o`, `b`).
#[derive(Debug, PartialEq, Eq)]
pub enum Region<'t> {
    Ok(Vec<&'t str>),
    Conflict {
        a: Vec<&'t str>,
        o: Vec<&'t str>,
        b: Vec<&'t str>,
    },
}

enum Raw {
    Stable(Side3, usize, usize),
    /// `(start, end)` of `a` and `b` exactly as node-diff3 computes them; they can be negative or
    /// reversed, and `Array.prototype.slice` semantics then apply.
    Unstable {
        a: (isize, isize),
        o: (usize, usize),
        b: (isize, isize),
    },
}
#[derive(Clone, Copy)]
enum Side3 {
    A,
    O,
    B,
}

fn merge_regions<T: AsRef<str>>(a: &[T], o: &[T], b: &[T]) -> Vec<Raw> {
    let mut hunks: Vec<Hunk> = Vec::new();
    for (side, other) in [(Side::A, a), (Side::B, b)] {
        for (o_start, o_length, ab_start, ab_length) in diff_indices(o, other) {
            hunks.push(Hunk {
                ab: side,
                o_start,
                o_length,
                ab_start,
                ab_length,
            });
        }
    }
    // Array.prototype.sort is stable: equal starts keep "a" hunks before "b" hunks.
    hunks.sort_by_key(|h| h.o_start);
    let mut results = Vec::new();
    let mut curr = 0usize;
    let advance_to = |end: usize, curr: &mut usize, results: &mut Vec<Raw>| {
        if end > *curr {
            results.push(Raw::Stable(Side3::O, *curr, end - *curr));
            *curr = end;
        }
    };
    let mut queue = std::collections::VecDeque::from(hunks);
    while let Some(hunk) = queue.pop_front() {
        let region_start = hunk.o_start;
        let mut region_end = hunk.o_start + hunk.o_length;
        let mut region = vec![hunk];
        advance_to(region_start, &mut curr, &mut results);
        while let Some(next) = queue.front() {
            if next.o_start > region_end {
                break;
            }
            region_end = region_end.max(next.o_start + next.o_length);
            region.push(queue.pop_front().expect("front exists"));
        }
        if region.len() == 1 {
            let h = &region[0];
            if h.ab_length > 0 {
                results.push(Raw::Stable(
                    if h.ab == Side::A { Side3::A } else { Side3::B },
                    h.ab_start,
                    h.ab_length,
                ));
            }
        } else {
            // [abStart, abEnd, oStart, oEnd] per side, initialised like node-diff3.
            let mut bounds_a = [a.len() as isize, -1, o.len() as isize, -1];
            let mut bounds_b = [b.len() as isize, -1, o.len() as isize, -1];
            for h in &region {
                let bounds = if h.ab == Side::A {
                    &mut bounds_a
                } else {
                    &mut bounds_b
                };
                let (o_start, o_end) = (h.o_start as isize, (h.o_start + h.o_length) as isize);
                let (ab_start, ab_end) = (h.ab_start as isize, (h.ab_start + h.ab_length) as isize);
                bounds[0] = bounds[0].min(ab_start);
                bounds[1] = bounds[1].max(ab_end);
                bounds[2] = bounds[2].min(o_start);
                bounds[3] = bounds[3].max(o_end);
            }
            let (rs, re) = (region_start as isize, region_end as isize);
            let a_start = bounds_a[0] + (rs - bounds_a[2]);
            let a_end = bounds_a[1] + (re - bounds_a[3]);
            let b_start = bounds_b[0] + (rs - bounds_b[2]);
            let b_end = bounds_b[1] + (re - bounds_b[3]);
            results.push(Raw::Unstable {
                a: (a_start, a_end),
                o: (region_start, region_end),
                b: (b_start, b_end),
            });
        }
        curr = region_end;
    }
    advance_to(o.len(), &mut curr, &mut results);
    results
}

/// `diff3Merge(a, o, b)` with node-diff3 defaults (`excludeFalseConflicts: true`) on token arrays.
pub fn diff3_merge<'t>(a: &[&'t str], o: &[&'t str], b: &[&'t str]) -> Vec<Region<'t>> {
    let slice = |buffer: &[&'t str], start: isize, end: isize| -> Vec<&'t str> {
        js_slice(buffer, start, end)
    };
    let mut results = Vec::new();
    let mut ok: Vec<&'t str> = Vec::new();
    for raw in merge_regions(a, o, b) {
        match raw {
            Raw::Stable(side, start, length) => {
                let buffer = match side {
                    Side3::A => a,
                    Side3::O => o,
                    Side3::B => b,
                };
                ok.extend(slice(buffer, start as isize, (start + length) as isize));
            }
            Raw::Unstable {
                a: (as_, ae),
                o: (os, oe),
                b: (bs, be),
            } => {
                let (ac, bc) = (slice(a, as_, ae), slice(b, bs, be));
                if ac == bc {
                    ok.extend(ac);
                } else {
                    if !ok.is_empty() {
                        results.push(Region::Ok(std::mem::take(&mut ok)));
                    }
                    results.push(Region::Conflict {
                        a: ac,
                        o: slice(o, os as isize, oe as isize),
                        b: bc,
                    });
                }
            }
        }
    }
    if !ok.is_empty() {
        results.push(Region::Ok(ok));
    }
    results
}

/// `Array.prototype.slice(start, end)`: negative indices count from the end, clamped, empty when
/// the end precedes the start.
pub fn js_slice<T: Clone>(buffer: &[T], start: isize, end: isize) -> Vec<T> {
    let len = buffer.len() as isize;
    let clamp = |i: isize| if i < 0 { (len + i).max(0) } else { i.min(len) };
    let (from, to) = (clamp(start), clamp(end));
    if to <= from {
        return Vec::new();
    }
    buffer[from as usize..to as usize].to_vec()
}

#[cfg(test)]
mod tests {
    use super::js_slice;
    #[test]
    fn slice_follows_javascript() {
        let v = [1, 2, 3, 4];
        assert_eq!(js_slice(&v, -2, 4), [3, 4]);
        assert_eq!(js_slice(&v, -9, 2), [1, 2]);
        assert_eq!(js_slice(&v, 3, 1), Vec::<i32>::new());
        assert_eq!(js_slice(&v, 1, -1), [2, 3]);
        assert_eq!(js_slice(&v, 2, 99), [3, 4]);
    }
}
