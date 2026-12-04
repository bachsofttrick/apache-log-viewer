# Apache Log Viewer

**Built with Hy4 Flash**

A browser UI for Apache **combined** format access logs. A Rust/Axum server parses files into
columnar vectors, resolves countries from a local MaxMind database, and answers cross-filter
queries over HTTP. The browser keeps only the current filter state and a dataset id.

## Tech stack

- Frontend: HTML, JS, CSS
- Backend: Axum (Rust)

## Run

```bash
cargo run --release
```

Open <http://localhost:3000>. Upload one or more logs; they are merged in filename order,
which is useful for rotated logs such as `access_log` and `access_log.1`. Choosing files again
replaces the current dataset.

Configuration through environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `MMDB_PATH` | `db/GeoLite2-Country.mmdb` | MaxMind country database; missing file disables country features |

If the country database cannot be opened, the server still starts and hides the country facet,
country column, and country bandwidth panel.

Run the Rust tests:

```bash
cargo test
```

## Architecture

The Axum backend exposes two POST routes and a static-file fallback. The diagram shows the
router, handlers, core functions, and in-memory dataset store. An
[HTML version](docs/backend-architecture.html) is also available.

![Backend architecture diagram](docs/backend-architecture.png)

## Log format

```
104.22.182.85 - - [29/Nov/2026:00:00:47 -0800] "GET /imglib/... HTTP/1.1" 200 71128 "https://..." "Mozilla/5.0 ..."
```

Parsed fields: remote host, timestamp, request method, request target, status code, response
bytes, referrer, and user agent. Lines that do not match are counted as unparsed and excluded
from filters and results.

## HTTP API

### `POST /api/datasets`

`multipart/form-data` with one or more parts named `files`. Returns:

```json
{
  "id": "1",
  "name": "access_log + 1 more",
  "size": 123456,
  "file_count": 2,
  "total_lines": 1000,
  "parse_errors": 3,
  "min_time": 1764408047000,
  "max_time": 1764490000000,
  "tz_offset_min": -480,
  "country_available": true,
  "distinct": { "ip": 20, "method": 3, "path": 100, "referer": 12, "ua": 30, "country": 8 },
  "elapsed_ms": 45
}
```

Each upload replaces the previous dataset in server memory. There is no persistence and no
access to log files outside the uploaded bytes.

### `POST /api/datasets/:id/query`

JSON body with all filter keys; omitted keys use defaults:

```json
{
  "q": "",
  "ip": [], "method": [], "status": [], "path": [], "referer": [], "ua": [], "country": [],
  "statusClass": [],
  "dateFrom": null, "dateTo": null,
  "bytesMin": null, "bytesMax": null,
  "sort": "time", "dir": "desc",
  "offset": 0, "limit": 50,
  "facetFocus": "", "facetQuery": ""
}
```

Dates are epoch milliseconds. The response has `total`, `facets`, `rows`, `bandwidth`,
`countryBandwidth`, `stats`, and `elapsed_ms` keys. See `docs/RUST_PORT_SPEC.md` for the full
contract.

## Features

All active filters combine with AND. Each facet's counts are computed against all *other*
active filters, so selecting a value in one facet immediately shows which values remain
reachable in every other facet. Facet lists show the top values; typing in a facet's search
box expands its list to matching values. Expanding a result row shows the raw log line.

The "Top bandwidth users" panel ranks client IPs by response bytes under the current filters
and lists the user agents behind each IP's traffic. "Top countries by bandwidth" does the same
for countries and lists the client IPs behind each country's traffic. Both use all matched
rows, not just the current page.

## Layout

- `Cargo.toml`, `Cargo.lock` - crate definition and pinned dependencies
- `src/main.rs` - Axum bootstrap and configuration
- `src/api.rs` - routes, in-memory dataset store, multipart upload
- `src/model.rs` - columnar dataset, dictionaries, metadata
- `src/parser.rs` - Apache combined log parser
- `src/country.rs` - MaxMind lookup abstraction
- `src/query.rs` - cross-filter query engine, facets, sorting
- `src/query/bandwidth.rs` - bandwidth aggregation and ranking helpers
- `src/tests/` - unit tests, one file per module; query tests grouped in `src/tests/query/`
- `static/` - `index.html`, `styles.css`, `app.js` served by Axum
- `db/GeoLite2-Country.mmdb` - local country database
- `docs/RUST_PORT_SPEC.md` - binding interface used for the parallel port

The full design contract, including every struct and JSON key, lives in
`docs/RUST_PORT_SPEC.md`. Rust source files stay under 500 lines; tests are
kept in separate files and attached with `#[cfg(test)] #[path = "..."] mod tests;`.

## Original prompts
Read them [here](docs/original-prompt.md).
