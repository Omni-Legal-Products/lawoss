//! `yaml` 2.8.2 `parse/lexer.js` for a complete input (`incomplete = false`, so `atEnd` is always
//! true and the lexer never suspends). Lexemes are UTF-16 strings; the synthetic tokens are the
//! same control characters as in `cst.js` (`\x02` document, `\x18` flow end, `\x1f` scalar).

pub const BOM: u16 = 0xFEFF;
pub const DOCUMENT: u16 = 0x02;
pub const FLOW_END: u16 = 0x18;
pub const SCALAR: u16 = 0x1F;

const SP: u16 = 32;
const TAB: u16 = 9;
const NL: u16 = 10;
const CR: u16 = 13;

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Stream,
    Doc,
    Flow,
}

fn is_empty(ch: Option<u16>) -> bool {
    matches!(ch, None | Some(SP | NL | CR | TAB))
}

fn is_hex(c: Option<u16>) -> bool {
    c.is_some_and(|c| c < 128 && (c as u8).is_ascii_hexdigit())
}

fn is_tag_char(c: u16) -> bool {
    c < 128 && ((c as u8).is_ascii_alphanumeric() || b"-#;/?:@&=+$_.!~*'()".contains(&(c as u8)))
}

fn is_flow_indicator(c: Option<u16>) -> bool {
    matches!(c, Some(44 | 91 | 93 | 123 | 125))
}

fn is_not_anchor_char(c: Option<u16>) -> bool {
    match c {
        None => true,
        Some(c) => matches!(c, SP | 44 | 91 | 93 | 123 | 125 | NL | CR | TAB),
    }
}

struct Lexer<'a> {
    buf: &'a [u16],
    pos: usize,
    block_scalar_indent: i64,
    block_scalar_keep: bool,
    flow_key: bool,
    flow_level: i64,
    indent_next: i64,
    indent_value: i64,
    out: Vec<Vec<u16>>,
}

/// `new Lexer().lex(source)` collected.
pub fn lex(source: &[u16]) -> Vec<Vec<u16>> {
    let mut l = Lexer {
        buf: source,
        pos: 0,
        block_scalar_indent: -1,
        block_scalar_keep: false,
        flow_key: false,
        flow_level: 0,
        indent_next: 0,
        indent_value: 0,
        out: Vec::new(),
    };
    let mut next = State::Stream;
    while l.has_chars(1) {
        next = l.parse_next(next);
    }
    l.out
}

