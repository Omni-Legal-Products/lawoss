//! The front must be transparent: status, headers, streamed body, query and method reach Node unchanged.
use axum::{body::Body, extract::Request, response::Response, routing::any, Router};
use lawoss_server::{router, AppState};
use std::time::Duration;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

async fn spawn(app: Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("127.0.0.1:{}", addr.port())
}

/// Minimal raw HTTP/1.1 client (no extra dependency); returns the whole response text.
async fn raw(addr: &str, request: &str) -> String {
    let mut stream = TcpStream::connect(addr).await.unwrap();
    stream.write_all(request.as_bytes()).await.unwrap();
    let mut out = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut out))
        .await
        .unwrap()
        .unwrap();
    String::from_utf8_lossy(&out).into_owned()
}

async fn fake_node() -> String {
    spawn(
        Router::new()
            .route(
                "/echo",
                any(|req: Request| async move {
                    let method = req.method().to_string();
                    let query = req.uri().query().unwrap_or("").to_owned();
                    let auth = req
                        .headers()
                        .get("authorization")
                        .map(|v| v.to_str().unwrap().to_owned())
                        .unwrap_or_default();
                    let body = axum::body::to_bytes(req.into_body(), 1 << 20)
                        .await
                        .unwrap();
                    Response::builder()
                        .status(201)
                        .header("x-legalwork-updated-at", "42")
                        .body(Body::from(format!(
                            "{method}|{query}|{auth}|{}",
                            String::from_utf8_lossy(&body)
                        )))
                        .unwrap()
                }),
            )
            .route(
                "/events",
                any(|| async {
                    let frames = Frames(vec!["data: a\n\n", "data: b\n\n"].into_iter());
                    Response::builder()
                        .header("content-type", "text/event-stream")
                        .body(Body::new(frames))
                        .unwrap()
                }),
            ),
    )
    .await
}

/// Body that yields two SSE frames separately (exercises streaming, not buffering).
struct Frames(std::vec::IntoIter<&'static str>);
impl axum::body::HttpBody for Frames {
    type Data = axum::body::Bytes;
    type Error = std::convert::Infallible;
    fn poll_frame(
        mut self: std::pin::Pin<&mut Self>,
        _: &mut std::task::Context<'_>,
    ) -> std::task::Poll<Option<Result<hyper::body::Frame<Self::Data>, Self::Error>>> {
        std::task::Poll::Ready(self.0.next().map(|s| {
            Ok(hyper::body::Frame::data(axum::body::Bytes::from_static(
                s.as_bytes(),
            )))
        }))
    }
}

#[tokio::test]
async fn proxies_method_query_headers_and_body() {
    let node = fake_node().await;
    let front = spawn(router(AppState::new(
        format!("http://{node}").parse().unwrap(),
    )))
    .await;
    let response = raw(&front, &format!("POST /echo?a=1&b=%C5%A1 HTTP/1.1\r\nHost: {front}\r\nAuthorization: Bearer t0k\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello")).await;
    assert!(response.starts_with("HTTP/1.1 201"), "{response}");
    assert!(response
        .to_lowercase()
        .contains("x-legalwork-updated-at: 42"));
    assert!(response.to_lowercase().contains("x-lawoss-served-by: node"));
    assert!(
        response.ends_with("POST|a=1&b=%C5%A1|Bearer t0k|hello"),
        "{response}"
    );
}

#[tokio::test]
async fn streams_server_sent_events() {
    let node = fake_node().await;
    let front = spawn(router(AppState::new(
        format!("http://{node}").parse().unwrap(),
    )))
    .await;
    let response = raw(
        &front,
        &format!("GET /events HTTP/1.1\r\nHost: {front}\r\nConnection: close\r\n\r\n"),
    )
    .await;
    assert!(response.contains("text/event-stream"));
    assert!(
        response.contains("data: a") && response.contains("data: b"),
        "{response}"
    );
}

#[tokio::test]
async fn native_health_and_upstream_down() {
    let front = spawn(router(AppState::new("http://127.0.0.1:9".parse().unwrap()))).await;
    let health = raw(
        &front,
        &format!("GET /lawoss/rust/health HTTP/1.1\r\nHost: {front}\r\nConnection: close\r\n\r\n"),
    )
    .await;
    assert!(
        health.starts_with("HTTP/1.1 200") && health.contains("\"deadlineRules\""),
        "{health}"
    );
    assert!(health.to_lowercase().contains("x-lawoss-served-by: rust"));
    let down = raw(
        &front,
        &format!("GET /anything HTTP/1.1\r\nHost: {front}\r\nConnection: close\r\n\r\n"),
    )
    .await;
    assert!(
        down.starts_with("HTTP/1.1 502") && down.contains("upstream_unavailable"),
        "{down}"
    );
}

/// Every method other than GET on a path Rust serves natively must still reach Node: the Node
/// router owns e.g. `POST /workspace/:id/calendar` (create) and `DELETE …` on the same paths.
#[tokio::test]
async fn non_get_methods_on_native_paths_reach_node() {
    let node = spawn(Router::new().fallback(any(|req: Request| async move {
        Response::builder()
            .status(201)
            .header("x-seen", format!("{} {}", req.method(), req.uri().path()))
            .body(Body::from("node"))
            .unwrap()
    })))
    .await;
    let front = spawn(router(AppState::new(
        format!("http://{node}").parse().unwrap(),
    )))
    .await;
    let paths = [
        "/workspace/ws_a/calendar",
        "/workspace/ws_a/calendar/rules",
        "/workspace/ws_a/calendar/occurrences",
        "/workspace/ws_a/calendar/export",
        "/workspace/ws_a/lawoss/deadlines/availability",
    ];
    for path in paths {
        for method in ["POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"] {
            let body = if method == "HEAD" { "" } else { "{}" };
            let response = raw(
                &front,
                &format!(
                    "{method} {path} HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                ),
            )
            .await;
            assert!(
                response.starts_with("HTTP/1.1 201"),
                "{method} {path}: {response}"
            );
            assert!(
                response.to_ascii_lowercase().contains(
                    &format!("x-seen: {} {path}", method.to_ascii_lowercase()).to_ascii_lowercase()
                ),
                "{method} {path} did not reach Node: {response}"
            );
        }
    }
}

/// With desktop auth configured, OPTIONS on a native path is the Rust preflight (204), not 405.
#[tokio::test]
async fn options_on_native_paths_is_the_preflight() {
    let front = spawn(router(
        AppState::new("http://127.0.0.1:9".parse().unwrap()).with_auth(lawoss_auth::AuthConfig {
            token: "client-token-0123456789".into(),
            host_token: "host-token-0123456789".into(),
            cors_origins: vec!["*".into()],
        }),
    ))
    .await;
    for path in [
        "/workspace/ws_a/calendar",
        "/workspace/ws_a/calendar/export",
    ] {
        let response = raw(
            &front,
            &format!("OPTIONS {path} HTTP/1.1\r\nhost: x\r\norigin: http://localhost\r\naccess-control-request-method: POST\r\nconnection: close\r\n\r\n"),
        )
        .await;
        assert!(response.starts_with("HTTP/1.1 204"), "{path}: {response}");
        assert!(
            response
                .to_ascii_lowercase()
                .contains("x-lawoss-served-by: rust"),
            "{path}: {response}"
        );
    }
}
