//! Org policy wire contract (WP 1.4), ported from `packages/types/src/org-policy.ts` (zod 4.6.7):
//! the key catalog, `parseOrgPolicyEntries`, `orgPolicyIssues` and `orgPolicySecretRefs`.
//! Values are [`JsValue`]s so JavaScript property order (output in schema-shape order, records in
//! input order) and UTF-16 string lengths are kept exactly. The network sync and the runtime DB row
//! stay with WP 2.x.

use lawoss_core::jsonc::{JsObject, JsValue};
use lawoss_core::text_merge::js_whitespace;

type U = Vec<u16>;

pub(crate) fn u(s: &str) -> U {
    s.encode_utf16().collect()
}
pub(crate) fn s16(v: &[u16]) -> String {
    String::from_utf16_lossy(v)
}
const PROTO: &str = "__proto__";

/// `String.prototype.trim` on UTF-16 (surrogates are never whitespace).
fn js_trim(v: &[u16]) -> &[u16] {
    let ws = |c: &u16| char::from_u32(u32::from(*c)).is_some_and(js_whitespace);
    let start = v.iter().position(|c| !ws(c)).unwrap_or(v.len());
    let end = v.iter().rposition(|c| !ws(c)).map_or(start, |p| p + 1);
    &v[start..end.max(start)]
}

#[derive(Clone, Copy)]
enum Presence {
    Required,
    Optional,
    /// `.default([])`.
    DefaultEmptyArray,
}

