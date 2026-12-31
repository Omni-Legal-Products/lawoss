//! `yaml` 2.8.2 `parse/cst.js` + `parse/parser.js`: lexemes → CST tokens.

use super::lexer::{lex, BOM, DOCUMENT, FLOW_END, SCALAR};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ty {
    ByteOrderMark,
    DocMode,
    FlowErrorEnd,
    Scalar,
    DocStart,
    DocEnd,
    Newline,
    SeqItemInd,
    ExplicitKeyInd,
    MapValueInd,
    FlowMapStart,
    FlowMapEnd,
    FlowSeqStart,
    FlowSeqEnd,
    Comma,
    Space,
    Comment,
    DirectiveLine,
    Alias,
    Anchor,
    Tag,
    SingleQuotedScalar,
    DoubleQuotedScalar,
    BlockScalarHeader,
    // Composite / special tokens
    Directive,
    Error,
    Document,
    BlockScalar,
    BlockMap,
    BlockSeq,
    FlowCollection,
    None,
}

impl Ty {
    pub fn name(self) -> &'static str {
        match self {
            Ty::ByteOrderMark => "byte-order-mark",
            Ty::DocMode => "doc-mode",
            Ty::FlowErrorEnd => "flow-error-end",
            Ty::Scalar => "scalar",
            Ty::DocStart => "doc-start",
            Ty::DocEnd => "doc-end",
            Ty::Newline => "newline",
            Ty::SeqItemInd => "seq-item-ind",
            Ty::ExplicitKeyInd => "explicit-key-ind",
            Ty::MapValueInd => "map-value-ind",
            Ty::FlowMapStart => "flow-map-start",
            Ty::FlowMapEnd => "flow-map-end",
            Ty::FlowSeqStart => "flow-seq-start",
            Ty::FlowSeqEnd => "flow-seq-end",
            Ty::Comma => "comma",
            Ty::Space => "space",
            Ty::Comment => "comment",
            Ty::DirectiveLine => "directive-line",
            Ty::Alias => "alias",
            Ty::Anchor => "anchor",
            Ty::Tag => "tag",
            Ty::SingleQuotedScalar => "single-quoted-scalar",
            Ty::DoubleQuotedScalar => "double-quoted-scalar",
            Ty::BlockScalarHeader => "block-scalar-header",
            Ty::Directive => "directive",
            Ty::Error => "error",
            Ty::Document => "document",
            Ty::BlockScalar => "block-scalar",
            Ty::BlockMap => "block-map",
            Ty::BlockSeq => "block-seq",
            Ty::FlowCollection => "flow-collection",
            Ty::None => "",
        }
    }
}

/// `cst.tokenType(source)`.
pub fn token_type(s: &[u16]) -> Ty {
    match s {
        [BOM] => return Ty::ByteOrderMark,
        [DOCUMENT] => return Ty::DocMode,
        [FLOW_END] => return Ty::FlowErrorEnd,
        [SCALAR] => return Ty::Scalar,
        [45, 45, 45] => return Ty::DocStart,
        [46, 46, 46] => return Ty::DocEnd,
        [] | [10] | [13, 10] => return Ty::Newline,
        [45] => return Ty::SeqItemInd,
        [63] => return Ty::ExplicitKeyInd,
        [58] => return Ty::MapValueInd,
        [123] => return Ty::FlowMapStart,
        [125] => return Ty::FlowMapEnd,
        [91] => return Ty::FlowSeqStart,
        [93] => return Ty::FlowSeqEnd,
        [44] => return Ty::Comma,
        _ => {}
    }
    match s[0] {
        32 | 9 => Ty::Space,
        35 => Ty::Comment,
        37 => Ty::DirectiveLine,
        42 => Ty::Alias,
        38 => Ty::Anchor,
        33 => Ty::Tag,
        39 => Ty::SingleQuotedScalar,
        34 => Ty::DoubleQuotedScalar,
        124 | 62 => Ty::BlockScalarHeader,
        _ => Ty::None,
    }
}

#[derive(Clone, Debug, Default)]
pub struct Item {
    pub start: Vec<Token>,
    /// `Some(None)` = `key: null`.
    pub key: Option<Option<Box<Token>>>,
    pub sep: Option<Vec<Token>>,
    pub value: Option<Box<Token>>,
    pub explicit_key: bool,
}

impl Item {
    fn with_start(start: Vec<Token>) -> Item {
        Item {
            start,
            ..Item::default()
        }
    }
    fn key_sep(start: Vec<Token>, key: Option<Token>, sep: Vec<Token>) -> Item {
        Item {
            start,
            key: Some(key.map(Box::new)),
            sep: Some(sep),
            ..Item::default()
        }
    }
}

