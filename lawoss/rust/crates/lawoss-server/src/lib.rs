//! LAWOSS server front (phase 2 of docs/rust/PLAN.md).
//!
//! Strangler pattern: the Rust server owns the listening port. Routes ported to Rust are served
//! natively; every other request is streamed unchanged to the existing Node server (`upstream`).
//! Streaming in both directions keeps SSE (`/events`) and large uploads working.
//! Each response carries `x-lawoss-served-by: rust | node` so parity tests and logs can tell them apart.

use axum::{
    body::Body,
    extract::{Query, Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use lawoss_auth::{
    apply_cors, authenticate, require_scope, AuthConfig, AuthMode, Decision, TokenScope,
};
use serde_json::json;
use std::path::PathBuf;
use std::sync::Arc;

pub mod calendar;

pub const SERVED_BY: HeaderName = HeaderName::from_static("x-lawoss-served-by");

#[derive(Clone)]
pub struct AppState {
    pub upstream: Arc<Uri>,
    /// Known only when the tokens come from CLI/env/server.json. Without it every authenticated
    /// native route defers to Node (Node may have generated random tokens).
    pub auth: Option<Arc<AuthConfig>>,
    /// Test-only decision probe (`LAWOSS_RUST_AUTH_PROBE=1`); never enabled in releases.
    pub auth_probe: bool,
    /// `runtime.sqlite` of the Node server behind this front (`runtimeDbPath`). Without it, routes
    /// that need workspace or project state defer to Node.
    pub runtime_db: Option<Arc<PathBuf>>,
    /// `LAWOSS_EIGENWELT_FIRM_SERVICES=1` (lawoss/commercial-services.ts).
    pub firm_services: bool,
    client: Client<hyper_util::client::legacy::connect::HttpConnector, Body>,
}

impl AppState {
    pub fn new(upstream: Uri) -> Self {
        Self {
            upstream: Arc::new(upstream),
            auth: None,
            auth_probe: false,
            runtime_db: None,
            firm_services: std::env::var("LAWOSS_EIGENWELT_FIRM_SERVICES").as_deref() == Ok("1"),
            client: Client::builder(TokioExecutor::new()).build_http(),
        }
    }
    pub fn with_runtime_db(mut self, path: PathBuf) -> Self {
        self.runtime_db = Some(Arc::new(path));
        self
    }
    pub fn with_auth(mut self, auth: AuthConfig) -> Self {
        self.auth = Some(Arc::new(auth));
        self
    }
}

/// Native routes. Keep each one behind the same path and contract as the Node route it replaces,
/// and add it to `docs/rust/PORTING.md` (route ledger) in the same PR.
pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/lawoss/rust/health", get(health))
        .route("/lawoss/rust/whoami", get(whoami))
        .route("/lawoss/rust/auth-probe", get(auth_probe))
        // WP 2.3: `apps/server/src/lawoss/deadlines/routes.ts` (`GET …/availability`, client auth, no scope).
        .route(
            "/workspace/{id}/lawoss/deadlines/availability",
            get(deadline_availability),
        )
        // WP 2.2/2.3: `apps/server/src/routes/calendar.ts` (`GET …/calendar/rules`, client auth, viewer).
        .route("/workspace/{id}/calendar/rules", get(calendar_rules))
        .fallback(fallback)
        .with_state(state)
}

async fn health(State(state): State<AppState>) -> Response {
    let mut response = Json(json!({
        "ok": true,
        "server": "lawoss-server",
        "version": env!("CARGO_PKG_VERSION"),
        "deadlineRules": lawoss_deadlines::DEADLINE_RULE_VERSION,
        "upstream": state.upstream.to_string(),
    }))
    .into_response();
    response
        .headers_mut()
        .insert(SERVED_BY, HeaderValue::from_static("rust"));
    response
}

/// Native authenticated route helper: `Ok(actor)`, an error response, or `None` = defer to Node.
fn auth_native(
    state: &AppState,
    mode: AuthMode,
    scope: Option<TokenScope>,
    method: &Method,
    headers: &HeaderMap,
) -> Option<Result<Option<lawoss_auth::Actor>, Response>> {
    let config = state.auth.as_deref()?;
    let error = |e: lawoss_auth::ApiError| {
        let mut r = (
            StatusCode::from_u16(e.status).unwrap_or(StatusCode::UNAUTHORIZED),
            Json(e.body()),
        )
            .into_response();
        r.headers_mut()
            .insert(SERVED_BY, HeaderValue::from_static("rust"));
        apply_cors(r.headers_mut(), headers, method, config);
        r
    };
    match authenticate(config, mode, headers) {
        Ok(Decision::DeferToNode(_)) => None,
        Ok(Decision::Actor(actor)) => Some(match scope.map(|s| require_scope(actor.as_ref(), s)) {
            Some(Err(e)) => Err(error(e)),
            _ => Ok(actor),
        }),
        Err(e) => Some(Err(error(e))),
    }
}

fn native_json(
    state: &AppState,
    method: &Method,
    headers: &HeaderMap,
    value: serde_json::Value,
) -> Response {
    let mut r = Json(value).into_response();
    r.headers_mut()
        .insert(SERVED_BY, HeaderValue::from_static("rust"));
    if let Some(config) = state.auth.as_deref() {
        apply_cors(r.headers_mut(), headers, method, config);
    }
    r
}

/// `GET /lawoss/rust/whoami` (LAWOSS-only, client auth): the actor as Rust sees it.
async fn whoami(State(state): State<AppState>, request: Request) -> Response {
    let (method, headers) = (request.method().clone(), request.headers().clone());
    match auth_native(
        &state,
        AuthMode::Client,
        Some(TokenScope::Viewer),
        &method,
        &headers,
    ) {
        None => proxy(State(state), request).await,
        Some(Err(response)) => response,
        Some(Ok(actor)) => native_json(&state, &method, &headers, json!({ "actor": actor })),
    }
}

/// The CZ/SK deadline workflow switch, read like Node (`LAWOSS_DEADLINE_WORKFLOW === "1"`).
pub fn deadline_workflow_enabled() -> bool {
    std::env::var("LAWOSS_DEADLINE_WORKFLOW").as_deref() == Ok("1")
}

/// Body of `GET /workspace/:id/lawoss/deadlines/availability`, same keys and order as Node.
/// The workspace id is not resolved by Node either. `None` when the bundled catalogue fails its
/// checksums (Node would fail to start; defer to it).
pub fn deadline_availability_body(enabled: bool) -> Option<serde_json::Value> {
    let catalogue = lawoss_deadlines_czsk::proposed_catalogue().ok()?;
    let approved = |rule: &&serde_json::Value| rule["status"] == "approved";
    let approved_profiles: Vec<_> = catalogue
        .rules
        .iter()
        .filter(approved)
        .map(|rule| json!({ "id": rule["id"], "jurisdiction": rule["jurisdiction"], "version": rule["version"] }))
        .collect();
    let proposed_profiles: Vec<_> = catalogue
        .rules
        .iter()
        .map(|rule| {
            json!({
                "id": rule["id"], "jurisdiction": rule["jurisdiction"], "version": rule["version"],
                "status": rule["status"], "sources": rule["sources"], "exclusions": rule["exclusions"],
            })
        })
        .collect();
    let legal_review_required = approved_profiles.is_empty();
    Some(json!({
        "enabled": enabled,
        "approvedProfiles": approved_profiles,
        "proposedProfiles": proposed_profiles,
        "legalReviewRequired": legal_review_required,
    }))
}

async fn deadline_availability(State(state): State<AppState>, request: Request) -> Response {
    let (method, headers) = (request.method().clone(), request.headers().clone());
    let Some(body) = deadline_availability_body(deadline_workflow_enabled()) else {
        return proxy(State(state), request).await;
    };
    match auth_native(&state, AuthMode::Client, None, &method, &headers) {
        None => proxy(State(state), request).await,
        Some(Err(response)) => response,
        Some(Ok(_)) => native_json(&state, &method, &headers, body),
    }
}

/// Native workspace + calendar-sharing gate of the calendar routes (`route()` in routes/calendar.ts).
/// `Ok(None)` = defer to Node.
fn calendar_gate(
    state: &AppState,
    id: &str,
) -> Result<Option<()>, (u16, &'static str, &'static str)> {
    use lawoss_store::runtime::{calendar_visible, runtime_dir, Outcome, Registry, RuntimeDb};
    let Some(db_path) = state.runtime_db.as_deref() else {
        return Ok(None);
    };
    let Some(registry) = Registry::load(&runtime_dir(&db_path.to_string_lossy())) else {
        return Ok(None);
    };
    let workspace = match registry.resolve_workspace(id) {
        Outcome::Ok(w) => w,
        Outcome::Api {
            status,
            code,
            message,
        } => return Err((status, code, message)),
        Outcome::Defer(_) => return Ok(None),
    };
    // Node also seeds a writable project on its first resolve. Rust never writes; the seeding is
    // idempotent and runs on the next Node-served request of the project (PORTING.md, WP 2.2).
    let Ok(db) = RuntimeDb::open(db_path) else {
        return Ok(None);
    };
    let Ok(link) = db.project_link(&workspace.id) else {
        return Ok(None);
    };
    match calendar_visible(link.as_ref(), state.firm_services) {
        Outcome::Ok(true) => Ok(Some(())),
        Outcome::Ok(false) => Err((
            403,
            "calendar_not_shared",
            "Calendar sharing is disabled for this project.",
        )),
        _ => Ok(None),
    }
}

async fn calendar_rules(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    request: Request,
) -> Response {
    let (method, headers) = (request.method().clone(), request.headers().clone());
    let Some(body) = calendar::rules_body() else {
        return proxy(State(state), request).await;
    };
    match auth_native(
        &state,
        AuthMode::Client,
        Some(TokenScope::Viewer),
        &method,
        &headers,
    ) {
        None => proxy(State(state), request).await,
        Some(Err(response)) => response,
        Some(Ok(_)) => {
            let gate = {
                let state = state.clone();
                tokio::task::spawn_blocking(move || calendar_gate(&state, &id)).await
            };
            let mut r = match gate {
                Ok(Ok(Some(()))) => (
                    [(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("application/json"),
                    )],
                    body,
                )
                    .into_response(),
                Ok(Err((status, code, message))) => (
                    StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
                    Json(json!({ "code": code, "message": message })),
                )
                    .into_response(),
                _ => return proxy(State(state), request).await,
            };
            r.headers_mut()
                .insert(SERVED_BY, HeaderValue::from_static("rust"));
            if let Some(config) = state.auth.as_deref() {
                apply_cors(r.headers_mut(), &headers, &method, config);
            }
            r
        }
    }
}

#[derive(serde::Deserialize)]
struct ProbeQuery {
    mode: String,
}
/// Test-only: the auth decision for `mode` without side effects (parity harness against Node).
async fn auth_probe(
    State(state): State<AppState>,
    Query(q): Query<ProbeQuery>,
    headers: HeaderMap,
) -> Response {
    if !state.auth_probe {
        return api_error(StatusCode::NOT_FOUND, "not_found", "Not found");
    }
    let mode = match q.mode.as_str() {
        "none" => AuthMode::None,
        "client" => AuthMode::Client,
        "host" => AuthMode::Host,
        "host-token" => AuthMode::HostToken,
        _ => return api_error(StatusCode::BAD_REQUEST, "mode", "mode"),
    };
    let Some(config) = state.auth.as_deref() else {
        return api_error(StatusCode::CONFLICT, "no_auth_config", "no auth config");
    };
    Json(match authenticate(config, mode, &headers) {
        Ok(Decision::Actor(actor)) => json!({ "ok": actor }),
        Ok(Decision::DeferToNode(why)) => json!({ "defer": why }),
        Err(e) => json!({ "status": e.status, "error": e.body() }),
    })
    .into_response()
}

/// Node answers every OPTIONS preflight with 204 + CORS before routing; do it natively when the
/// CORS policy is known, otherwise proxy.
async fn fallback(State(state): State<AppState>, request: Request) -> Response {
    if request.method() == Method::OPTIONS {
        if let Some(config) = state.auth.as_deref() {
            let mut r = StatusCode::NO_CONTENT.into_response();
            r.headers_mut()
                .insert(SERVED_BY, HeaderValue::from_static("rust"));
            apply_cors(r.headers_mut(), request.headers(), &Method::OPTIONS, config);
            return r;
        }
    }
    proxy(State(state), request).await
}

/// Same body shape as the Node `ApiErrorBody` (`{ code, message }`).
fn api_error(status: StatusCode, code: &str, message: &str) -> Response {
    let mut response = (status, Json(json!({ "code": code, "message": message }))).into_response();
    response
        .headers_mut()
        .insert(SERVED_BY, HeaderValue::from_static("rust"));
    response
}

async fn proxy(State(state): State<AppState>, mut request: Request) -> Response {
    let path_and_query = request
        .uri()
        .path_and_query()
        .map(|p| p.as_str())
        .unwrap_or("/")
        .to_owned();
    let Ok(target) = Uri::builder()
        .scheme(state.upstream.scheme_str().unwrap_or("http"))
        .authority(
            state
                .upstream
                .authority()
                .map(|a| a.as_str())
                .unwrap_or("127.0.0.1"),
        )
        .path_and_query(path_and_query)
        .build()
    else {
        return api_error(
            StatusCode::BAD_REQUEST,
            "invalid_path",
            "The request path cannot be forwarded.",
        );
    };
    *request.uri_mut() = target;
    // The Node server validates Host/Origin itself; forward the upstream authority as Host.
    if let Some(authority) = state.upstream.authority() {
        if let Ok(value) = HeaderValue::from_str(authority.as_str()) {
            request.headers_mut().insert(header::HOST, value);
        }
    }
    match state.client.request(request).await {
        Ok(upstream) => {
            let mut response = upstream.map(Body::new);
            response
                .headers_mut()
                .insert(SERVED_BY, HeaderValue::from_static("node"));
            response
        }
        Err(error) => {
            tracing::warn!(%error, "upstream Node server unavailable");
            api_error(
                StatusCode::BAD_GATEWAY,
                "upstream_unavailable",
                "The LAWOSS server is starting or unavailable. Try again shortly.",
            )
        }
    }
}

#[cfg(test)]
mod availability_tests {
    use super::deadline_availability_body;

    #[test]
    fn availability_lists_every_bundled_profile_and_requires_review() {
        let body = deadline_availability_body(true).expect("bundled catalogue checksums");
        assert_eq!(body["enabled"], true);
        assert_eq!(body["approvedProfiles"].as_array().map(Vec::len), Some(0));
        let proposed = body["proposedProfiles"].as_array().expect("array");
        assert_eq!(proposed.len(), 4);
        assert!(proposed.iter().all(|p| p["status"] == "synthetic_only"));
        assert_eq!(body["legalReviewRequired"], true);
        let keys: Vec<_> = body.as_object().unwrap().keys().cloned().collect();
        assert_eq!(
            keys,
            [
                "enabled",
                "approvedProfiles",
                "proposedProfiles",
                "legalReviewRequired"
            ]
        );
        assert_eq!(deadline_availability_body(false).unwrap()["enabled"], false);
    }
}