impl Lexer<'_> {
    fn at(&self, i: i64) -> Option<u16> {
        if i < 0 {
            None
        } else {
            self.buf.get(i as usize).copied()
        }
    }
    fn char_at(&self, n: i64) -> Option<u16> {
        self.at(self.pos as i64 + n)
    }
    fn has_chars(&self, n: usize) -> bool {
        self.pos + n <= self.buf.len()
    }
    fn index_of(&self, c: u16, from: usize) -> i64 {
        self.buf
            .get(from..)
            .and_then(|s| s.iter().position(|x| *x == c))
            .map_or(-1, |p| (p + from) as i64)
    }
    fn yield_tok(&mut self, s: &[u16]) {
        self.out.push(s.to_vec());
    }
    fn substr(&self, start: usize, n: usize) -> &[u16] {
        let s = start.min(self.buf.len());
        let e = (start + n).min(self.buf.len());
        &self.buf[s..e]
    }

    fn at_line_end(&self) -> bool {
        let mut i = self.pos as i64;
        let mut ch = self.at(i);
        while ch == Some(SP) || ch == Some(TAB) {
            i += 1;
            ch = self.at(i);
        }
        if ch.is_none() || ch == Some(35) || ch == Some(NL) {
            return true;
        }
        if ch == Some(CR) {
            return self.at(i + 1) == Some(NL);
        }
        false
    }

    fn continue_scalar(&self, offset: i64) -> i64 {
        let mut ch = self.at(offset);
        if self.indent_next > 0 {
            let mut indent = 0i64;
            while ch == Some(SP) {
                indent += 1;
                ch = self.at(indent + offset);
            }
            if ch == Some(CR) {
                let next = self.at(indent + offset + 1);
                if next == Some(NL) {
                    return offset + indent + 1;
                }
            }
            return if ch == Some(NL) || indent >= self.indent_next {
                offset + indent
            } else {
                -1
            };
        }
        if ch == Some(45) || ch == Some(46) {
            let dt: Vec<u16> = (0..3).filter_map(|k| self.at(offset + k)).collect();
            if (dt == [45, 45, 45] || dt == [46, 46, 46]) && is_empty(self.at(offset + 3)) {
                return -1;
            }
        }
        offset
    }

    /// `getLine()` (atEnd: never null).
    fn get_line(&self) -> Vec<u16> {
        let mut end = self.index_of(NL, self.pos);
        if end == -1 {
            return self.buf[self.pos.min(self.buf.len())..].to_vec();
        }
        if self.at(end - 1) == Some(CR) {
            end -= 1;
        }
        let e = (end as usize).max(self.pos);
        self.buf[self.pos..e].to_vec()
    }

    fn peek(&self, n: usize) -> Vec<u16> {
        self.substr(self.pos, n).to_vec()
    }

    fn parse_next(&mut self, next: State) -> State {
        match next {
            State::Stream => self.parse_stream(),
            State::Doc => self.parse_document(),
            State::Flow => self.parse_flow_collection(),
        }
    }

    fn parse_stream(&mut self) -> State {
        let mut line = self.get_line();
        if line.first() == Some(&BOM) {
            self.push_count(1);
            line.remove(0);
        }
        if line.first() == Some(&37) {
            let mut dir_end = line.len() as i64;
            let find = |from: usize| -> i64 {
                line.get(from..)
                    .and_then(|s| s.iter().position(|c| *c == 35))
                    .map_or(-1, |p| (p + from) as i64)
            };
            let mut cs = find(0);
            while cs != -1 {
                let ch = if cs >= 1 {
                    line.get(cs as usize - 1).copied()
                } else {
                    None
                };
                if ch == Some(SP) || ch == Some(TAB) {
                    dir_end = cs - 1;
                    break;
                }
                cs = find(cs as usize + 1);
            }
            loop {
                let ch = if dir_end >= 1 {
                    line.get(dir_end as usize - 1).copied()
                } else {
                    None
                };
                if ch == Some(SP) || ch == Some(TAB) {
                    dir_end -= 1;
                } else {
                    break;
                }
            }
            let n = self.push_count(dir_end.max(0) as usize) + self.push_spaces(true);
            self.push_count(line.len().saturating_sub(n));
            // `this.pushNewline()` without `yield*` in the library: a no-op.
            return State::Stream;
        }
        if self.at_line_end() {
            let sp = self.push_spaces(true);
            self.push_count(line.len().saturating_sub(sp));
            self.push_newline();
            return State::Stream;
        }
        self.yield_tok(&[DOCUMENT]);
        self.parse_line_start()
    }

    fn parse_line_start(&mut self) -> State {
        let ch = self.char_at(0);
        if ch == Some(45) || ch == Some(46) {
            let s = self.peek(3);
            if (s == [45, 45, 45] || s == [46, 46, 46]) && is_empty(self.char_at(3)) {
                self.push_count(3);
                self.indent_value = 0;
                self.indent_next = 0;
                return if s == [45, 45, 45] {
                    State::Doc
                } else {
                    State::Stream
                };
            }
        }
        self.indent_value = self.push_spaces(false) as i64;
        if self.indent_next > self.indent_value && !is_empty(self.char_at(1)) {
            self.indent_next = self.indent_value;
        }
        self.parse_block_start()
    }

    fn parse_block_start(&mut self) -> State {
        let ch0 = self.char_at(0);
        let ch1 = self.char_at(1);
        if matches!(ch0, Some(45 | 63 | 58)) && is_empty(ch1) {
            let n = self.push_count(1) + self.push_spaces(true);
            self.indent_next = self.indent_value + 1;
            self.indent_value += n as i64;
            return self.parse_block_start();
        }
        State::Doc
    }

    fn parse_document(&mut self) -> State {
        self.push_spaces(true);
        let line = self.get_line();
        let mut n = self.push_indicators();
        match line.get(n).copied() {
            Some(35) | None => {
                if line.get(n).is_some() {
                    self.push_count(line.len() - n);
                }
                self.push_newline();
                self.parse_line_start()
            }
            Some(123 | 91) => {
                self.push_count(1);
                self.flow_key = false;
                self.flow_level = 1;
                State::Flow
            }
            Some(125 | 93) => {
                self.push_count(1);
                State::Doc
            }
            Some(42) => {
                self.push_until(is_not_anchor_char);
                State::Doc
            }
            Some(34 | 39) => self.parse_quoted_scalar(),
            Some(124 | 62) => {
                n += self.parse_block_scalar_header();
                n += self.push_spaces(true);
                self.push_count(line.len().saturating_sub(n));
                self.push_newline();
                self.parse_block_scalar()
            }
            _ => self.parse_plain_scalar(),
        }
    }

    fn parse_flow_collection(&mut self) -> State {
        let mut indent: i64 = -1;
        loop {
            let nl = self.push_newline();
            let mut sp;
            if nl > 0 {
                sp = self.push_spaces(false);
                indent = sp as i64;
                self.indent_value = indent;
            } else {
                sp = 0;
            }
            sp += self.push_spaces(true);
            if nl + sp == 0 {
                break;
            }
        }
        let line = self.get_line();
        let starts = |p: &[u16]| line.starts_with(p);
        if (indent != -1 && indent < self.indent_next && line.first() != Some(&35))
            || (indent == 0
                && (starts(&[45, 45, 45]) || starts(&[46, 46, 46]))
                && is_empty(line.get(3).copied()))
        {
            let at_flow_end_marker = indent == self.indent_next - 1
                && self.flow_level == 1
                && matches!(line.first(), Some(93 | 125));
            if !at_flow_end_marker {
                self.flow_level = 0;
                self.yield_tok(&[FLOW_END]);
                return self.parse_line_start();
            }
        }
        let mut n = 0;
        while line.get(n) == Some(&44) {
            n += self.push_count(1);
            n += self.push_spaces(true);
            self.flow_key = false;
        }
        n += self.push_indicators();
        match line.get(n).copied() {
            None => State::Flow,
            Some(35) => {
                self.push_count(line.len() - n);
                State::Flow
            }
            Some(123 | 91) => {
                self.push_count(1);
                self.flow_key = false;
                self.flow_level += 1;
                State::Flow
            }
            Some(125 | 93) => {
                self.push_count(1);
                self.flow_key = true;
                self.flow_level -= 1;
                if self.flow_level != 0 {
                    State::Flow
                } else {
                    State::Doc
                }
            }
            Some(42) => {
                self.push_until(is_not_anchor_char);
                State::Flow
            }
            Some(34 | 39) => {
                self.flow_key = true;
                self.parse_quoted_scalar()
            }
            Some(58) => {
                let next = self.char_at(1);
                if self.flow_key || is_empty(next) || next == Some(44) {
                    self.flow_key = false;
                    self.push_count(1);
                    self.push_spaces(true);
                    return State::Flow;
                }
                self.flow_key = false;
                self.parse_plain_scalar()
            }
            _ => {
                self.flow_key = false;
                self.parse_plain_scalar()
            }
        }
    }

    fn parse_quoted_scalar(&mut self) -> State {
        let quote = self.char_at(0).expect("quote");
        let mut end = self.index_of(quote, self.pos + 1);
        if quote == 39 {
            while end != -1 && self.at(end + 1) == Some(39) {
                end = self.index_of(39, (end + 2) as usize);
            }
        } else {
            while end != -1 {
                let mut n = 0;
                while self.at(end - 1 - n) == Some(92) {
                    n += 1;
                }
                if n % 2 == 0 {
                    break;
                }
                end = self.index_of(34, (end + 1) as usize);
            }
        }
        // `qb = buffer.substring(0, end)` (negative → 0).
        let qb_len = end.max(0) as usize;
        let qb_index = |from: i64| -> i64 {
            let from = from.max(0) as usize;
            if from >= qb_len {
                return -1;
            }
            self.buf[from..qb_len]
                .iter()
                .position(|c| *c == NL)
                .map_or(-1, |p| (p + from) as i64)
        };
        let mut nl = qb_index(self.pos as i64);
        if nl != -1 {
            while nl != -1 {
                let cs = self.continue_scalar(nl + 1);
                if cs == -1 {
                    break;
                }
                nl = qb_index(cs);
            }
            if nl != -1 {
                let prev_cr = nl >= 1 && (nl as usize - 1) < qb_len && self.at(nl - 1) == Some(CR);
                end = nl - if prev_cr { 2 } else { 1 };
            }
        }
        if end == -1 {
            end = self.buf.len() as i64;
        }
        self.push_to_index((end + 1).max(0) as usize, false);
        if self.flow_level != 0 {
            State::Flow
        } else {
            State::Doc
        }
    }

    fn parse_block_scalar_header(&mut self) -> usize {
        self.block_scalar_indent = -1;
        self.block_scalar_keep = false;
        let mut i = self.pos as i64;
        loop {
            i += 1;
            let ch = self.at(i);
            match ch {
                Some(43) => self.block_scalar_keep = true,
                Some(c @ 49..=57) => self.block_scalar_indent = i64::from(c - 48) - 1,
                Some(45) => {}
                _ => break,
            }
        }
        self.push_until(|ch| is_empty(ch) || ch == Some(35))
    }

    fn parse_block_scalar(&mut self) -> State {
        let mut nl: i64 = self.pos as i64 - 1;
        let mut indent: i64 = 0;
        let mut i = self.pos as i64;
        let mut ch;
        loop {
            ch = self.at(i);
            let Some(c) = ch else { break };
            match c {
                SP => indent += 1,
                NL => {
                    nl = i;
                    indent = 0;
                }
                CR if self.at(i + 1) == Some(NL) => {}
                _ => break,
            }
            i += 1;
        }
        if indent >= self.indent_next {
            if self.block_scalar_indent == -1 {
                self.indent_next = indent;
            } else {
                self.indent_next = self.block_scalar_indent
                    + if self.indent_next == 0 {
                        1
                    } else {
                        self.indent_next
                    };
            }
            loop {
                let cs = self.continue_scalar(nl + 1);
                if cs == -1 {
                    break;
                }
                nl = self.index_of(NL, cs as usize);
                if nl == -1 {
                    break;
                }
            }
            if nl == -1 {
                nl = self.buf.len() as i64;
            }
        }
        let mut i = nl + 1;
        let mut ch = self.at(i);
        while ch == Some(SP) {
            i += 1;
            ch = self.at(i);
        }
        if ch == Some(TAB) {
            while matches!(ch, Some(TAB | SP | CR | NL)) {
                i += 1;
                ch = self.at(i);
            }
            nl = i - 1;
        } else if !self.block_scalar_keep {
            loop {
                let mut i = nl - 1;
                let mut ch = self.at(i);
                if ch == Some(CR) {
                    i -= 1;
                    ch = self.at(i);
                }
                let last_char = i;
                while ch == Some(SP) {
                    i -= 1;
                    ch = self.at(i);
                }
                if ch == Some(NL) && i >= self.pos as i64 && i + 1 + indent > last_char {
                    nl = i;
                } else {
                    break;
                }
            }
        }
        self.yield_tok(&[SCALAR]);
        self.push_to_index((nl + 1).max(0) as usize, true);
        self.parse_line_start()
    }

    fn parse_plain_scalar(&mut self) -> State {
        let in_flow = self.flow_level > 0;
        let mut end = self.pos as i64 - 1;
        let mut i = self.pos as i64 - 1;
        loop {
            i += 1;
            let Some(mut ch) = self.at(i) else { break };
            if ch == 58 {
                let next = self.at(i + 1);
                if is_empty(next) || (in_flow && is_flow_indicator(next)) {
                    break;
                }
                end = i;
            } else if is_empty(Some(ch)) {
                let mut next = self.at(i + 1);
                if ch == CR {
                    if next == Some(NL) {
                        i += 1;
                        ch = NL;
                        next = self.at(i + 1);
                    } else {
                        end = i;
                    }
                }
                if next == Some(35) || (in_flow && is_flow_indicator(next)) {
                    break;
                }
                if ch == NL {
                    let cs = self.continue_scalar(i + 1);
                    if cs == -1 {
                        break;
                    }
                    i = i.max(cs - 2);
                }
            } else {
                if in_flow && is_flow_indicator(Some(ch)) {
                    break;
                }
                end = i;
            }
        }
        self.yield_tok(&[SCALAR]);
        self.push_to_index((end + 1).max(0) as usize, true);
        if in_flow {
            State::Flow
        } else {
            State::Doc
        }
    }

    fn push_count(&mut self, n: usize) -> usize {
        if n > 0 {
            let s = self.substr(self.pos, n).to_vec();
            self.yield_tok(&s);
            self.pos += n;
            return n;
        }
        0
    }

    fn push_to_index(&mut self, i: usize, allow_empty: bool) -> usize {
        let e = i.min(self.buf.len());
        let s: Vec<u16> = if self.pos < e {
            self.buf[self.pos..e].to_vec()
        } else {
            Vec::new()
        };
        if !s.is_empty() {
            self.yield_tok(&s);
            self.pos += s.len();
            s.len()
        } else {
            if allow_empty {
                self.yield_tok(&[]);
            }
            0
        }
    }

    fn push_indicators(&mut self) -> usize {
        match self.char_at(0) {
            Some(33) => self.push_tag() + self.push_spaces(true) + self.push_indicators(),
            Some(38) => {
                self.push_until(is_not_anchor_char)
                    + self.push_spaces(true)
                    + self.push_indicators()
            }
            Some(45 | 63 | 58) => {
                let in_flow = self.flow_level > 0;
                let ch1 = self.char_at(1);
                if is_empty(ch1) || (in_flow && is_flow_indicator(ch1)) {
                    if !in_flow {
                        self.indent_next = self.indent_value + 1;
                    } else if self.flow_key {
                        self.flow_key = false;
                    }
                    return self.push_count(1) + self.push_spaces(true) + self.push_indicators();
                }
                0
            }
            _ => 0,
        }
    }

    fn push_tag(&mut self) -> usize {
        if self.char_at(1) == Some(60) {
            let mut i = self.pos as i64 + 2;
            let mut ch = self.at(i);
            while !is_empty(ch) && ch != Some(62) {
                i += 1;
                ch = self.at(i);
            }
            let to = if ch == Some(62) { i + 1 } else { i };
            self.push_to_index(to as usize, false)
        } else {
            let mut i = self.pos as i64 + 1;
            let mut ch = self.at(i);
            while let Some(c) = ch {
                if is_tag_char(c) {
                    i += 1;
                    ch = self.at(i);
                } else if c == 37 && is_hex(self.at(i + 1)) && is_hex(self.at(i + 2)) {
                    i += 3;
                    ch = self.at(i);
                } else {
                    break;
                }
            }
            self.push_to_index(i as usize, false)
        }
    }

    fn push_newline(&mut self) -> usize {
        let ch = self.char_at(0);
        if ch == Some(NL) {
            self.push_count(1)
        } else if ch == Some(CR) && self.char_at(1) == Some(NL) {
            self.push_count(2)
        } else {
            0
        }
    }

    fn push_spaces(&mut self, allow_tabs: bool) -> usize {
        let mut i = self.pos as i64 - 1;
        loop {
            i += 1;
            let ch = self.at(i);
            if !(ch == Some(SP) || (allow_tabs && ch == Some(TAB))) {
                break;
            }
        }
        let n = (i - self.pos as i64) as usize;
        if n > 0 {
            let s = self.substr(self.pos, n).to_vec();
            self.yield_tok(&s);
            self.pos = i as usize;
        }
        n
    }

    fn push_until(&mut self, test: impl Fn(Option<u16>) -> bool) -> usize {
        let mut i = self.pos as i64;
        let mut ch = self.at(i);
        while !test(ch) {
            i += 1;
            ch = self.at(i);
        }
        self.push_to_index(i as usize, false)
    }
}