/// One CST token. Leaf source tokens use `ty`, `offset`, `indent`, `source`.
#[derive(Clone, Debug)]
pub struct Token {
    pub ty: Ty,
    pub offset: usize,
    /// `None` when the JS object has no `indent` property.
    pub indent: Option<i64>,
    pub source: Vec<u16>,
    pub message: String,
    /// Document / block-scalar `props` / flow-collection `start` (single) live here.
    pub start: Vec<Token>,
    pub props: Vec<Token>,
    pub value: Option<Box<Token>>,
    /// `end` array (`None` = property absent).
    pub end: Option<Vec<Token>>,
    pub items: Vec<Item>,
}

impl Token {
    fn leaf(ty: Ty, offset: usize, indent: Option<i64>, source: Vec<u16>) -> Token {
        Token {
            ty,
            offset,
            indent,
            source,
            message: String::new(),
            start: Vec::new(),
            props: Vec::new(),
            value: None,
            end: None,
            items: Vec::new(),
        }
    }
    pub fn leaf_pub(ty: Ty, offset: usize, indent: Option<i64>, source: Vec<u16>) -> Token {
        Token::leaf(ty, offset, indent, source)
    }
    fn error(offset: usize, message: String, source: Vec<u16>) -> Token {
        let mut t = Token::leaf(Ty::Error, offset, None, source);
        t.message = message;
        t
    }
    pub fn is_collection(&self) -> bool {
        matches!(self.ty, Ty::BlockMap | Ty::BlockSeq | Ty::FlowCollection)
    }
}

fn includes(list: &[Token], ty: Ty) -> bool {
    list.iter().any(|t| t.ty == ty)
}

fn find_non_empty_index(list: &[Token]) -> i64 {
    list.iter()
        .position(|t| !matches!(t.ty, Ty::Space | Ty::Comment | Ty::Newline))
        .map_or(-1, |p| p as i64)
}

fn is_flow_token(t: Option<&Token>) -> bool {
    matches!(
        t.map(|t| t.ty),
        Some(
            Ty::Alias
                | Ty::Scalar
                | Ty::SingleQuotedScalar
                | Ty::DoubleQuotedScalar
                | Ty::FlowCollection
        )
    )
}

/// `getPrevProps(parent)` (mutable access to the array).
fn prev_props(parent: &mut Token) -> Option<&mut Vec<Token>> {
    match parent.ty {
        Ty::Document => Some(&mut parent.start),
        Ty::BlockMap => {
            let it = parent.items.last_mut()?;
            Some(match &mut it.sep {
                Some(sep) => sep,
                None => &mut it.start,
            })
        }
        Ty::BlockSeq => parent.items.last_mut().map(|it| &mut it.start),
        _ => None,
    }
}

/// `getFirstKeyStartProps(prev)` (splices `prev`).
fn first_key_start_props(prev: &mut Vec<Token>) -> Vec<Token> {
    if prev.is_empty() {
        return Vec::new();
    }
    let mut i = prev.len() as i64;
    loop {
        i -= 1;
        if i < 0 {
            break;
        }
        if matches!(
            prev[i as usize].ty,
            Ty::DocStart | Ty::ExplicitKeyInd | Ty::MapValueInd | Ty::SeqItemInd | Ty::Newline
        ) {
            break;
        }
    }
    loop {
        i += 1;
        if !(prev.get(i as usize).is_some_and(|t| t.ty == Ty::Space)) {
            break;
        }
    }
    let i = (i.max(0) as usize).min(prev.len());
    prev.split_off(i)
}

fn fix_flow_seq_items(fc: &mut Token) {
    if fc.start.first().map(|t| t.ty) != Some(Ty::FlowSeqStart) {
        return;
    }
    for it in &mut fc.items {
        if it.sep.is_some()
            && it.value.is_none()
            && !includes(&it.start, Ty::ExplicitKeyInd)
            && !includes(it.sep.as_deref().unwrap_or(&[]), Ty::MapValueInd)
        {
            if let Some(Some(k)) = it.key.take() {
                it.value = Some(k);
            }
            it.key = None;
            let sep = it.sep.take().unwrap_or_default();
            if is_flow_token(it.value.as_deref()) {
                let v = it.value.as_mut().expect("value");
                match &mut v.end {
                    Some(end) => end.extend(sep),
                    None => v.end = Some(sep),
                }
            } else {
                it.start.extend(sep);
            }
        }
    }
}

pub struct Parser {
    at_new_line: bool,
    at_scalar: bool,
    indent: i64,
    offset: usize,
    on_key_line: bool,
    stack: Vec<Token>,
    source: Vec<u16>,
    ty: Ty,
    out: Vec<Token>,
}

