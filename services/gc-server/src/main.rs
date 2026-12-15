use clap::Parser;
use gc_server::Config;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> std::process::ExitCode {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info")),
        )
        .init();
    let config = Config::parse();
    let server = match gc_server::start_with(
        config,
        std::sync::Arc::new(gc_server::geometry::OcctGeometry::new()),
    )
    .await
    {
        Ok(s) => s,
        // Several lines meant for a person: print them as they are, not as an escaped log field.
        Err(gc_server::StartError::StaleWasm(e)) => {
            eprintln!("{e}");
            return std::process::ExitCode::FAILURE;
        }
        Err(e) => {
            tracing::error!(error = %e, "failed to start");
            return std::process::ExitCode::FAILURE;
        }
    };
    tokio::select! {
        r = tokio::signal::ctrl_c() => {
            if let Err(e) = r {
                tracing::error!(error = %e, "cannot listen for shutdown signal");
            }
            tracing::info!("shutting down");
            server.shutdown().await;
        }
    }
    std::process::ExitCode::SUCCESS
}
