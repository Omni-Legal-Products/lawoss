//! Authentication and CORS for the LAWOSS server.
//!
//! Faithful port of `apps/server/src/server.ts` (`requireClient`, `requireHostToken`,
//! `requireClientScope`, `withCors`) and `utils.ts` (`hashToken`, `tokensMatch`). Requests whose
//! credentials depend on live Node runtime state are **not** decided here: the engine/wiki agent
//! token (`x-legalwork-wiki-agent-token`) and Office add-in tokens (`Bearer office_…`, HMAC over a
//! per-installation secret). For those, [`Decision::DeferToNode`] tells the front to proxy.

use http::{HeaderMap, HeaderValue, Method};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TokenScope {
    Viewer = 1,
    Collaborator = 2,
    Owner = 3,
}

/// Route auth modes from `routes/registry.ts`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthMode {
    None,
    Client,
    Host,
    HostToken,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Actor {
    #[serde(rename = "type")]
    pub kind: &'static str, // "host" | "remote"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    pub token_hash: String,
    pub scope: TokenScope,
}

/// `ApiError` with the Node wire shape (`formatError`: `{ code, message, details? }`).
#[derive(Debug, Clone, PartialEq)]
pub struct ApiError {
    pub status: u16,
    pub code: &'static str,
    pub message: &'static str,
    pub details: Option<Value>,
}
impl ApiError {
    fn new(status: u16, code: &'static str, message: &'static str) -> Self {
        Self {
            status,
            code,
            message,
            details: None,
        }
    }
    pub fn body(&self) -> Value {
        let mut body = json!({ "code": self.code, "message": self.message });
        if let Some(details) = &self.details {
            body["details"] = details.clone();
        }
        body
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    /// Authenticated (or `None` for `auth: "none"` routes).
    Actor(Option<Actor>),
    /// Credentials need Node runtime state; proxy the request unchanged.
    DeferToNode(&'static str),
}

/// Credentials and CORS settings, resolved like `config.ts` (CLI > env > server.json > default).
#[derive(Debug, Clone, Default)]
pub struct AuthConfig {
    pub token: String,
    pub host_token: String,
    pub cors_origins: Vec<String>,
}

pub fn hash_token(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Constant-time comparison of SHA-256 digests; an empty side never matches.
pub fn tokens_match(candidate: &str, expected: &str) -> bool {
    if candidate.is_empty() || expected.is_empty() {
        return false;
    }
    Sha256::digest(candidate.as_bytes())
        .ct_eq(&Sha256::digest(expected.as_bytes()))
        .into()
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}

/// JS `/^Bearer\s+(.+)$/i` on a header value. Returns the captured token.
fn bearer(value: &str) -> Option<&str> {
    let rest = value
        .get(..6)
        .filter(|p| p.eq_ignore_ascii_case("bearer"))
        .map(|_| &value[6..])?;
    let trimmed = rest.trim_start_matches(is_js_space);
    let spaces = rest.len() - trimmed.len();
    if spaces == 0 || rest.contains(['\n', '\r']) {
        return None;
    }
    // `\s+` is greedy but backtracks so `.+` gets at least one char.
    if trimmed.is_empty() {
        let last = rest.char_indices().last()?.0;
        return (last > 0 || spaces > 1).then(|| &rest[last..]);
    }
    Some(trimmed)
}
fn is_js_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn require_host_token(headers: &HeaderMap, config: &AuthConfig) -> Result<Actor, ApiError> {
    match header(headers, "x-legalwork-host-token") {
        Some(t) if tokens_match(t, &config.host_token) => Ok(host_actor(t)),
        _ => Err(ApiError::new(401, "unauthorized", "Invalid host token")),
    }
}
fn host_actor(token: &str) -> Actor {
    Actor {
        kind: "host",
        client_id: None,
        token_hash: hash_token(token),
        scope: TokenScope::Owner,
    }
}
fn office_bearer(headers: &HeaderMap) -> bool {
    header(headers, "authorization")
        .and_then(bearer)
        .is_some_and(|t| t.starts_with("office_"))
}

fn require_client(headers: &HeaderMap, config: &AuthConfig) -> Result<Actor, ApiError> {
    if let Some(t) = header(headers, "x-legalwork-host-token") {
        if tokens_match(t, &config.host_token) {
            return Ok(host_actor(t));
        }
    }
    let invalid = || ApiError::new(401, "unauthorized", "Invalid bearer token");
    let token = header(headers, "authorization").unwrap_or("");
    let token = bearer(token).ok_or_else(invalid)?;
    let trimmed = token.trim_matches(is_js_space);
    if trimmed.is_empty() || !tokens_match(trimmed, &config.token) {
        return Err(invalid());
    }
    Ok(Actor {
        kind: "remote",
        client_id: header(headers, "x-legalwork-client-id").map(str::to_owned),
        token_hash: hash_token(token),
        scope: TokenScope::Collaborator,
    })
}

/// Authenticate a matched route, in the same order as the Node dispatcher.
pub fn authenticate(
    config: &AuthConfig,
    mode: AuthMode,
    headers: &HeaderMap,
) -> Result<Decision, ApiError> {
    if headers.contains_key("x-legalwork-wiki-agent-token") {
        return Ok(Decision::DeferToNode("engine/wiki agent credential"));
    }
    match mode {
        AuthMode::None => Ok(Decision::Actor(None)),
        AuthMode::HostToken => {
            require_host_token(headers, config).map(|a| Decision::Actor(Some(a)))
        }
        AuthMode::Host | AuthMode::Client if office_bearer(headers) => {
            Ok(Decision::DeferToNode("Office add-in credential"))
        }
        AuthMode::Host => require_host_token(headers, config).map(|a| Decision::Actor(Some(a))),
        AuthMode::Client => require_client(headers, config).map(|a| Decision::Actor(Some(a))),
    }
}

/// `requireClientScope`.
pub fn require_scope(actor: Option<&Actor>, required: TokenScope) -> Result<(), ApiError> {
    let Some(actor) = actor else {
        return Err(ApiError::new(401, "unauthorized", "Missing token scope"));
    };
    if actor.scope < required {
        let mut error = ApiError::new(403, "forbidden", "Insufficient token scope");
        error.details = Some(json!({ "required": required, "scope": actor.scope }));
        return Err(error);
    }
    Ok(())
}

pub const CORS_ALLOW_HEADERS: &str = "Authorization, Content-Type, X-LegalWork-Host-Token, X-LegalWork-Client-Id, X-OpenCode-Directory, X-Opencode-Directory, x-opencode-directory, X-Lawoss-Resident-Only";

/// `withCors`: adds CORS headers for allowed origins (or `*`).
pub fn apply_cors(
    response: &mut HeaderMap,
    request: &HeaderMap,
    method: &Method,
    config: &AuthConfig,
) {
    let origin = header(request, "origin");
    let allow = if config.cors_origins.iter().any(|o| o == "*") {
        Some("*".to_owned())
    } else {
        origin
            .filter(|o| config.cors_origins.iter().any(|a| a == o))
            .map(str::to_owned)
    };
    let Some(allow) = allow.and_then(|a| HeaderValue::from_str(&a).ok()) else {
        return;
    };
    response.insert("access-control-allow-origin", allow);
    response.insert(
        "access-control-allow-headers",
        HeaderValue::from_static(CORS_ALLOW_HEADERS),
    );
    response.insert(
        "access-control-expose-headers",
        HeaderValue::from_static("X-LegalWork-Updated-At"),
    );
    response.insert(
        "access-control-allow-methods",
        HeaderValue::from_static("GET,POST,PUT,PATCH,DELETE,OPTIONS"),
    );
    if method == Method::OPTIONS {
        response.insert("access-control-max-age", HeaderValue::from_static("600"));
    }
    response.insert("vary", HeaderValue::from_static("Origin"));
}

/// Resolve tokens and CORS like `apps/server/src/config.ts`: CLI flags, then `LEGALWORK_*` env,
/// then `server.json`. Returns `None` for a token that cannot be known (Node then generated a random
/// one); the front must defer every authenticated route in that case.
pub fn resolve_config(
    cli_token: Option<String>,
    cli_host: Option<String>,
    cli_cors: Option<Vec<String>>,
    file: Option<&Value>,
) -> (Option<String>, Option<String>, Vec<String>) {
    let env = |k: &str| std::env::var(k).ok();
    let file_str = |k: &str| {
        file.and_then(|f| f.get(k))
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    let token = cli_token
        .or_else(|| env("LEGALWORK_TOKEN"))
        .or_else(|| file_str("token"));
    let host = cli_host
        .or_else(|| env("LEGALWORK_HOST_TOKEN"))
        .or_else(|| file_str("hostToken"));
    let parse = |s: &str| {
        s.split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let cors = cli_cors
        .or_else(|| env("LEGALWORK_CORS_ORIGINS").map(|s| parse(&s)))
        .or_else(|| {
            file.and_then(|f| f.get("corsOrigins"))
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
        })
        .unwrap_or_else(|| vec!["*".into()]);
    (token, host, cors)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn h(pairs: &[(&str, &str)]) -> HeaderMap {
        let mut m = HeaderMap::new();
        for (k, v) in pairs {
            m.insert(
                http::HeaderName::from_bytes(k.as_bytes()).unwrap(),
                HeaderValue::from_str(v).unwrap(),
            );
        }
        m
    }
    fn cfg() -> AuthConfig {
        AuthConfig {
            token: "tok".into(),
            host_token: "host".into(),
            cors_origins: vec!["*".into()],
        }
    }

    #[test]
    fn bearer_regex_semantics() {
        assert_eq!(bearer("Bearer abc"), Some("abc"));
        assert_eq!(bearer("bearer   abc "), Some("abc "));
        assert_eq!(bearer("BEARER\tabc"), Some("abc"));
        assert_eq!(bearer("Bearerabc"), None);
        assert_eq!(bearer("Bearer "), None);
        assert_eq!(bearer("Bearer  "), Some(" "));
        assert_eq!(bearer("Basic abc"), None);
    }

    #[test]
    fn modes() {
        let c = cfg();
        let ok = |m, hs: &[(&str, &str)]| authenticate(&c, m, &h(hs));
        assert!(matches!(
            ok(AuthMode::Client, &[("authorization", "Bearer tok")]),
            Ok(Decision::Actor(Some(Actor {
                kind: "remote",
                scope: TokenScope::Collaborator,
                ..
            })))
        ));
        assert!(matches!(
            ok(AuthMode::Client, &[("x-legalwork-host-token", "host")]),
            Ok(Decision::Actor(Some(Actor {
                kind: "host",
                scope: TokenScope::Owner,
                ..
            })))
        ));
        assert_eq!(
            ok(AuthMode::Client, &[("authorization", "Bearer nope")])
                .unwrap_err()
                .message,
            "Invalid bearer token"
        );
        assert_eq!(
            ok(AuthMode::Host, &[("authorization", "Bearer tok")])
                .unwrap_err()
                .message,
            "Invalid host token"
        );
        assert!(matches!(
            ok(AuthMode::Host, &[("authorization", "Bearer office_x")]),
            Ok(Decision::DeferToNode(_))
        ));
        assert!(ok(AuthMode::HostToken, &[("authorization", "Bearer office_x")]).is_err());
        assert!(matches!(
            ok(AuthMode::None, &[("x-legalwork-wiki-agent-token", "z")]),
            Ok(Decision::DeferToNode(_))
        ));
        assert_eq!(ok(AuthMode::None, &[]), Ok(Decision::Actor(None)));
        assert!(!tokens_match("", ""));
    }

    #[test]
    fn scopes_and_cors() {
        let viewer = Actor {
            kind: "remote",
            client_id: None,
            token_hash: String::new(),
            scope: TokenScope::Viewer,
        };
        let e = require_scope(Some(&viewer), TokenScope::Collaborator).unwrap_err();
        assert_eq!(
            (e.status, e.body()["details"].clone()),
            (
                403,
                json!({ "required": "collaborator", "scope": "viewer" })
            )
        );
        assert_eq!(
            require_scope(None, TokenScope::Viewer).unwrap_err().status,
            401
        );
        let mut out = HeaderMap::new();
        let only = AuthConfig {
            cors_origins: vec!["app://x".into()],
            ..cfg()
        };
        apply_cors(&mut out, &h(&[("origin", "app://y")]), &Method::GET, &only);
        assert!(out.is_empty());
        apply_cors(
            &mut out,
            &h(&[("origin", "app://x")]),
            &Method::OPTIONS,
            &only,
        );
        assert_eq!(out["access-control-allow-origin"], "app://x");
        assert_eq!(out["access-control-max-age"], "600");
    }
}