/// `new Parser().parse(source)` collected.
pub fn parse(source: &[u16]) -> Vec<Token> {
    let mut p = Parser {
        at_new_line: true,
        at_scalar: false,
        indent: 0,
        offset: 0,
        on_key_line: false,
        stack: Vec::new(),
        source: Vec::new(),
        ty: Ty::None,
        out: Vec::new(),
    };
    for lexeme in lex(source) {
        p.next(lexeme);
    }
    while !p.stack.is_empty() {
        p.pop(None);
    }
    p.out
}

impl Parser {
    fn source_token(&self) -> Token {
        Token::leaf(self.ty, self.offset, Some(self.indent), self.source.clone())
    }

    fn next(&mut self, source: Vec<u16>) {
        self.source = source;
        let len = self.source.len();
        if self.at_scalar {
            self.at_scalar = false;
            self.step();
            self.offset += len;
            return;
        }
        let ty = if self.source.is_empty() {
            Ty::Newline
        } else {
            token_type(&self.source)
        };
        if ty == Ty::None {
            let message = format!(
                "Not a YAML token: {}",
                String::from_utf16_lossy(&self.source)
            );
            let e = Token::error(self.offset, message, self.source.clone());
            self.pop(Some(e));
            self.offset += len;
        } else if ty == Ty::Scalar {
            self.at_new_line = false;
            self.at_scalar = true;
            self.ty = Ty::Scalar;
        } else {
            self.ty = ty;
            self.step();
            match ty {
                Ty::Newline => {
                    self.at_new_line = true;
                    self.indent = 0;
                }
                Ty::Space => {
                    if self.at_new_line && self.source[0] == 32 {
                        self.indent += len as i64;
                    }
                }
                Ty::ExplicitKeyInd | Ty::MapValueInd | Ty::SeqItemInd => {
                    if self.at_new_line {
                        self.indent += len as i64;
                    }
                }
                Ty::DocMode | Ty::FlowErrorEnd => return,
                _ => self.at_new_line = false,
            }
            self.offset += len;
        }
    }

    fn step(&mut self) {
        let top_ty = self.stack.last().map(|t| t.ty);
        if self.ty == Ty::DocEnd && top_ty != Some(Ty::DocEnd) {
            while !self.stack.is_empty() {
                self.pop(None);
            }
            self.stack.push(Token::leaf(
                Ty::DocEnd,
                self.offset,
                None,
                self.source.clone(),
            ));
            return;
        }
        let Some(top_ty) = top_ty else {
            return self.stream();
        };
        match top_ty {
            Ty::Document => self.document(),
            Ty::Alias | Ty::Scalar | Ty::SingleQuotedScalar | Ty::DoubleQuotedScalar => {
                self.scalar()
            }
            Ty::BlockScalar => self.block_scalar(),
            Ty::BlockMap => self.block_map(),
            Ty::BlockSeq => self.block_sequence(),
            Ty::FlowCollection => self.flow_collection(),
            Ty::DocEnd => self.document_end(),
            _ => self.pop(None),
        }
    }

    fn top(&mut self) -> &mut Token {
        self.stack.last_mut().expect("top")
    }

