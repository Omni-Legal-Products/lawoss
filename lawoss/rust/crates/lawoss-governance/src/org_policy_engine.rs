//! What the firm's policy changes in the engine and in member features (WP 1.4), ported from
//! `apps/server/src/{org-policy-engine,org-policy-ai,org-policy-items}.ts` and
//! `agent-sandbox/permissions.ts`. Inputs are the applied entry values (`appliedOrgPolicy(...)?.value`)
//! and the already-built provider/connector blocks; file writing stays with the store layer.

use lawoss_core::jsonc::{json_stringify, JsObject, JsValue};
use regex::Regex;

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}
fn s16(v: &[u16]) -> String {
    String::from_utf16_lossy(v)
}
fn jstr(s: &str) -> JsValue {
    JsValue::String(u(s))
}
fn obj(pairs: Vec<(&str, JsValue)>) -> JsValue {
    let mut o = JsObject::default();
    for (k, v) in pairs {
        o.set(u(k), v);
    }
    JsValue::Object(o)
}
fn field<'a>(v: &'a JsValue, k: &str) -> Option<&'a JsValue> {
    match v {
        JsValue::Object(o) => o.get_str(k),
        _ => None,
    }
}
fn str_field(v: &JsValue, k: &str) -> Option<String> {
    match field(v, k) {
        Some(JsValue::String(s)) => Some(s16(s)),
        _ => None,
    }
}

/// `permissionPatternMatches(input, pattern)` on a POSIX host.
pub fn permission_pattern_matches(input: &str, pattern: &str) -> bool {
    let mut expr = String::new();
    for c in pattern.replace('\\', "/").chars() {
        match c {
            '.' | '+' | '^' | '$' | '{' | '}' | '(' | ')' | '|' | '[' | ']' | '\\' => {
                expr.push('\\');
                expr.push(c);
            }
            '*' => expr.push_str(".*"),
            '?' => expr.push('.'),
            c => expr.push(c),
        }
    }
    if let Some(head) = expr.strip_suffix(" .*") {
        expr = format!("{head}( .*)?");
    }
    Regex::new(&format!("(?s)^(?:{expr})$")).is_ok_and(|r| r.is_match(&input.replace('\\', "/")))
}

fn is_action(v: Option<&JsValue>) -> Option<&'static str> {
    match v {
        Some(JsValue::String(s)) if *s == u("allow") => Some("allow"),
        Some(JsValue::String(s)) if *s == u("ask") => Some("ask"),
        Some(JsValue::String(s)) if *s == u("deny") => Some("deny"),
        _ => None,
    }
}

/// `permissionAction(permissions, tool, pattern, fallback)`: later matching rules win; an
/// invalid rule list fails closed.
pub fn permission_action(
    permissions: &JsValue,
    tool: &str,
    pattern: &str,
    fallback: &'static str,
) -> &'static str {
    let JsValue::Array(rules) = permissions else {
        return "deny";
    };
    let native = if tool == "bash" { "shell" } else { tool };
    let mut action = fallback;
    for rule in rules {
        let (Some(a), Some(r), Some(effect)) = (
            str_field(rule, "action"),
            str_field(rule, "resource"),
            is_action(field(rule, "effect")),
        ) else {
            return "deny";
        };
        if !matches!(rule, JsValue::Object(_)) {
            return "deny";
        }
        if permission_pattern_matches(native, &a) && permission_pattern_matches(pattern, &r) {
            action = effect;
        }
    }
    action
}

fn strictness(a: &str) -> u8 {
    match a {
        "allow" => 0,
        "ask" => 1,
        _ => 2,
    }
}

/// `enforcedRule(firm, own)`: for two plain actions the stricter one, otherwise the firm's rule.
fn enforced_rule(firm: &JsValue, own: &'static str) -> JsValue {
    match firm {
        JsValue::String(f) if strictness(own) > strictness(&s16(f)) => jstr(own),
        _ => firm.clone(),
    }
}