enum Schema {
    Bool,
    Enum(&'static [&'static str]),
    Literal(&'static str),
    Str {
        trim: bool,
        min: usize,
        max: usize,
        check: Option<fn(&[u16]) -> bool>,
    },
    Num {
        min: f64,
        max: f64,
        int: bool,
    },
    Object {
        strict: bool,
        fields: Vec<(&'static str, Schema, Presence)>,
    },
    Record {
        key: Box<Schema>,
        value: Box<Schema>,
    },
    Array {
        item: Box<Schema>,
        min: usize,
        max: usize,
    },
    Union(Vec<Schema>),
    HttpsUrl,
    Refine(Box<Schema>, fn(&JsValue) -> bool),
}

type R = Result<JsValue, ()>;

impl Schema {
    fn parse(&self, v: &JsValue) -> R {
        match self {
            Schema::Bool => matches!(v, JsValue::Bool(_)).then(|| v.clone()).ok_or(()),
            Schema::Enum(opts) => match v {
                JsValue::String(s) if opts.iter().any(|o| u(o) == *s) => Ok(v.clone()),
                _ => Err(()),
            },
            Schema::Literal(l) => match v {
                JsValue::String(s) if u(l) == *s => Ok(v.clone()),
                _ => Err(()),
            },
            Schema::Str {
                trim,
                min,
                max,
                check,
            } => {
                let JsValue::String(s) = v else {
                    return Err(());
                };
                let out: &[u16] = if *trim { js_trim(s) } else { s };
                let ok = out.len() >= *min && out.len() <= *max && check.is_none_or(|f| f(out));
                ok.then(|| JsValue::String(out.to_vec())).ok_or(())
            }
            Schema::Num { min, max, int } => match v {
                JsValue::Number(n)
                    if n.is_finite()
                        && n >= min
                        && n <= max
                        && (!int || (n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0)) =>
                {
                    Ok(v.clone())
                }
                _ => Err(()),
            },
            Schema::Object { strict, fields } => {
                let JsValue::Object(o) = v else {
                    return Err(());
                };
                if *strict
                    && o.entries()
                        .iter()
                        .any(|(k, _)| !fields.iter().any(|(f, _, _)| u(f) == *k))
                {
                    return Err(());
                }
                let mut out = JsObject::default();
                for (name, schema, presence) in fields {
                    match (o.get(&u(name)), presence) {
                        (Some(x), _) => out.set(u(name), schema.parse(x)?),
                        (None, Presence::Required) => return Err(()),
                        (None, Presence::Optional) => {}
                        (None, Presence::DefaultEmptyArray) => {
                            out.set(u(name), JsValue::Array(vec![]))
                        }
                    }
                }
                Ok(JsValue::Object(out))
            }
            Schema::Record { key, value } => {
                let JsValue::Object(o) = v else {
                    return Err(());
                };
                let mut out = JsObject::default();
                for (k, x) in o.entries() {
                    if k == u(PROTO).as_slice() {
                        continue;
                    }
                    let JsValue::String(nk) = key.parse(&JsValue::String(k.to_vec()))? else {
                        return Err(());
                    };
                    out.set(nk, value.parse(x)?);
                }
                Ok(JsValue::Object(out))
            }
            Schema::Array { item, min, max } => {
                let JsValue::Array(a) = v else { return Err(()) };
                if a.len() < *min || a.len() > *max {
                    return Err(());
                }
                Ok(JsValue::Array(
                    a.iter().map(|x| item.parse(x)).collect::<Result<_, _>>()?,
                ))
            }
            Schema::Union(opts) => opts.iter().find_map(|o| o.parse(v).ok()).ok_or(()),
            Schema::HttpsUrl => {
                let JsValue::String(s) = v else {
                    return Err(());
                };
                let trimmed = js_trim(s);
                if url::Url::parse(&s16(trimmed)).is_err() {
                    return Err(());
                }
                let value: U = trimmed
                    .iter()
                    .copied()
                    .filter(|c| !matches!(c, 9 | 10 | 13))
                    .collect();
                let parsed = url::Url::parse(&s16(&value)).map_err(|_| ())?;
                let ok = parsed.scheme() == "https"
                    && parsed.username().is_empty()
                    && parsed.password().unwrap_or("").is_empty()
                    && parsed.fragment().unwrap_or("").is_empty();
                ok.then_some(JsValue::String(value)).ok_or(())
            }
            Schema::Refine(inner, f) => {
                let out = inner.parse(v)?;
                f(&out).then_some(out).ok_or(())
            }
        }
    }
}

// ---------------------------------------------------------------- building blocks

fn lower_digit(c: u16) -> bool {
    (u16::from(b'a')..=u16::from(b'z')).contains(&c)
        || (u16::from(b'0')..=u16::from(b'9')).contains(&c)
}
/// `/^org-[a-z0-9][a-z0-9-]{0,59}$/`
fn org_id_ok(s: &[u16]) -> bool {
    s.len() >= 5
        && s.len() <= 64
        && s[..4] == u("org-")[..]
        && lower_digit(s[4])
        && s[5..]
            .iter()
            .all(|&c| lower_digit(c) || c == u16::from(b'-'))
}
/// `/^[a-z0-9][a-z0-9:_-]{0,127}$/`
pub(crate) fn secret_ref_ok(s: &[u16]) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && lower_digit(s[0])
        && s[1..]
            .iter()
            .all(|&c| lower_digit(c) || matches!(c, 58 | 95 | 45))
}
/// `/^[a-z0-9][a-z0-9._-]{0,63}$/`
fn catalog_provider_ok(s: &[u16]) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && lower_digit(s[0])
        && s[1..]
            .iter()
            .all(|&c| lower_digit(c) || matches!(c, 46 | 95 | 45))
}
/// `/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/`
fn logo_ok(s: &[u16]) -> bool {
    let t = s16(s);
    ["png", "jpeg", "webp", "svg+xml"].iter().any(|kind| {
        t.strip_prefix(&format!("data:image/{kind};base64,"))
            .is_some_and(|rest| {
                !rest.is_empty()
                    && rest
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
            })
    }) && !t.contains('\u{FFFD}')
}

