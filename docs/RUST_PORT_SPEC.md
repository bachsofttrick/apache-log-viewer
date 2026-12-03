# Rust/Axum port: shared contract

This document is the binding interface for the parallel implementation. Every agent codes
against these exact type names, field names, JSON keys, and signatures. Do not rename or
reshape them. If something in the spec seems wrong, implement it as written and report the
concern instead of changing the contract.

## Architecture

The browser uploads log files once to the Rust server. The server parses them into columnar
vectors, enriches IPs with country data from `GeoLite2-Country.mmdb`, and keeps the dataset in
memory under an id. Each filter change posts a JSON query to the server and receives the same
result shape the old Web Worker produced. The server serves the static frontend from `static/`.

Data flow:

1. `POST /api/datasets` (multipart, field `files`, repeated) -> `{ id, ...Meta }`.
2. `POST /api/datasets/:id/query` (JSON `QueryParams`) -> `QueryResult`.
3. `GET /*` -> static files from `static/` via `tower_http::services::ServeDir`.

## Crate layout and file ownership

| File | Owner |
| --- | --- |
| `Cargo.toml`, `Cargo.lock`, `src/lib.rs` | coordinator |
| `src/model.rs`, `src/parser.rs`, `src/country.rs` | agent A (data ingestion) |
| `src/query.rs` | agent B (query engine) |
| `src/api.rs`, `src/main.rs` | agent C (Axum server) |
| `static/index.html`, `static/styles.css`, `static/app.js` | agent D (frontend) |
| `docs/RUST_PORT_SPEC.md`, `README.md` | coordinator |

Only edit files you own. Put unit tests in `#[cfg(test)]` modules inside your own files.
The legacy browser implementation is preserved in `legacy/` for behavior reference.

## `src/lib.rs` (already written)

```rust
pub mod api;
pub mod country;
pub mod model;
pub mod parser;
pub mod query;
```

## `src/model.rs` (agent A)

```rust
use std::collections::HashMap;
use serde::Serialize;

pub const UNKNOWN_COUNTRY: &str = "Unknown";

#[derive(Debug, Clone, Default)]
pub struct Dictionary {
    pub values: Vec<String>,
    pub lower: Vec<String>,
    pub map: HashMap<String, u32>,
}

impl Dictionary {
    // Interns value, returns its id. Appends a lowercase copy to `lower`.
    pub fn id_for(&mut self, value: &str) -> u32;
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct RawSpan {
    pub file: u32,   // index into LogData.files
    pub start: u32,  // byte offset, inclusive
    pub end: u32,    // byte offset, exclusive; excludes \r and \n
}

#[derive(Debug, Clone, Serialize)]
pub struct Distinct {
    pub ip: usize,
    pub method: usize,
    pub path: usize,
    pub referer: usize,
    pub ua: usize,
    pub country: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Meta {
    pub name: String,
    pub size: u64,
    pub file_count: usize,
    pub total_lines: usize,   // count of valid parsed rows
    pub parse_errors: usize,
    pub min_time: i64,        // epoch millis, 0 when no valid line
    pub max_time: i64,
    pub tz_offset_min: i32,   // timezone offset of the first valid line
    pub country_available: bool,
    pub distinct: Distinct,
    pub elapsed_ms: u64,
}

#[derive(Debug)]
pub struct LogData {
    pub files: Vec<Vec<u8>>,            // raw bytes of each input file
    pub file_names: Vec<String>,
    pub spans: Vec<RawSpan>,            // one per valid row, aligned with columns
    pub time_ms: Vec<i64>,              // epoch millis, UTC
    pub ip: Vec<u32>,                   // dictionary ids
    pub method: Vec<u16>,
    pub status: Vec<i32>,               // 0 when the log field is '-'
    pub bytes: Vec<i64>,                // -1 when the log field is '-'
    pub path: Vec<u32>,
    pub referer: Vec<u32>,
    pub ua: Vec<u32>,
    pub country: Vec<u16>,              // ids in dict_country; 0 = Unknown
    pub order: Vec<u32>,                // row indices sorted by time_ms ascending
    pub dict_ip: Dictionary,
    pub dict_method: Dictionary,
    pub dict_path: Dictionary,
    pub dict_referer: Dictionary,
    pub dict_ua: Dictionary,
    pub dict_country: Dictionary,       // id 0 is always UNKNOWN_COUNTRY, code ""
    pub country_codes: Vec<String>,     // aligned with dict_country.values
    pub country_by_ip: Vec<u16>,        // aligned with dict_ip.values
    pub tz_offset_min: i32,
    pub min_time: i64,
    pub max_time: i64,
    pub parse_errors: usize,
}

impl LogData {
    // Decodes the raw line for `row` as UTF-8, from its RawSpan. Lossy decode is fine.
    pub fn raw_line(&self, row: u32) -> String;
    // Formats time_ms[row] shifted by tz_offset_min as "YYYY-MM-DD HH:MM:SS", or "-" when 0.
    pub fn format_time(&self, row: u32) -> String;
    // Builds Meta from stored state plus caller-supplied upload details.
    pub fn meta(&self, name: String, size: u64, file_count: usize,
                elapsed_ms: u64, country_available: bool) -> Meta;
}
```