/// `orgPolicyPermissions(config, own)`: `(permission, enforced)` from the applied
/// `tools.permissions` value.
pub fn org_policy_permissions(
    tools_value: Option<&JsValue>,
    own: &[JsValue],
) -> Result<(Vec<JsValue>, Vec<JsValue>), &'static str> {
    let own_list = JsValue::Array(own.to_vec());
    let mut permission = own.to_vec();
    let mut enforced = Vec::new();
    if let Some(JsValue::Object(o)) = tools_value {
        for (tool, rule) in o.entries() {
            let tool = s16(tool);
            let action = if tool == "bash" {
                "shell".to_string()
            } else {
                tool
            };
            let effective =
                enforced_rule(rule, permission_action(&own_list, &action, "*", "allow"));
            let rules: Vec<(String, JsValue)> = match &effective {
                JsValue::String(_) => vec![("*".into(), effective.clone())],
                JsValue::Object(r) => r
                    .entries()
                    .into_iter()
                    .map(|(k, v)| (s16(k), v.clone()))
                    .collect(),
                _ => vec![],
            };
            for (resource, effect) in rules {
                let Some(effect) = is_action(Some(&effect)) else {
                    return Err("Invalid organization tool permission.");
                };
                let value = obj(vec![
                    ("action", jstr(&action)),
                    ("resource", jstr(&resource)),
                    ("effect", jstr(effect)),
                ]);
                enforced.push(value.clone());
                permission.push(value);
            }
        }
    }
    Ok((permission, enforced))
}

/// `buildOrgPolicyEngineLayer`.
pub fn build_engine_layer(
    enforced: &[JsValue],
    providers: &JsObject,
    connectors: &JsObject,
    enabled_providers: Option<&[String]>,
) -> JsObject {
    let mut layer = JsObject::default();
    if !enforced.is_empty() {
        layer.set(u("permissions"), JsValue::Array(enforced.to_vec()));
        layer.set(
            u("agents"),
            obj(vec![(
                "legalwork",
                obj(vec![("permissions", JsValue::Array(enforced.to_vec()))]),
            )]),
        );
    }
    if !providers.is_empty() {
        layer.set(u("providers"), JsValue::Object(providers.clone()));
    }
    if !connectors.is_empty() {
        layer.set(
            u("mcp"),
            obj(vec![("servers", JsValue::Object(connectors.clone()))]),
        );
    }
    if let Some(enabled) = enabled_providers {
        let mut policies = vec![obj(vec![
            ("action", jstr("provider.use")),
            ("resource", jstr("*")),
            ("effect", jstr("deny")),
        ])];
        policies.extend(enabled.iter().map(|r| {
            obj(vec![
                ("action", jstr("provider.use")),
                ("resource", jstr(r)),
                ("effect", jstr("allow")),
            ])
        }));
        layer.set(u("policies"), JsValue::Array(policies));
    }
    layer
}

/// `serializeLayer`: the file `orgPolicyEngineLayerIntact` compares byte for byte.
pub fn serialize_layer(layer: &JsObject) -> String {
    let mut o = JsObject::default();
    o.set(u("$schema"), jstr("https://opencode.ai/config.json"));
    for (k, v) in layer.entries() {
        o.set(k.to_vec(), v.clone());
    }
    json_stringify(&JsValue::Object(o))
}

fn providers(list: Option<&JsValue>) -> &[JsValue] {
    match list {
        Some(JsValue::Array(a)) => a,
        _ => &[],
    }
}

/// `orgChatEngineId`: a catalog provider runs as itself.
fn engine_id(p: &JsValue) -> String {
    match field(p, "source") {
        Some(s) if str_field(s, "type").as_deref() == Some("catalog") => {
            str_field(s, "provider").unwrap_or_default()
        }
        _ => str_field(p, "id").unwrap_or_default(),
    }
}

/// `orgChatEngineIds`.
pub fn org_chat_engine_ids(chat_providers: Option<&JsValue>) -> Vec<String> {
    providers(chat_providers).iter().map(engine_id).collect()
}

/// `orgEnabledProviders`: `None` unless the firm allows no chat providers of the member's own.
pub fn org_enabled_providers(
    allow_custom: Option<&JsValue>,
    chat_providers: Option<&JsValue>,
) -> Option<Vec<String>> {
    if allow_custom != Some(&JsValue::Bool(false)) {
        return None;
    }
    let mut out = vec!["eigenwelt".to_string()];
    out.extend(org_chat_engine_ids(chat_providers));
    Some(out)
}