fn s_any(min: usize, max: usize) -> Schema {
    Schema::Str {
        trim: false,
        min,
        max,
        check: None,
    }
}
fn s_trim(min: usize, max: usize) -> Schema {
    Schema::Str {
        trim: true,
        min,
        max,
        check: None,
    }
}
fn s_check(f: fn(&[u16]) -> bool) -> Schema {
    Schema::Str {
        trim: false,
        min: 0,
        max: usize::MAX,
        check: Some(f),
    }
}
fn org_id() -> Schema {
    s_check(org_id_ok)
}
fn name() -> Schema {
    s_trim(1, 120)
}
fn model_id() -> Schema {
    s_trim(1, 200)
}
fn strict(fields: Vec<(&'static str, Schema, Presence)>) -> Schema {
    Schema::Object {
        strict: true,
        fields,
    }
}
fn req(k: &'static str, s: Schema) -> (&'static str, Schema, Presence) {
    (k, s, Presence::Required)
}
fn opt(k: &'static str, s: Schema) -> (&'static str, Schema, Presence) {
    (k, s, Presence::Optional)
}
fn arr(item: Schema, min: usize, max: usize) -> Schema {
    Schema::Array {
        item: Box::new(item),
        min,
        max,
    }
}
const ACTIONS: &[&str] = &["allow", "ask", "deny"];
fn permission_rule() -> Schema {
    Schema::Union(vec![
        Schema::Enum(ACTIONS),
        Schema::Record {
            key: Box::new(s_any(1, 512)),
            value: Box::new(Schema::Enum(ACTIONS)),
        },
    ])
}
fn firm_key_options() -> Vec<Schema> {
    vec![
        strict(vec![
            req("by", Schema::Literal("firm")),
            req("secretRef", s_check(secret_ref_ok)),
        ]),
        strict(vec![req("by", Schema::Literal("member"))]),
    ]
}
fn firm_key() -> Schema {
    Schema::Union(firm_key_options())
}

fn get<'a>(v: &'a JsValue, path: &[&str]) -> Option<&'a JsValue> {
    path.iter().try_fold(v, |cur, k| match cur {
        JsValue::Object(o) => o.get_str(k),
        _ => None,
    })
}
fn str_at(v: &JsValue, path: &[&str]) -> Option<String> {
    match get(v, path) {
        Some(JsValue::String(s)) => Some(s16(s)),
        _ => None,
    }
}

fn chat_provider() -> Schema {
    let mut key_opts = firm_key_options();
    key_opts.push(strict(vec![req("by", Schema::Literal("oauth"))]));
    Schema::Refine(
        Box::new(strict(vec![
            req("id", org_id()),
            req("name", name()),
            req(
                "source",
                Schema::Union(vec![
                    strict(vec![
                        req("type", Schema::Literal("catalog")),
                        req("provider", s_check(catalog_provider_ok)),
                        opt("resourceName", s_trim(1, 100)),
                    ]),
                    strict(vec![
                        req("type", Schema::Literal("custom")),
                        req("baseURL", Schema::HttpsUrl),
                        req("apiType", Schema::Enum(&["chat", "responses"])),
                    ]),
                ]),
            ),
            req(
                "models",
                Schema::Union(vec![Schema::Literal("all"), arr(model_id(), 1, 200)]),
            ),
            req("key", Schema::Union(key_opts)),
        ])),
        |p| {
            str_at(p, &["key", "by"]).as_deref() != Some("oauth")
                || (str_at(p, &["source", "type"]).as_deref() == Some("catalog")
                    && str_at(p, &["source", "provider"]).as_deref() == Some("openai"))
        },
    )
}

fn system_one_provider() -> Schema {
    strict(vec![
        req("id", org_id()),
        req("name", name()),
        req("endpoint", Schema::HttpsUrl),
        req(
            "models",
            arr(
                strict(vec![
                    req("id", model_id()),
                    req("name", name()),
                    req(
                        "questionTypes",
                        arr(Schema::Enum(&["noul", "choice", "score"]), 1, usize::MAX),
                    ),
                ]),
                1,
                200,
            ),
        ),
        req("key", firm_key()),
    ])
}

fn ocr_engine() -> Schema {
    strict(vec![
        req("id", org_id()),
        req("label", name()),
        req(
            "kind",
            Schema::Enum(&["chat-completions", "mistral-ocr", "paddleocr"]),
        ),
        req("model", model_id()),
        req("endpoint", Schema::HttpsUrl),
        req("key", firm_key()),
    ])
}

// ---------------------------------------------------------------- catalog

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    App,
    Server,
    Engine,
}

impl Scope {
    pub fn as_str(self) -> &'static str {
        match self {
            Scope::App => "app",
            Scope::Server => "server",
            Scope::Engine => "engine",
        }
    }
}

