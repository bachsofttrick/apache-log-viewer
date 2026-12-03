use crate::country::CountryLookup;
use crate::model::{LogData, Meta};
use crate::parser::{InputFile, parse_files};
use crate::query::{QueryParams, run_query};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
};
use serde::Serialize;
use serde_json::json;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{
    Arc, RwLock,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::time::Instant;
use tower_http::services::ServeDir;

static NEXT_DATASET_ID: AtomicU64 = AtomicU64::new(1);
static COUNTRY_AVAILABLE: AtomicBool = AtomicBool::new(false);

#[derive(Clone)]
pub struct AppState {
    pub datasets: Arc<RwLock<HashMap<String, Arc<LogData>>>>,
    pub country: Arc<dyn CountryLookup>,
    pub mmdb_path: String,
    pub static_dir: PathBuf,
}

#[derive(Serialize)]
pub struct UploadResponse {
    pub id: String,
    #[serde(flatten)]
    pub meta: Meta,
}

fn error_response(status: StatusCode, message: &str) -> Response {
    (status, Json(json!({ "error": message }))).into_response()
}

/// `dyn CountryLookup` cannot be downcast to the concrete lookup type because
/// the trait has no `Any` supertrait, so `main` records the choice here.
pub fn set_country_available(available: bool) {
    COUNTRY_AVAILABLE.store(available, Ordering::Relaxed);
}

fn country_available() -> bool {
    COUNTRY_AVAILABLE.load(Ordering::Relaxed)
}

fn dataset_label(inputs: &[InputFile]) -> String {
    if inputs.len() == 1 {
        inputs[0].name.clone()
    } else {
        format!("{} + {} more", inputs[0].name, inputs.len() - 1)
    }
}

/// The browser keeps one dataset at a time. Replace the map contents so the previous
/// upload's raw bytes and columnar vectors are dropped instead of retained forever.
fn store_dataset(state: &AppState, id: String, data: LogData) {
    let previous = {
        let mut datasets = state.datasets.write().unwrap();
        let previous = std::mem::take(&mut *datasets);
        datasets.insert(id, Arc::new(data));
        previous
    };
    // Deallocate outside the lock; in-flight queries still hold their own Arc clone.
    drop(previous);
}

async fn upload_dataset(State(state): State<AppState>, mut multipart: Multipart) -> Response {
    let started = Instant::now();
    let mut inputs: Vec<InputFile> = Vec::new();

    loop {
        let field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(err) => {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    &format!("Could not read upload: {err}"),
                );
            }
        };
        if field.name() != Some("files") {
            continue;
        }
        let name = field.file_name().unwrap_or("upload").to_owned();
        let bytes = match field.bytes().await {
            Ok(bytes) => bytes.to_vec(),
            Err(err) => {
                return error_response(
                    StatusCode::BAD_REQUEST,
                    &format!("Could not read upload: {err}"),
                );
            }
        };
        inputs.push(InputFile { name, bytes });
    }

    if inputs.is_empty() {
        return error_response(StatusCode::BAD_REQUEST, "No files uploaded");
    }

    inputs.sort_by(|left, right| left.name.cmp(&right.name));
    let file_count = inputs.len();
    let name = dataset_label(&inputs);
    let size = inputs.iter().map(|input| input.bytes.len() as u64).sum();
    let lookup = state.country.clone();
    let data = match tokio::task::spawn_blocking(move || parse_files(inputs, lookup.as_ref())).await
    {
        Ok(data) => data,
        Err(err) => {
            return error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                &format!("Could not parse upload: {err}"),
            );
        }
    };
    let meta = data.meta(
        name,
        size,
        file_count,
        started.elapsed().as_millis() as u64,
        country_available(),
    );

    let id = format!("{:x}", NEXT_DATASET_ID.fetch_add(1, Ordering::Relaxed));
    store_dataset(&state, id.clone(), data);
    (StatusCode::OK, Json(UploadResponse { id, meta })).into_response()
}

async fn query_dataset(
    Path(id): Path<String>,
    State(state): State<AppState>,
    Json(params): Json<QueryParams>,
) -> Response {
    let data = state.datasets.read().unwrap().get(&id).cloned();
    let Some(data) = data else {
        return error_response(StatusCode::NOT_FOUND, "Unknown dataset");
    };
    match tokio::task::spawn_blocking(move || run_query(&data, &params)).await {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(err) => error_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            &format!("Could not run query: {err}"),
        ),
    }
}

pub fn router(state: AppState) -> Router {
    Router::new()
        .route(
            "/api/datasets",
            post(upload_dataset).layer(DefaultBodyLimit::max(2 * 1024 * 1024 * 1024)),
        )
        .route("/api/datasets/{id}/query", post(query_dataset))
        .fallback_service(ServeDir::new(state.static_dir.clone()))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::country::NoCountryLookup;

    fn sample_data() -> LogData {
        let line = b"1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] \"GET /a HTTP/1.1\" 200 1 \"-\" \"UA\"";
        parse_files(
            vec![InputFile {
                name: "access_log".into(),
                bytes: line.to_vec(),
            }],
            &NoCountryLookup,
        )
    }

    #[test]
    fn storing_a_new_dataset_releases_the_previous_one() {
        let state = AppState {
            datasets: Arc::new(RwLock::new(HashMap::new())),
            country: Arc::new(NoCountryLookup),
            mmdb_path: String::new(),
            static_dir: PathBuf::new(),
        };
        let first_id = "1".to_string();
        let first = {
            let data = Arc::new(sample_data());
            state
                .datasets
                .write()
                .unwrap()
                .insert(first_id.clone(), data.clone());
            data
        };
        assert_eq!(Arc::strong_count(&first), 2);

        let second_id = "2".to_string();
        store_dataset(&state, second_id.clone(), sample_data());

        let datasets = state.datasets.read().unwrap();
        assert_eq!(datasets.len(), 1);
        assert!(!datasets.contains_key(&first_id));
        assert!(datasets.contains_key(&second_id));
        assert_eq!(Arc::strong_count(&first), 1);
    }

    #[test]
    fn label_uses_single_name_or_first_plus_count() {
        let one = vec![InputFile {
            name: "access_log".into(),
            bytes: vec![],
        }];
        assert_eq!(dataset_label(&one), "access_log");

        let many = vec![
            InputFile {
                name: "access_log".into(),
                bytes: vec![],
            },
            InputFile {
                name: "access_log.1".into(),
                bytes: vec![],
            },
            InputFile {
                name: "access_log.2".into(),
                bytes: vec![],
            },
        ];
        assert_eq!(dataset_label(&many), "access_log + 2 more");
    }

    #[test]
    fn availability_flag_tracks_the_loaded_reader() {
        set_country_available(true);
        assert!(country_available());
        set_country_available(false);
        assert!(!country_available());
    }
}