Implementation notes for `format_time`: work in UTC after adding `tz_offset_min * 60_000`
to the millisecond value, then use a civil-from-days conversion (Howard Hinnant's algorithm
or equivalent). Do not depend on the host timezone.

## `src/country.rs` (agent A)

```rust
pub trait CountryLookup: Send + Sync {
    // Returns (country name, ISO code). None when the IP has no usable record.
    fn lookup(&self, ip: &str) -> Option<(String, String)>;
}

pub struct MmdbCountryLookup {
    reader: maxminddb::Reader<Vec<u8>>,
}

impl MmdbCountryLookup {
    pub fn open(path: &str) -> Result<Self, String>;
}

impl CountryLookup for MmdbCountryLookup { ... }

pub struct NoCountryLookup;
impl CountryLookup for NoCountryLookup {
    fn lookup(&self, _ip: &str) -> Option<(String, String)> { None }
}
```

Lookup details: parse `ip` as `std::net::IpAddr`; skip invalid IPs. Decode
`maxminddb::geoip2::Country`. Prefer the `country` record, then `registered_country`.
Name priority: `names.english`, then `names.brazilian_portuguese`, then any other available
name field. Use `iso_code.unwrap_or("")`. Return `None` if no name is available.

## `src/parser.rs` (agent A)

```rust
pub struct InputFile {
    pub name: String,
    pub bytes: Vec<u8>,
}

// `inputs` arrive sorted by name. `lookup` is used once per distinct IP.
pub fn parse_files(inputs: Vec<InputFile>, lookup: &dyn CountryLookup) -> LogData;
```

Parsing must mirror `legacy/worker.js` exactly:

- Apache combined line: `IP - - [dd/Mon/yyyy:hh:mm:ss ±hhmm] "REQUEST" STATUS BYTES "REFERRER" "UA"`.
- Accept status `ddd` or `-` (stored as 0); bytes digits or `-` (stored as -1).
- `time_raw` format `dd/Mon/yyyy:hh:mm:ss ±hhmm`; epoch millis = UTC time minus the
  signed offset. `tz_offset_min` is the signed offset of the **first valid** line.
- Split the request at its first space: method is the part before it, path is the rest with a
  trailing ` HTTP/x.y` removed. If there is no space, method is the whole request and path is "".
- Lines that do not match count toward `parse_errors` and produce no row.
- Strip a trailing `\r` from each line before parsing. Store the span excluding both `\r` and `\n`.
- Count lines as the number of `\n` bytes plus one when the file does not end with `\n`.
- Intern strings into the matching dictionaries.
- Country enrichment: seed `dict_country` with `UNKNOWN_COUNTRY` (id 0) and code `""`. For
  every distinct IP in `dict_ip.values`, call `lookup.lookup(ip)`; on success intern the name
  into `dict_country` (push its code into `country_codes`), record `country_by_ip[ip_id]`,
  and leave id 0 for unresolved IPs. Then fill `country[row] = country_by_ip[ip[row]]`.
- Build `order` sorted by `time_ms` ascending, stable by row index.
- `min_time`/`max_time` from valid rows; both 0 when there are no valid rows.

Unit-test multi-file parsing, CRLF, garbage lines, empty files, empty referer, method/path
splitting, timezone conversion, and country enrichment with a stub lookup.

## `src/query.rs` (agent B)

