//! LAWOSS server front (phase 2 of docs/rust/PLAN.md).
//!
//! Strangler pattern: the Rust server owns the listening port. Routes ported to Rust are served
//! natively; every other request is streamed unchanged to the existing Node server (`upstream`).
//! Streaming in both directions keeps SSE (`/events`) and large uploads working.
//! Each response carries `x-lawoss-served-by: rust | node` so parity tests and logs can tell them apart.

use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, HeaderName, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use serde_json::json;
use std::sync::Arc;

pub const SERVED_BY: HeaderName = HeaderName::from_static("x-lawoss-served-by");

#[derive(Clone)]
pub struct AppState {
    pub upstream: Arc<Uri>,
    client: Client<hyper_util::client::legacy::connect::HttpConnector, Body>,
}

impl AppState {
    pub fn new(upstream: Uri) -> Self {
        Self {
            upstream: Arc::new(upstream),
            client: Client::builder(TokioExecutor::new()).build_http(),
        }
    }
}

/// Native routes. Keep each one behind the same path and contract as the Node route it replaces,
/// and add it to `docs/rust/PORTING.md` (route ledger) in the same PR.
pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/lawoss/rust/health", get(health))
        .fallback(proxy)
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