    fn pop(&mut self, error: Option<Token>) {
        let token = match error {
            Some(e) => Some(e),
            None => self.stack.pop(),
        };
        let Some(mut token) = token else {
            let e = Token::error(
                self.offset,
                "Tried to pop an empty stack".into(),
                Vec::new(),
            );
            self.out.push(e);
            return;
        };
        if self.stack.is_empty() {
            self.out.push(token);
            return;
        }
        {
            let top = self.stack.last().expect("top");
            if token.ty == Ty::BlockScalar {
                token.indent = Some(top.indent.unwrap_or(0));
            } else if token.ty == Ty::FlowCollection && top.ty == Ty::Document {
                token.indent = Some(0);
            }
        }
        if token.ty == Ty::FlowCollection {
            fix_flow_seq_items(&mut token);
        }
        let top_ty = self.stack.last().expect("top").ty;
        // Trailing-empty-item move (computed on the token before attaching it).
        let trim = matches!(top_ty, Ty::Document | Ty::BlockMap | Ty::BlockSeq)
            && matches!(token.ty, Ty::BlockMap | Ty::BlockSeq);
        let take_last = |token: &mut Token| -> Option<Vec<Token>> {
            let ind = token.indent.unwrap_or(0);
            let last = token.items.last()?;
            if last.sep.is_none()
                && last.value.is_none()
                && !last.start.is_empty()
                && find_non_empty_index(&last.start) == -1
                && (ind == 0
                    || last
                        .start
                        .iter()
                        .all(|st| st.ty != Ty::Comment || st.indent.unwrap_or(0) < ind))
            {
                let last = token.items.pop().expect("last");
                return Some(last.start);
            }
            None
        };
        match top_ty {
            Ty::Document => {
                let moved = if trim { take_last(&mut token) } else { None };
                let top = self.top();
                top.value = Some(Box::new(token));
                if let Some(m) = moved {
                    top.end = Some(m);
                }
            }
            Ty::BlockScalar => {
                self.top().props.push(token);
            }
            Ty::BlockMap => {
                let top = self.stack.last_mut().expect("top");
                let it = top.items.last_mut().expect("item");
                if it.value.is_some() {
                    top.items
                        .push(Item::key_sep(Vec::new(), Some(token), Vec::new()));
                    self.on_key_line = true;
                } else if it.sep.is_some() {
                    let moved = if trim { take_last(&mut token) } else { None };
                    it.value = Some(Box::new(token));
                    if let Some(m) = moved {
                        top.items.push(Item::with_start(m));
                    }
                } else {
                    it.key = Some(Some(Box::new(token)));
                    it.sep = Some(Vec::new());
                    self.on_key_line = !it.explicit_key;
                }
            }
            Ty::BlockSeq => {
                let moved = if trim { take_last(&mut token) } else { None };
                let top = self.top();
                let it = top.items.last_mut().expect("item");
                if it.value.is_some() {
                    top.items.push(Item {
                        value: Some(Box::new(token)),
                        ..Item::default()
                    });
                } else {
                    it.value = Some(Box::new(token));
                }
                if let Some(m) = moved {
                    top.items.push(Item::with_start(m));
                }
            }
            Ty::FlowCollection => {
                let top = self.top();
                match top.items.last_mut() {
                    Some(it) if it.value.is_none() => {
                        if it.sep.is_some() {
                            it.value = Some(Box::new(token));
                        } else {
                            it.key = Some(Some(Box::new(token)));
                            it.sep = Some(Vec::new());
                        }
                    }
                    _ => top
                        .items
                        .push(Item::key_sep(Vec::new(), Some(token), Vec::new())),
                }
            }
            _ => {
                self.pop(None);
                self.pop(Some(token));
            }
        }
    }

    fn stream(&mut self) {
        match self.ty {
            Ty::DirectiveLine => {
                let t = Token::leaf(Ty::Directive, self.offset, None, self.source.clone());
                self.out.push(t);
            }
            Ty::ByteOrderMark | Ty::Space | Ty::Comment | Ty::Newline => {
                let t = self.source_token();
                self.out.push(t);
            }
            Ty::DocMode | Ty::DocStart => {
                let mut doc = Token::leaf(Ty::Document, self.offset, None, Vec::new());
                if self.ty == Ty::DocStart {
                    doc.start.push(self.source_token());
                }
                self.stack.push(doc);
            }
            _ => {
                let e = Token::error(
                    self.offset,
                    format!("Unexpected {} token in YAML stream", self.ty.name()),
                    self.source.clone(),
                );
                self.out.push(e);
            }
        }
    }

    fn document(&mut self) {
        if self.top().value.is_some() {
            return self.line_end();
        }
        match self.ty {
            Ty::DocStart => {
                if find_non_empty_index(&self.top().start) != -1 {
                    self.pop(None);
                    self.step();
                } else {
                    let st = self.source_token();
                    self.top().start.push(st);
                }
                return;
            }
            Ty::Anchor | Ty::Tag | Ty::Space | Ty::Comment | Ty::Newline => {
                let st = self.source_token();
                self.top().start.push(st);
                return;
            }
            _ => {}
        }
        let n = self.stack.len() - 1;
        if let Some(bv) = self.start_block_value(n) {
            self.stack.push(bv);
        } else {
            let e = Token::error(
                self.offset,
                format!("Unexpected {} token in YAML document", self.ty.name()),
                self.source.clone(),
            );
            self.out.push(e);
        }
    }

    fn scalar(&mut self) {
        if self.ty == Ty::MapValueInd {
            let n = self.stack.len();
            let start = if n >= 2 {
                prev_props(&mut self.stack[n - 2])
                    .map(first_key_start_props)
                    .unwrap_or_default()
            } else {
                Vec::new()
            };
            let st = self.source_token();
            let mut scalar = self.stack.pop().expect("scalar");
            let sep = match scalar.end.take() {
                Some(mut end) => {
                    end.push(st);
                    end
                }
                None => vec![st],
            };
            let map = Token {
                items: vec![Item::key_sep(start, None, sep)],
                ..Token::leaf(Ty::BlockMap, scalar.offset, scalar.indent, Vec::new())
            };
            let offset = scalar.offset;
            let indent = scalar.indent;
            let _ = (offset, indent);
            let mut map = map;
            map.items[0].key = Some(Some(Box::new({
                scalar.end = None;
                scalar
            })));
            self.on_key_line = true;
            self.stack.push(map);
        } else {
            self.line_end();
        }
    }