```rust
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(default)]
pub struct QueryParams {
    pub q: String,
    pub ip: Vec<String>,
    pub method: Vec<String>,
    pub status: Vec<String>,
    pub path: Vec<String>,
    pub referer: Vec<String>,
    pub ua: Vec<String>,
    pub country: Vec<String>,
    #[serde(rename = "statusClass")]
    pub status_class: Vec<i32>,
    #[serde(rename = "dateFrom")]
    pub date_from: Option<i64>,
    #[serde(rename = "dateTo")]
    pub date_to: Option<i64>,
    #[serde(rename = "bytesMin")]
    pub bytes_min: Option<i64>,
    #[serde(rename = "bytesMax")]
    pub bytes_max: Option<i64>,
    pub sort: String,     // default "" -> treat as "time"
    pub dir: String,      // "asc" or "desc"; anything else -> "desc"
    pub offset: usize,
    pub limit: usize,     // clamp to 1..=200, default 50
    #[serde(rename = "facetFocus")]
    pub facet_focus: String,
    #[serde(rename = "facetQuery")]
    pub facet_query: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FacetValue { pub value: String, pub count: usize, pub key: String }
#[derive(Debug, Clone, Serialize)]
pub struct Facet { pub values: Vec<FacetValue>, pub distinct: usize }
#[derive(Debug, Clone, Serialize)]
pub struct Row {
    pub index: u32,
    pub time: String,
    pub ip: String,
    pub country: String,
    #[serde(rename = "countryName")]
    pub country_name: String,
    pub method: String,
    pub status: String,   // "-" when 0
    pub bytes: String,    // "-" when -1
    pub path: String,
    pub referer: String,
    pub ua: String,
    pub raw: String,
}
#[derive(Debug, Clone, Serialize)]
pub struct UaBytes { pub ua: String, pub bytes: i64 }
#[derive(Debug, Clone, Serialize)]
pub struct IpBytes { pub ip: String, pub bytes: i64 }
#[derive(Debug, Clone, Serialize)]
pub struct BandwidthLeader {
    pub ip: String,
    pub country: String,
    #[serde(rename = "countryName")]
    pub country_name: String,
    pub bytes: i64,
    pub requests: usize,
    pub share: f64,
    pub uas: Vec<UaBytes>,
    pub ips: Vec<IpBytes>,
}
#[derive(Debug, Clone, Serialize)]
pub struct Bandwidth {
    #[serde(rename = "totalBytes")]
    pub total_bytes: i64,
    pub leaders: Vec<BandwidthLeader>,
}
#[derive(Debug, Clone, Serialize)]
pub struct Stats {
    #[serde(rename = "bytesSum")]
    pub bytes_sum: i64,
    #[serde(rename = "bytesAvg")]
    pub bytes_avg: i64,
    pub bytes_count: usize,
    #[serde(rename = "statusTotals")]
    pub status_totals: [usize; 6],
}
#[derive(Debug, Clone, Serialize)]
pub struct QueryResult {
    pub total: usize,
    pub facets: BTreeMap<String, Facet>,   // ip, method, status, statusClass, path, referer, ua, country
    pub rows: Vec<Row>,
    pub bandwidth: Bandwidth,
    #[serde(rename = "countryBandwidth")]
    pub country_bandwidth: Bandwidth,
    pub stats: Stats,
    #[serde(rename = "elapsedMs")]
    pub elapsed_ms: u64,
}

pub fn run_query(data: &LogData, params: &QueryParams) -> QueryResult;
```

Query semantics mirror `legacy/worker.js` `runQuery` / `matches` / `facetValues`:

- All filters combine with AND. A facet's counts are computed against all *other* active
  filters, i.e. the facet's own dimension is skipped.
- Selection values map to dictionary ids via `data.dict_*`; unknown values select nothing.
  `status` selections are integers. `status_class` values are status/100.
- `q` is lowercased and matched as a substring against the lowercased dictionary values of
  ip, method, path, referer, ua, country and against the decimal status string.
- Date bounds are epoch millis against `time_ms`; byte bounds against `bytes` (including -1).
- Sort by `time` uses `data.order` (reverse it for desc). Other columns sort by id/numeric
  with a row-index tie break, then honor `dir`.
- Facet limits: 12 values normally, 60 when the facet is focused and has a non-empty query.
  Focused values are filtered by lowercase substring. Always append selected values that are
  absent with count 0. Sort by count desc, then value asc (byte-wise string compare).
