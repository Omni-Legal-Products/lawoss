//! `lawoss-server --listen 127.0.0.1:PORT --upstream http://127.0.0.1:NODE_PORT`
//! (or LAWOSS_RUST_LISTEN / LAWOSS_NODE_UPSTREAM). Binds loopback only by default.
use lawoss_auth::{resolve_config, AuthConfig};
use lawoss_server::{router, AppState};
use std::io::Write;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

/// Desktop launch uses one bounded frame on an inherited pipe. Keeping that pipe
/// open ties this stateless proxy's lifetime to Electron even after a hard crash.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesktopAuth {
    client_token: String,
    host_token: String,
    /// Node's `--config` (server.json); locates `runtime.sqlite` for state-backed native routes.
    #[serde(default)]
    config_path: Option<String>,
    /// `LEGALWORK_RUNTIME_DB` of the desktop (the front gets no environment).
    #[serde(default)]
    runtime_db: Option<String>,
    /// `LAWOSS_EIGENWELT_FIRM_SERVICES=1` of the desktop.
    #[serde(default)]
    firm_services: Option<bool>,
}

/// `runtimeDbPath` for this front: Node's config path (`--config`, `LEGALWORK_SERVER_CONFIG`,
/// else `~/.config/legalwork/server.json`) plus `LEGALWORK_RUNTIME_DB`.
fn runtime_db(config_path: Option<&str>, override_db: Option<&str>) -> Option<std::path::PathBuf> {
    let env_config = std::env::var("LEGALWORK_SERVER_CONFIG").ok();
    let env_db = std::env::var("LEGALWORK_RUNTIME_DB").ok();
    let config = config_path.or(env_config.as_deref());
    let home = std::env::var("HOME").ok();
    // Without a config path the default lives under HOME; without either, defer to Node.
    if config.is_none() && home.is_none() {
        return None;
    }
    lawoss_store::runtime::runtime_db_path(
        config,
        override_db.or(env_db.as_deref()),
        home.as_deref().unwrap_or("/"),
    )
    .map(Into::into)
}

async fn run_desktop(upstream: &str) -> Result<(), Box<dyn std::error::Error>> {
    let address: std::net::SocketAddrV4 = upstream
        .strip_prefix("http://")
        .ok_or("expected loopback upstream")?
        .parse()?;
    if !address.ip().is_loopback() || address.port() == 0 {
        return Err("expected loopback upstream".into());
    }
    let mut input = BufReader::new(tokio::io::stdin().take(8192));
    let mut line = Vec::new();
    input.read_until(b'\n', &mut line).await?;
    if line.last() != Some(&b'\n') {
        return Err("missing or oversized desktop configuration".into());
    }
    let credentials: DesktopAuth =
        serde_json::from_slice(&line).map_err(|_| "invalid desktop configuration")?;
    if credentials.client_token.trim().is_empty() || credentials.host_token.trim().is_empty() {
        return Err("missing desktop credentials".into());
    }
    let mut state = AppState::new(upstream.parse()?).with_auth(AuthConfig {
        token: credentials.client_token,
        host_token: credentials.host_token,
        cors_origins: vec!["*".into()],
    });
    if let Some(db) = runtime_db(
        credentials.config_path.as_deref(),
        credentials.runtime_db.as_deref(),
    ) {
        state = state.with_runtime_db(db);
    }
    if let Some(on) = credentials.firm_services {
        state.firm_services = on;
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    println!("{}", listener.local_addr()?.port());
    std::io::stdout().flush()?;
    tokio::select! {
        result = async { axum::serve(listener, router(state)).await } => result?,
        _ = input.read_u8() => {}
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();
    let mut args = std::env::args().skip(1);
    let mut desktop = false;
    let (mut token, mut host_token, mut cors, mut config_path) =
        (None, None, None, std::env::var("LAWOSS_SERVER_CONFIG").ok());
    let mut listen =
        std::env::var("LAWOSS_RUST_LISTEN").unwrap_or_else(|_| "127.0.0.1:4097".into());
    let mut upstream =
        std::env::var("LAWOSS_NODE_UPSTREAM").unwrap_or_else(|_| "http://127.0.0.1:4096".into());
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--desktop-stdio" => desktop = true,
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
            "--print-calendar-rules" => {
                print!(
                    "{}",
                    lawoss_server::calendar::rules_body().ok_or("calendar rules unavailable")?
                );
                return Ok(());
            }
            "--config" => config_path = Some(args.next().ok_or("--config needs a path")?),
            "-h" | "--help" => {
                println!("lawoss-server --listen 127.0.0.1:4097 --upstream http://127.0.0.1:4096 [--config server.json] [--token T] [--host-token H] [--cors a,b]");
                return Ok(());
            }
            other => return Err(format!("unknown argument {other}").into()),
        }
    }
    if desktop {
        return run_desktop(&upstream).await;
    }
    let file = match &config_path {
        Some(path) => Some(serde_json::from_str::<serde_json::Value>(
            &std::fs::read_to_string(path)?,
        )?),
        None => None,
    };
    let (token, host_token, cors_origins) = resolve_config(token, host_token, cors, file.as_ref());
    let mut state = AppState::new(upstream.parse()?);
    if let Some(db) = runtime_db(config_path.as_deref(), None) {
        state = state.with_runtime_db(db);
    }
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