    fn block_scalar(&mut self) {
        match self.ty {
            Ty::Space | Ty::Comment | Ty::Newline => {
                let st = self.source_token();
                self.top().props.push(st);
            }
            Ty::Scalar => {
                let src = self.source.clone();
                self.top().source = src;
                self.at_new_line = true;
                self.indent = 0;
                self.pop(None);
            }
            _ => {
                self.pop(None);
                self.step();
            }
        }
    }

    fn at_indented_comment(&self, start: &[Token], indent: i64) -> bool {
        if self.ty != Ty::Comment {
            return false;
        }
        if self.indent <= indent {
            return false;
        }
        start
            .iter()
            .all(|st| matches!(st.ty, Ty::Newline | Ty::Space))
    }

    fn block_map(&mut self) {
        let st = self.source_token();
        let map_indent = self.top().indent.unwrap_or(0);
        match self.ty {
            Ty::Newline => {
                self.on_key_line = false;
                let map = self.top();
                let it = map.items.last_mut().expect("item");
                if let Some(v) = &mut it.value {
                    match &mut v.end {
                        Some(end) if end.last().is_some_and(|t| t.ty == Ty::Comment) => {
                            end.push(st)
                        }
                        _ => map.items.push(Item::with_start(vec![st])),
                    }
                } else if let Some(sep) = &mut it.sep {
                    sep.push(st);
                } else {
                    it.start.push(st);
                }
                return;
            }
            Ty::Space | Ty::Comment => {
                let (has_value, has_sep) = {
                    let it = self.stack.last().expect("map").items.last().expect("item");
                    (it.value.is_some(), it.sep.is_some())
                };
                if has_value {
                    self.top().items.push(Item::with_start(vec![st]));
                } else if has_sep {
                    let it = self.top().items.last_mut().expect("item");
                    it.sep.as_mut().expect("sep").push(st);
                } else {
                    let indented = {
                        let it = self.stack.last().expect("map").items.last().expect("item");
                        self.at_indented_comment(&it.start, map_indent)
                    };
                    if indented {
                        let map = self.top();
                        let n = map.items.len();
                        let prev_has_end = n >= 2
                            && map.items[n - 2]
                                .value
                                .as_ref()
                                .is_some_and(|v| v.end.is_some());
                        if prev_has_end {
                            let last = map.items.pop().expect("item");
                            let prev = map.items.last_mut().expect("prev");
                            let end = prev.value.as_mut().expect("v").end.as_mut().expect("end");
                            end.extend(last.start);
                            end.push(st);
                            return;
                        }
                    }
                    self.top().items.last_mut().expect("item").start.push(st);
                }
                return;
            }
            _ => {}
        }
        if self.indent >= map_indent {
            let at_map_indent = !self.on_key_line && self.indent == map_indent;
            let (it_sep, it_explicit, it_value) = {
                let it = self.stack.last().expect("map").items.last().expect("item");
                (it.sep.is_some(), it.explicit_key, it.value.is_some())
            };
            let at_next_item =
                at_map_indent && (it_sep || it_explicit) && self.ty != Ty::SeqItemInd;
            let mut start: Vec<Token> = Vec::new();
            if at_next_item && it_sep && !it_value {
                let map = self.top();
                let it = map.items.last_mut().expect("item");
                let sep = it.sep.as_mut().expect("sep");
                let mut nl: Vec<usize> = Vec::new();
                for (i, t) in sep.iter().enumerate() {
                    match t.ty {
                        Ty::Newline => nl.push(i),
                        Ty::Space => {}
                        Ty::Comment => {
                            if t.indent.unwrap_or(0) > map_indent {
                                nl.clear();
                            }
                        }
                        _ => nl.clear(),
                    }
                }
                if nl.len() >= 2 {
                    start = sep.split_off(nl[1]);
                }
            }
            match self.ty {
                Ty::Anchor | Ty::Tag => {
                    let map = self.top();
                    let it = map.items.last_mut().expect("item");
                    if at_next_item || it.value.is_some() {
                        start.push(st);
                        map.items.push(Item::with_start(start));
                        self.on_key_line = true;
                    } else if let Some(sep) = &mut it.sep {
                        sep.push(st);
                    } else {
                        it.start.push(st);
                    }
                    return;
                }
                Ty::ExplicitKeyInd => {
                    let offset = self.offset;
                    let indent = self.indent;
                    let map = self.top();
                    let it = map.items.last_mut().expect("item");
                    if it.sep.is_none() && !it.explicit_key {
                        it.start.push(st);
                        it.explicit_key = true;
                    } else if at_next_item || it.value.is_some() {
                        start.push(st);
                        map.items.push(Item {
                            start,
                            explicit_key: true,
                            ..Item::default()
                        });
                    } else {
                        let t = Token {
                            items: vec![Item {
                                start: vec![st],
                                explicit_key: true,
                                ..Item::default()
                            }],
                            ..Token::leaf(Ty::BlockMap, offset, Some(indent), Vec::new())
                        };
                        self.stack.push(t);
                    }
                    self.on_key_line = true;
                    return;
                }
                Ty::MapValueInd => {
                    let offset = self.offset;
                    let indent = self.indent;
                    let new_map = |items: Vec<Item>| Token {
                        items,
                        ..Token::leaf(Ty::BlockMap, offset, Some(indent), Vec::new())
                    };
                    let map = self.stack.last_mut().expect("map");
                    let it = map.items.last_mut().expect("item");
                    let mut push: Option<Token> = None;
                    if it.explicit_key {
                        if it.sep.is_none() {
                            if includes(&it.start, Ty::Newline) {
                                it.key = Some(None);
                                it.sep = Some(vec![st]);
                            } else {
                                let s = first_key_start_props(&mut it.start);
                                push = Some(new_map(vec![Item::key_sep(s, None, vec![st])]));
                            }
                        } else if it.value.is_some() {
                            map.items.push(Item::key_sep(Vec::new(), None, vec![st]));
                        } else if includes(it.sep.as_deref().unwrap_or(&[]), Ty::MapValueInd) {
                            push = Some(new_map(vec![Item::key_sep(start, None, vec![st])]));
                        } else if is_flow_token(it.key.as_ref().and_then(|k| k.as_deref()))
                            && !includes(it.sep.as_deref().unwrap_or(&[]), Ty::Newline)
                        {
                            let s = first_key_start_props(&mut it.start);
                            let key = it.key.take().flatten().map(|b| *b);
                            let mut sep = it.sep.take().unwrap_or_default();
                            sep.push(st);
                            push = Some(new_map(vec![Item::key_sep(s, key, sep)]));
                        } else if !start.is_empty() {
                            let sep = it.sep.as_mut().expect("sep");
                            sep.extend(start);
                            sep.push(st);
                        } else {
                            it.sep.as_mut().expect("sep").push(st);
                        }
                    } else if it.sep.is_none() {
                        it.key = Some(None);
                        it.sep = Some(vec![st]);
                    } else if it.value.is_some() || at_next_item {
                        map.items.push(Item::key_sep(start, None, vec![st]));
                    } else if includes(it.sep.as_deref().unwrap_or(&[]), Ty::MapValueInd) {
                        push = Some(new_map(vec![Item::key_sep(Vec::new(), None, vec![st])]));
                    } else {
                        it.sep.as_mut().expect("sep").push(st);
                    }
                    if let Some(t) = push {
                        self.stack.push(t);
                    }
                    self.on_key_line = true;
                    return;
                }
                Ty::Alias | Ty::Scalar | Ty::SingleQuotedScalar | Ty::DoubleQuotedScalar => {
                    let fs = self.flow_scalar(self.ty);
                    let map = self.stack.last_mut().expect("map");
                    let it = map.items.last_mut().expect("item");
                    if at_next_item || it.value.is_some() {
                        map.items.push(Item::key_sep(start, Some(fs), Vec::new()));
                        self.on_key_line = true;
                    } else if it.sep.is_some() {
                        self.stack.push(fs);
                    } else {
                        it.key = Some(Some(Box::new(fs)));
                        it.sep = Some(Vec::new());
                        self.on_key_line = true;
                    }
                    return;
                }
                _ => {
                    let n = self.stack.len() - 1;
                    if let Some(bv) = self.start_block_value(n) {
                        if bv.ty == Ty::BlockSeq {
                            let it = self.stack[n].items.last().expect("item");
                            if !it.explicit_key
                                && it.sep.as_ref().is_some_and(|s| !includes(s, Ty::Newline))
                            {
                                let e = Token::error(
                                    self.offset,
                                    "Unexpected block-seq-ind on same line with key".into(),
                                    self.source.clone(),
                                );
                                self.pop(Some(e));
                                return;
                            }
                        } else if at_map_indent {
                            self.stack[n].items.push(Item::with_start(start));
                        }
                        self.stack.push(bv);
                        return;
                    }
                }
            }
        }
        self.pop(None);
        self.step();
    }