pub struct Definition {
    pub key: &'static str,
    pub section: &'static str,
    pub scope: Scope,
    /// `true`: `enforced` only; `false`: `enforced` or `default`.
    pub enforced_only: bool,
    schema: Schema,
}

fn def(
    key: &'static str,
    section: &'static str,
    scope: Scope,
    enforced_only: bool,
    schema: Schema,
) -> Definition {
    Definition {
        key,
        section,
        scope,
        enforced_only,
        schema,
    }
}

/// `orgPolicyDefinitions`, in declaration order (= `ORG_POLICY_KEYS`).
pub fn definitions() -> &'static [Definition] {
    static D: std::sync::OnceLock<Vec<Definition>> = std::sync::OnceLock::new();
    D.get_or_init(|| {
        use Scope::*;
        let b = || Schema::Bool;
        let list = || arr(s_any(1, usize::MAX), 0, usize::MAX);
        let review_model = || {
            strict(vec![
                req("providerId", s_any(1, usize::MAX)),
                req("model", s_any(1, usize::MAX)),
            ])
        };
        vec![
            def(
                "sandbox",
                "permissions",
                Engine,
                false,
                strict(vec![
                    req("enabled", b()),
                    req("networkMode", Schema::Enum(&["allow", "block", "approve"])),
                ]),
            ),
            def(
                "tools.permissions",
                "permissions",
                Engine,
                true,
                strict(vec![
                    opt("edit", permission_rule()),
                    opt("bash", permission_rule()),
                    opt("webfetch", permission_rule()),
                    opt("external_directory", permission_rule()),
                ]),
            ),
            def("ai.chat.allowCustom", "ai", Engine, true, b()),
            def("ai.systemOne.allowCustom", "ai", Server, true, b()),
            def("ai.ocr.allowCustom", "ai", Server, true, b()),
            def("connectors.allowCustom", "integrations", Engine, true, b()),
            def("plugins.allowCustom", "integrations", Engine, true, b()),
            def("skills.allowCustom", "integrations", Server, true, b()),
            def("storage.allowPersonal", "integrations", Server, true, b()),
            def("recorder.allow", "features", App, true, b()),
            def("officeAddins.allow", "features", App, true, b()),
            def("evaluations.allow", "features", App, true, b()),
            def(
                "extensions.builtIn",
                "features",
                App,
                true,
                strict(vec![
                    opt("open-computer-use", b()),
                    opt("computer-use", b()),
                    opt("google-workspace", b()),
                    opt("ris", b()),
                ]),
            ),
            def(
                "backOffice.sync",
                "sharing",
                Server,
                true,
                strict(vec![
                    req("enabled", b()),
                    ("modelEditors", list(), Presence::DefaultEmptyArray),
                    ("directoryEditors", list(), Presence::DefaultEmptyArray),
                    ("billingMembers", list(), Presence::DefaultEmptyArray),
                ]),
            ),
            def(
                "sharing.projects",
                "sharing",
                Server,
                true,
                strict(vec![req("allow", b())]),
            ),
            def(
                "hub.whoCanShare",
                "sharing",
                Server,
                true,
                Schema::Enum(&["members", "admins"]),
            ),
            def("privacy.shareAnonymousUsage", "privacy", App, true, b()),
            def(
                "updates.channel",
                "updates",
                App,
                true,
                Schema::Enum(&["stable", "prerelease", "alpha"]),
            ),
            def("updates.autoCheck", "updates", App, true, b()),
            def("updates.autoDownload", "updates", App, true, b()),
            def(
                "personalization.firmInstructions",
                "personalisation",
                Engine,
                true,
                s_trim(1, 12_000),
            ),
            def(
                "personalization.personality",
                "personalisation",
                Server,
                false,
                Schema::Enum(&["pragmatic", "professional", "friendly", "candid"]),
            ),
            def(
                "reviews.defaults",
                "reviews",
                Server,
                false,
                strict(vec![
                    opt("mode", Schema::Enum(&["jev", "mixed", "llm"])),
                    opt("jev", review_model()),
                    opt("llm", review_model()),
                    opt(
                        "minDecisionProbability",
                        Schema::Num {
                            min: 0.5,
                            max: 1.0,
                            int: false,
                        },
                    ),
                    opt("ocr", Schema::Enum(&["always", "missing-text"])),
                ]),
            ),
            def(
                "branding",
                "customization",
                App,
                false,
                strict(vec![
                    opt("appName", s_trim(1, 60)),
                    opt("sidebarBrandName", s_trim(1, 60)),
                    opt(
                        "logoDataUrl",
                        Schema::Str {
                            trim: false,
                            min: 0,
                            max: 400_000,
                            check: Some(logo_ok),
                        },
                    ),
                ]),
            ),
            def(
                "language",
                "language",
                App,
                false,
                Schema::Enum(&["en", "de"]),
            ),
            def(
                "notifications",
                "notifications",
                App,
                false,
                strict(vec![
                    opt("arrivals", b()),
                    opt("dueToday", b()),
                    opt("overdue", b()),
                    opt("scope", Schema::Enum(&["mine", "unassigned", "all"])),
                    opt("system", b()),
                    opt("appBadge", b()),
                ]),
            ),
            def(
                "ai.chat.providers",
                "models",
                Engine,
                true,
                arr(chat_provider(), 0, 20),
            ),
            def(
                "ai.systemOne.providers",
                "models",
                Server,
                true,
                arr(system_one_provider(), 0, 10),
            ),
            def(
                "ai.ocr.engines",
                "models",
                Server,
                true,
                arr(ocr_engine(), 0, 10),
            ),
            def(
                "ai.systemOne.model",
                "models",
                Server,
                false,
                strict(vec![req("providerId", org_id()), req("model", model_id())]),
            ),
            def("ai.ocr.defaultEngine", "models", Server, false, org_id()),
        ]
    })
}