- Bandwidth aggregates over **all matched rows**, not just the page. Negative bytes count as 0.
  IP leaders sort by bytes desc then ip asc; country leaders by bytes desc then country name
  asc; top 5. Per-leader UA/IP lists sort by bytes desc then name asc. `share` = leader bytes
  / total matched bytes (0 when total is 0). Country aggregation skips the Unknown country.
- `stats.bytes_sum` and `bytes_count` only include rows with bytes >= 0; `bytes_avg` is
  rounded half-up; `status_totals[1..=5]` counts status class, index 0 stays 0.
- `elapsed_ms` measured with `std::time::Instant`.

Both `BandwidthLeader.uas` and `.ips` are always serialized (empty vec when not applicable)
so the existing frontend code shape keeps working.

Add unit tests covering: status/status-class filtering, cross-filter facet counts, `q` search,
date/byte bounds, sorting, pagination clamp, bandwidth ranking and shares, country bandwidth
skipping Unknown, and empty results.

## `src/api.rs` and `src/main.rs` (agent C)

```rust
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

pub fn router(state: AppState) -> Router;
```

Routes:

- `POST /api/datasets`: `Multipart` extractor, field name `files`. Read every part's bytes.
  If no files, return 400 JSON `{"error":"No files uploaded"}`. Sort inputs by file name.
  Label = single file name, or `{first} + {n-1} more`. Total size = sum of byte lengths.
  Call `parser::parse_files(inputs, state.country.as_ref())`, build `Meta` via `data.meta(...)`,
  store `Arc::new(data)` under a new id, return `UploadResponse` with 200 JSON.
  Ids must be unique per process; an atomic counter formatted as hex is sufficient.
- `POST /api/datasets/:id/query`: `Path<String>` + `State` + `Json<QueryParams>`. Unknown id
  returns 404 JSON `{"error":"Unknown dataset"}`. Known id calls `query::run_query` and
  returns 200 JSON `QueryResult`.
- Static: `.fallback_service(ServeDir::new(static_dir))` so `/` serves `static/index.html`.

`main.rs`: `#[tokio::main]`, read `PORT` (default `3000`), `HOST` (default `0.0.0.0`),
`MMDB_PATH` (default `GeoLite2-Country.mmdb`). Try `MmdbCountryLookup::open`; on failure log
`eprintln!` a warning and use `NoCountryLookup`. Store `static_dir` as `PathBuf::from("static")`.
Bind, print `Log viewer running at http://HOST:PORT`, and `axum::serve(...)`.

## `static/` (agent D)

Copy `legacy/index.html`, `legacy/styles.css`, and the rendering/event-handling portion of
`legacy/app.js`, then replace parsing/query transport:

- `loadFiles(files)`: sort by name, build `FormData` with each file under key `files`, POST to
  `/api/datasets` with `XMLHttpRequest` so `upload.onprogress` can drive the existing progress
  bar. On success store `state.datasetId` and the returned `Meta`, reset filters/sort/page,
  set the date inputs from `meta.min_time`/`meta.max_time` shifted by `meta.tz_offset_min`,
  show the viewer, and call `query()`.
- `query()`: POST JSON to `/api/datasets/${id}/query` with `fetch`, debounced like the legacy
  code. Guard stale responses with a monotonically increasing `requestId`. Keep the loading
  overlay behavior. Render with the existing functions unchanged.
- `queryParams()` must send exactly the `QueryParams` JSON keys from this spec. `dateFrom` /
  `dateTo` are epoch millis or `null`; `bytesMin` / `bytesMax` are numbers or `null`;
  arrays are arrays of strings except `statusClass` which is numbers.
- Remove all Worker, `mmdb.js`, and progress-phase ("country"/"sort") logic. The progress bar
  now only reflects upload transfer.
- Update the two upload hint strings so they no longer claim files stay in the browser.
- Keep the country facet/columns conditional on `meta.country_available`.

## Verification expected from every agent

Run `cargo test --package apache-log-viewer <your_module_name>` (it may fail until the other
modules land; report that rather than editing files you do not own). If your module can be
checked in isolation with a temporary scratch crate under `/tmp/opencode`, do that instead.
Do not edit `Cargo.toml`, `src/lib.rs`, or another agent's files.