    fn block_sequence(&mut self) {
        let st = self.source_token();
        let seq_indent = self.top().indent.unwrap_or(0);
        match self.ty {
            Ty::Newline => {
                let seq = self.top();
                let it = seq.items.last_mut().expect("item");
                if let Some(v) = &mut it.value {
                    match &mut v.end {
                        Some(end) if end.last().is_some_and(|t| t.ty == Ty::Comment) => {
                            end.push(st)
                        }
                        _ => seq.items.push(Item::with_start(vec![st])),
                    }
                } else {
                    it.start.push(st);
                }
                return;
            }
            Ty::Space | Ty::Comment => {
                let has_value = self
                    .stack
                    .last()
                    .expect("seq")
                    .items
                    .last()
                    .expect("it")
                    .value
                    .is_some();
                if has_value {
                    self.top().items.push(Item::with_start(vec![st]));
                } else {
                    let indented = {
                        let it = self.stack.last().expect("seq").items.last().expect("item");
                        self.at_indented_comment(&it.start, seq_indent)
                    };
                    if indented {
                        let seq = self.top();
                        let n = seq.items.len();
                        let prev_has_end = n >= 2
                            && seq.items[n - 2]
                                .value
                                .as_ref()
                                .is_some_and(|v| v.end.is_some());
                        if prev_has_end {
                            let last = seq.items.pop().expect("item");
                            let prev = seq.items.last_mut().expect("prev");
                            let end = prev.value.as_mut().expect("v").end.as_mut().expect("end");
                            end.extend(last.start);
                            end.push(st);
                            return;
                        }
                    }
                    self.top().items.last_mut().expect("item").start.push(st);
                }
                return;
            }
            Ty::Anchor | Ty::Tag => {
                let indent = self.indent;
                let it = self.top().items.last_mut().expect("item");
                if !(it.value.is_some() || indent <= seq_indent) {
                    it.start.push(st);
                    return;
                }
            }
            Ty::SeqItemInd if self.indent == seq_indent => {
                let seq = self.top();
                let it = seq.items.last_mut().expect("item");
                if it.value.is_some() || includes(&it.start, Ty::SeqItemInd) {
                    seq.items.push(Item::with_start(vec![st]));
                } else {
                    it.start.push(st);
                }
                return;
            }
            _ => {}
        }
        if self.indent > seq_indent {
            let n = self.stack.len() - 1;
            if let Some(bv) = self.start_block_value(n) {
                self.stack.push(bv);
                return;
            }
        }
        self.pop(None);
        self.step();
    }