/// `orgChatModelSelection(config, own)`: intersect restrictions sharing an engine id.
pub fn org_chat_model_selection(own: &JsObject, chat_providers: Option<&JsValue>) -> JsObject {
    let mut selections = own.clone();
    for p in providers(chat_providers) {
        let Some(JsValue::Array(models)) = field(p, "models") else {
            continue;
        };
        let id = u(&engine_id(p));
        let next = match selections.get(&id) {
            None => models.clone(),
            Some(JsValue::Array(prev)) => models
                .iter()
                .filter(|m| prev.contains(m))
                .cloned()
                .collect(),
            Some(_) => models.clone(),
        };
        selections.set(id, JsValue::Array(next));
    }
    selections
}

/// `orgOcr` without the secret resolver: `{ engines, defaultEngineId, allowCustom }`.
pub fn org_ocr(
    engines: Option<&JsValue>,
    default_engine: Option<&JsValue>,
    allow_custom: Option<&JsValue>,
) -> JsValue {
    let list = providers(engines)
        .iter()
        .map(|e| {
            let key = field(e, "key").cloned().unwrap_or(JsValue::Null);
            let by = str_field(&key, "by").unwrap_or_default();
            let api_key_ref = if by == "firm" {
                format!("org:{}", str_field(&key, "secretRef").unwrap_or_default())
            } else {
                format!("member:{}", str_field(e, "id").unwrap_or_default())
            };
            let get = |k: &str| field(e, k).cloned().unwrap_or(JsValue::Null);
            obj(vec![
                ("id", get("id")),
                ("label", get("label")),
                ("kind", get("kind")),
                ("model", get("model")),
                ("endpoint", get("endpoint")),
                ("apiKeyRef", jstr(&api_key_ref)),
                ("languages", JsValue::Null),
                ("maxTokens", JsValue::Number(8192.0)),
                ("firmKey", jstr(&by)),
            ])
        })
        .collect();
    obj(vec![
        ("engines", JsValue::Array(list)),
        (
            "defaultEngineId",
            default_engine.cloned().unwrap_or(JsValue::Null),
        ),
        (
            "allowCustom",
            JsValue::Bool(allow_custom != Some(&JsValue::Bool(false))),
        ),
    ])
}

pub const BUILT_IN_CONNECTORS: [&str; 2] = ["open-computer-use", "legalwork-ui"];

fn built_in_allowed(policy: Option<&JsValue>, name: &str) -> bool {
    let get = |k: &str| policy.and_then(|p| field(p, k));
    let enabled = if name == "open-computer-use" {
        get(name).or_else(|| get("computer-use"))
    } else {
        get(name)
    };
    enabled != Some(&JsValue::Bool(false))
}

/// `allowedMemberConnectors(config, mcp)`: the names kept, in order.
pub fn allowed_member_connectors(
    names: &[String],
    connectors_allow_custom: Option<&JsValue>,
    built_in: Option<&JsValue>,
) -> Vec<String> {
    let custom = connectors_allow_custom != Some(&JsValue::Bool(false));
    names
        .iter()
        .filter(|n| {
            if BUILT_IN_CONNECTORS.contains(&n.as_str()) {
                built_in_allowed(built_in, n)
            } else {
                custom
            }
        })
        .cloned()
        .collect()
}

/// `requireConnectorAllowed`: `Ok(Some(key))` when the boolean policy `key` decides
/// (`requireOrgPolicyAllows`), `Err` when a built-in extension is switched off.
pub fn require_connector_allowed(
    name: &str,
    built_in: Option<&JsValue>,
) -> Result<Option<&'static str>, (u16, &'static str, &'static str, &'static str)> {
    if !BUILT_IN_CONNECTORS.contains(&name) {
        return Ok(Some("connectors.allowCustom"));
    }
    if !built_in_allowed(built_in, name) {
        return Err((
            403,
            "org_policy_disallowed",
            "Your organization has switched off this extension.",
            "extensions.builtIn",
        ));
    }
    Ok(None)
}

/// `requireHubInstallAllowed`: the boolean policy key to check, if any.
pub fn hub_install_policy_key(hub_kind: &str) -> Option<&'static str> {
    match hub_kind {
        "mcp" | "integration" => Some("connectors.allowCustom"),
        "plugin" => Some("plugins.allowCustom"),
        "skill" | "workflow" => Some("skills.allowCustom"),
        _ => None,
    }
}
