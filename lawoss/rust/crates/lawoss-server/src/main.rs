//! `lawoss-server --listen 127.0.0.1:PORT --upstream http://127.0.0.1:NODE_PORT`
//! (or LAWOSS_RUST_LISTEN / LAWOSS_NODE_UPSTREAM). Binds loopback only by default.
use lawoss_server::{router, AppState};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let mut args = std::env::args().skip(1);
    let mut listen =
        std::env::var("LAWOSS_RUST_LISTEN").unwrap_or_else(|_| "127.0.0.1:4097".into());
    let mut upstream =
        std::env::var("LAWOSS_NODE_UPSTREAM").unwrap_or_else(|_| "http://127.0.0.1:4096".into());
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--listen" => listen = args.next().ok_or("--listen needs ADDR:PORT")?,
            "--upstream" => upstream = args.next().ok_or("--upstream needs a URL")?,
            "-h" | "--help" => {
                println!("lawoss-server --listen 127.0.0.1:4097 --upstream http://127.0.0.1:4096");
                return Ok(());
            }
            other => return Err(format!("unknown argument {other}").into()),
        }
    }
    let listener = tokio::net::TcpListener::bind(&listen).await?;
    tracing::info!(%listen, %upstream, "lawoss-server listening");
    axum::serve(listener, router(AppState::new(upstream.parse()?)))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