    fn flow_collection(&mut self) {
        let st = self.source_token();
        if self.ty == Ty::FlowErrorEnd {
            loop {
                self.pop(None);
                if self.stack.last().map(|t| t.ty) != Some(Ty::FlowCollection) {
                    break;
                }
            }
            return;
        }
        if self.top().end.as_ref().is_none_or(|e| e.is_empty()) {
            let ty = self.ty;
            let fc = self.stack.last_mut().expect("fc");
            match ty {
                Ty::Comma | Ty::ExplicitKeyInd => {
                    match fc.items.last_mut() {
                        Some(it) if it.sep.is_none() => it.start.push(st),
                        _ => fc.items.push(Item::with_start(vec![st])),
                    }
                    return;
                }
                Ty::MapValueInd => {
                    match fc.items.last_mut() {
                        Some(it) if it.value.is_none() => {
                            if let Some(sep) = &mut it.sep {
                                sep.push(st);
                            } else {
                                it.key = Some(None);
                                it.sep = Some(vec![st]);
                            }
                        }
                        _ => fc.items.push(Item::key_sep(Vec::new(), None, vec![st])),
                    }
                    return;
                }
                Ty::Space | Ty::Comment | Ty::Newline | Ty::Anchor | Ty::Tag => {
                    match fc.items.last_mut() {
                        Some(it) if it.value.is_none() => {
                            if let Some(sep) = &mut it.sep {
                                sep.push(st);
                            } else {
                                it.start.push(st);
                            }
                        }
                        _ => fc.items.push(Item::with_start(vec![st])),
                    }
                    return;
                }
                Ty::Alias | Ty::Scalar | Ty::SingleQuotedScalar | Ty::DoubleQuotedScalar => {
                    let fs = Token::leaf(ty, self.offset, Some(self.indent), self.source.clone());
                    let fc = self.stack.last_mut().expect("fc");
                    match fc.items.last_mut() {
                        Some(it) if it.value.is_none() => {
                            if it.sep.is_some() {
                                self.stack.push(fs);
                            } else {
                                it.key = Some(Some(Box::new(fs)));
                                it.sep = Some(Vec::new());
                            }
                        }
                        _ => fc
                            .items
                            .push(Item::key_sep(Vec::new(), Some(fs), Vec::new())),
                    }
                    return;
                }
                Ty::FlowMapEnd | Ty::FlowSeqEnd => {
                    fc.end.get_or_insert_with(Vec::new).push(st);
                    return;
                }
                _ => {}
            }
            let n = self.stack.len() - 1;
            if let Some(bv) = self.start_block_value(n) {
                self.stack.push(bv);
            } else {
                self.pop(None);
                self.step();
            }
        } else {
            let n = self.stack.len();
            let fc_indent = self.top().indent;
            let (parent_ty, parent_indent, parent_last_sep) =
                match n.checked_sub(2).map(|i| &self.stack[i]) {
                    Some(p) => (
                        Some(p.ty),
                        p.indent,
                        p.items.last().is_some_and(|it| it.sep.is_some()),
                    ),
                    None => (None, None, false),
                };
            if parent_ty == Some(Ty::BlockMap)
                && ((self.ty == Ty::MapValueInd && parent_indent == fc_indent)
                    || (self.ty == Ty::Newline && !parent_last_sep))
            {
                self.pop(None);
                self.step();
            } else if self.ty == Ty::MapValueInd && parent_ty != Some(Ty::FlowCollection) {
                let start = if n >= 2 {
                    prev_props(&mut self.stack[n - 2])
                        .map(first_key_start_props)
                        .unwrap_or_default()
                } else {
                    Vec::new()
                };
                let mut fc = self.stack.pop().expect("fc");
                fix_flow_seq_items(&mut fc);
                let end = fc.end.get_or_insert_with(Vec::new);
                let mut sep = if end.len() > 1 {
                    end.split_off(1)
                } else {
                    Vec::new()
                };
                sep.push(st);
                let map = Token {
                    items: Vec::new(),
                    ..Token::leaf(Ty::BlockMap, fc.offset, fc.indent, Vec::new())
                };
                let mut map = map;
                map.items.push(Item::key_sep(start, Some(fc), sep));
                self.on_key_line = true;
                self.stack.push(map);
            } else {
                self.line_end();
            }
        }
    }