pub fn definition(key: &str) -> Option<&'static Definition> {
    definitions().iter().find(|d| d.key == key)
}

/// `entryIssue(key, mode, value)`.
fn entry_issue(d: &Definition, mode: &str, value: Option<&JsValue>) -> Option<String> {
    if d.enforced_only && mode != "enforced" {
        return Some(format!("{} cannot be {mode}", d.key));
    }
    // `value` absent is `undefined`: every schema here rejects it.
    let Some(value) = value else {
        return Some(format!("{} has an invalid value", d.key));
    };
    if d.schema.parse(value).is_err() {
        return Some(format!("{} has an invalid value", d.key));
    }
    if d.key == "privacy.shareAnonymousUsage" && *value != JsValue::Bool(false) {
        return Some("Anonymous usage sharing can only be enforced off".into());
    }
    None
}

/// `RawEntrySchema` (`z.object({ mode, value: z.unknown().optional() })`): `(mode, value)`.
fn raw_entry(raw: &JsValue) -> Option<(String, Option<&JsValue>)> {
    let JsValue::Object(o) = raw else { return None };
    let mode = match o.get_str("mode") {
        Some(JsValue::String(m)) if *m == u("enforced") || *m == u("default") => s16(m),
        _ => return None,
    };
    Some((mode, o.get_str("value")))
}

/// Top-level `z.record(z.string(), z.unknown())` entries (own keys, `__proto__` skipped).
fn record_entries(input: &JsValue) -> Option<Vec<(String, &JsValue)>> {
    let JsValue::Object(o) = input else {
        return None;
    };
    Some(
        o.entries()
            .into_iter()
            .filter(|(k, _)| *k != u(PROTO).as_slice())
            .map(|(k, v)| (s16(k), v))
            .collect(),
    )
}

/// `parseOrgPolicyEntries(input)`: `{ key: { mode, value } }` with parsed (trimmed, defaulted) values.
pub fn parse_entries(input: &JsValue) -> JsObject {
    let mut out = JsObject::default();
    for (key, raw) in record_entries(input).unwrap_or_default() {
        let Some(d) = definition(&key) else { continue };
        let Some((mode, value)) = raw_entry(raw) else {
            continue;
        };
        if entry_issue(d, &mode, value).is_some() {
            continue;
        }
        let Some(Ok(parsed)) = value.map(|v| d.schema.parse(v)) else {
            continue;
        };
        let mut e = JsObject::default();
        e.set(u("mode"), JsValue::String(u(&mode)));
        e.set(u("value"), parsed);
        out.set(u(&key), JsValue::Object(e));
    }
    out
}

