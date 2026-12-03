use apache_log_viewer::api::{AppState, router, set_country_available};
use apache_log_viewer::country::{CountryLookup, MmdbCountryLookup, NoCountryLookup};
use std::collections::HashMap;
use std::env;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

#[tokio::main]
async fn main() {
    let port = env::var("PORT")
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
        .unwrap_or(3000);
    let host = env::var("HOST").unwrap_or_else(|_| "0.0.0.0".to_string());
    let mmdb_path =
        env::var("MMDB_PATH").unwrap_or_else(|_| "db/GeoLite2-Country.mmdb".to_string());

    let country: Arc<dyn CountryLookup> = match MmdbCountryLookup::open(&mmdb_path) {
        Ok(lookup) => {
            set_country_available(true);
            Arc::new(lookup)
        }
        Err(err) => {
            set_country_available(false);
            eprintln!("Warning: cannot open country database {mmdb_path}: {err}");
            eprintln!("Country data will be unavailable");
            Arc::new(NoCountryLookup)
        }
    };

    let state = AppState {
        datasets: Arc::new(RwLock::new(HashMap::new())),
        country,
        mmdb_path,
        static_dir: PathBuf::from("static"),
    };

    let address: SocketAddr = format!("{host}:{port}")
        .parse()
        .expect("invalid HOST or PORT");
    let listener = match tokio::net::TcpListener::bind(address).await {
        Ok(listener) => listener,
        Err(err) => {
            eprintln!("Could not bind {address}: {err}");
            std::process::exit(1);
        }
    };

    println!("Log viewer running at http://{host}:{port}");
    if let Err(err) = axum::serve(listener, router(state)).await {
        eprintln!("Server error: {err}");
        std::process::exit(1);
    }
}