    fn flow_scalar(&self, ty: Ty) -> Token {
        Token::leaf(ty, self.offset, Some(self.indent), self.source.clone())
    }

    /// `startBlockValue(parent)` with `parent = stack[parent_index]`.
    fn start_block_value(&mut self, parent_index: usize) -> Option<Token> {
        let offset = self.offset;
        let indent = Some(self.indent);
        match self.ty {
            Ty::Alias | Ty::Scalar | Ty::SingleQuotedScalar | Ty::DoubleQuotedScalar => {
                Some(self.flow_scalar(self.ty))
            }
            Ty::BlockScalarHeader => Some(Token {
                props: vec![self.source_token()],
                ..Token::leaf(Ty::BlockScalar, offset, indent, Vec::new())
            }),
            Ty::FlowMapStart | Ty::FlowSeqStart => Some(Token {
                start: vec![self.source_token()],
                end: Some(Vec::new()),
                ..Token::leaf(Ty::FlowCollection, offset, indent, Vec::new())
            }),
            Ty::SeqItemInd => Some(Token {
                items: vec![Item::with_start(vec![self.source_token()])],
                ..Token::leaf(Ty::BlockSeq, offset, indent, Vec::new())
            }),
            Ty::ExplicitKeyInd => {
                self.on_key_line = true;
                let st = self.source_token();
                let mut start = prev_props(&mut self.stack[parent_index])
                    .map(first_key_start_props)
                    .unwrap_or_default();
                start.push(st);
                Some(Token {
                    items: vec![Item {
                        start,
                        explicit_key: true,
                        ..Item::default()
                    }],
                    ..Token::leaf(Ty::BlockMap, offset, indent, Vec::new())
                })
            }
            Ty::MapValueInd => {
                self.on_key_line = true;
                let st = self.source_token();
                let start = prev_props(&mut self.stack[parent_index])
                    .map(first_key_start_props)
                    .unwrap_or_default();
                Some(Token {
                    items: vec![Item::key_sep(start, None, vec![st])],
                    ..Token::leaf(Ty::BlockMap, offset, indent, Vec::new())
                })
            }
            _ => None,
        }
    }

    fn document_end(&mut self) {
        if self.ty != Ty::DocMode {
            let st = self.source_token();
            self.top().end.get_or_insert_with(Vec::new).push(st);
            if self.ty == Ty::Newline {
                self.pop(None);
            }
        }
    }

    fn line_end(&mut self) {
        match self.ty {
            Ty::Comma
            | Ty::DocStart
            | Ty::DocEnd
            | Ty::FlowSeqEnd
            | Ty::FlowMapEnd
            | Ty::MapValueInd => {
                self.pop(None);
                self.step();
            }
            _ => {
                if self.ty == Ty::Newline {
                    self.on_key_line = false;
                }
                let st = self.source_token();
                self.top().end.get_or_insert_with(Vec::new).push(st);
                if self.ty == Ty::Newline {
                    self.pop(None);
                }
            }
        }
    }
}
