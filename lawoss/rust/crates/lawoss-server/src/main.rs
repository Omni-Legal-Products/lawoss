//! `lawoss-server --listen 127.0.0.1:PORT --upstream http://127.0.0.1:NODE_PORT`
//! (or LAWOSS_RUST_LISTEN / LAWOSS_NODE_UPSTREAM). Binds loopback only by default.
use lawoss_auth::{resolve_config, AuthConfig};
use lawoss_server::{router, AppState};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let mut args = std::env::args().skip(1);
    let (mut token, mut host_token, mut cors, mut config_path) =
        (None, None, None, std::env::var("LAWOSS_SERVER_CONFIG").ok());
    let mut listen =
        std::env::var("LAWOSS_RUST_LISTEN").unwrap_or_else(|_| "127.0.0.1:4097".into());
    let mut upstream =
        std::env::var("LAWOSS_NODE_UPSTREAM").unwrap_or_else(|_| "http://127.0.0.1:4096".into());
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--listen" => listen = args.next().ok_or("--listen needs ADDR:PORT")?,
            "--upstream" => upstream = args.next().ok_or("--upstream needs a URL")?,
            "--token" => token = Some(args.next().ok_or("--token needs a value")?),
            "--host-token" => host_token = Some(args.next().ok_or("--host-token needs a value")?),
            "--cors" => {
                cors = Some(
                    args.next()
                        .ok_or("--cors needs origins")?
                        .split(',')
                        .map(|s| s.trim().to_owned())
                        .filter(|s| !s.is_empty())
                        .collect(),
                )
            }
            "--config" => config_path = Some(args.next().ok_or("--config needs a path")?),
            "-h" | "--help" => {
                println!("lawoss-server --listen 127.0.0.1:4097 --upstream http://127.0.0.1:4096 [--config server.json] [--token T] [--host-token H] [--cors a,b]");
                return Ok(());
            }
            other => return Err(format!("unknown argument {other}").into()),
        }
    }
    let file = match &config_path {
        Some(path) => Some(serde_json::from_str::<serde_json::Value>(
            &std::fs::read_to_string(path)?,
        )?),
        None => None,
    };
    let (token, host_token, cors_origins) = resolve_config(token, host_token, cors, file.as_ref());
    let mut state = AppState::new(upstream.parse()?);
    match (token, host_token) {
        (Some(token), Some(host_token)) => {
            state = state.with_auth(AuthConfig {
                token,
                host_token,
                cors_origins,
            });
            tracing::info!("native authentication enabled");
        }
        _ => tracing::warn!(
            "tokens unknown (Node generates them); authenticated native routes defer to Node"
        ),
    }
    state.auth_probe = std::env::var("LAWOSS_RUST_AUTH_PROBE").as_deref() == Ok("1");
    let listener = tokio::net::TcpListener::bind(&listen).await?;
    tracing::info!(%listen, %upstream, "lawoss-server listening");
    axum::serve(listener, router(state))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