fn entry_value<'a>(entries: &'a JsObject, key: &str) -> Option<&'a JsValue> {
    match entries.get_str(key) {
        Some(JsValue::Object(e)) => e.get_str("value"),
        _ => None,
    }
}

fn list<'a>(entries: &'a JsObject, key: &str) -> &'a [JsValue] {
    match entry_value(entries, key) {
        Some(JsValue::Array(a)) => a,
        _ => &[],
    }
}

fn truthy(v: Option<&JsValue>) -> bool {
    match v {
        None | Some(JsValue::Null) => false,
        Some(JsValue::Bool(b)) => *b,
        Some(JsValue::Number(n)) => *n != 0.0 && !n.is_nan(),
        Some(JsValue::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn has_duplicates<T: PartialEq>(xs: &[T]) -> bool {
    xs.iter().enumerate().any(|(i, x)| xs[..i].contains(x))
}

/// `orgPolicyIssues(input)`.
pub fn issues(input: &JsValue) -> Vec<String> {
    let Some(record) = record_entries(input) else {
        return vec!["The policy must be an object".into()];
    };
    let mut out = Vec::new();
    for (key, raw) in &record {
        let Some(d) = definition(key) else {
            out.push(format!("Unknown setting {key}"));
            continue;
        };
        let issue = match raw_entry(raw) {
            Some((mode, value)) => entry_issue(d, &mode, value),
            None => Some(format!("{key} needs a mode and a value")),
        };
        out.extend(issue);
    }
    let entries = parse_entries(input);
    if truthy(entry_value(&entries, "updates.autoDownload"))
        && !truthy(entry_value(&entries, "updates.autoCheck"))
    {
        out.push(
            "Enforcing automatic downloads also needs automatic update checks enforced on".into(),
        );
    }
    let chat = list(&entries, "ai.chat.providers");
    let system_one = list(&entries, "ai.systemOne.providers");
    let engines = list(&entries, "ai.ocr.engines");
    let ids: Vec<Option<String>> = chat
        .iter()
        .chain(system_one)
        .chain(engines)
        .map(|e| str_at(e, &["id"]))
        .collect();
    if has_duplicates(&ids) {
        out.push("Provider and engine ids must be unique".into());
    }
    let catalog: Vec<String> = chat
        .iter()
        .filter(|p| str_at(p, &["source", "type"]).as_deref() == Some("catalog"))
        .filter_map(|p| str_at(p, &["source", "provider"]))
        .collect();
    if has_duplicates(&catalog) {
        out.push("ai.chat.providers names a catalog provider twice".into());
    }
    if let Some(model) = entry_value(&entries, "ai.systemOne.model") {
        let (pid, m) = (str_at(model, &["providerId"]), str_at(model, &["model"]));
        let offered = system_one.iter().any(|p| {
            str_at(p, &["id"]) == pid && matches!(get(p, &["models"]), Some(JsValue::Array(ms)) if ms.iter().any(|e| str_at(e, &["id"]) == m))
        });
        if !offered {
            out.push(
                "ai.systemOne.model names a model the firm's SystemOne providers do not offer"
                    .into(),
            );
        }
    }
    if let Some(JsValue::String(engine)) = entry_value(&entries, "ai.ocr.defaultEngine") {
        if !engine.is_empty()
            && !engines
                .iter()
                .any(|e| str_at(e, &["id"]) == Some(s16(engine)))
        {
            out.push("ai.ocr.defaultEngine names an engine the firm does not have".into());
        }
    }
    out
}

/// `orgPolicySecretRefs(entries)`: distinct `secretRef`s of firm keys, in first-seen order.
pub fn secret_refs(entries: &JsObject) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for key in [
        "ai.chat.providers",
        "ai.systemOne.providers",
        "ai.ocr.engines",
    ] {
        for p in list(entries, key) {
            if str_at(p, &["key", "by"]).as_deref() == Some("firm") {
                if let Some(r) = str_at(p, &["key", "secretRef"]) {
                    if !out.contains(&r) {
                        out.push(r);
                    }
                }
            }
        }
    }
    out
}
