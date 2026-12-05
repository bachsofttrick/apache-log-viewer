# Apache Log Viewer

**Built with Hy4 Flash**

A browser UI for Apache **combined** format access logs. Uploaded files are parsed in the
browser by Web Workers into columnar typed arrays, countries are resolved from a bundled
MaxMind database, and cross-filter queries are split across all available CPU cores. There is
no backend. The app is static HTML, CSS, and JavaScript under `static/`.

## Tech stack

- Frontend: HTML, JS, CSS
- Processing: N workers shared by parsing and querying (N = hardware concurrency, capped at 8)
- Country data: MaxMind GeoLite2 Country database read in JavaScript

## Run

Serve `static/` with any static file server:

```bash
python3 -m http.server 3000 --directory static
```

Or use `npm start`, then open <http://localhost:3000>. Upload one or more logs; they are merged
in filename order, which is useful for rotated logs such as `access_log` and `access_log.1`.
Choosing files again replaces the current dataset. Files never leave the browser.

The country database lives at `static/db/GeoLite2-Country.mmdb`. If it cannot be opened, the
app still works and hides the country facet, country column, and country bandwidth panel.

Run the JavaScript tests:

```bash
npm run test:js
```

The Rust implementation under `src/` is kept as the reference implementation. It is not used
by the static app and can still be run with `cargo run --release` and tested with `cargo test`.

## Architecture

The main thread reads files with `FileReader`, then splits the bytes into newline-aligned chunks
and sends each chunk to a different worker. Workers decode lines into typed-array columns with
their own local dictionaries and return partials. The main thread merges the partials in file and
byte order, remaps dictionary ids, resolves countries from the MaxMind database, and builds the
time-ordered row index. Each filter change is broadcast to the same N workers; each worker scans
every Nth row and returns a partial result. The main thread merges those partials into one
`QueryResult` and builds the page rows from the full dataset it keeps.

```text
File input -> main thread (FileReader) -> N workers parse chunks -> main thread merge
                    |                          |                          |
               progress UI            local columns + dicts       country lookup + row index
                                                                          |
                                      N workers <- slim dataset <-+
                                             |
                            main thread merge -> rows, bandwidth, stats
```

The module contract, including exact function names and JSON keys, lives in
`docs/JS_PORT_PLAN.md`. The parallel parse contract lives in `docs/PARALLEL_PARSE_PLAN.md`, the
query sharding contract in `docs/PARALLEL_QUERY_PLAN.md`, and the payload tuning in
`docs/PARALLEL_TUNING_PLAN.md`. The old Axum contract lives in `docs/RUST_PORT_SPEC.md`.

## Log format

```
104.22.182.85 - - [29/Nov/2026:00:00:47 -0800] "GET /imglib/... HTTP/1.1" 200 71128 "https://..." "Mozilla/5.0 ..."
```

Parsed fields: remote host, timestamp, request method, request target, status code, response
bytes, referrer, and user agent. Lines that do not match are counted as unparsed and excluded
from filters and results.

## Query contract

`queryParams()` sends the full filter object: `q`, `ip`, `method`, `status`, `path`, `referer`,
`ua`, `country`, `statusClass`, `dateFrom`, `dateTo`, `bytesMin`, `bytesMax`, `sort`, `dir`,
`offset`, `limit`, `facetFocus`, `facetQuery`, `facetLimits`. Dates are epoch milliseconds.
The worker returns `total`, `facets`, `rows`, `bandwidth`, `countryBandwidth`, `stats`, and
`elapsedMs`. See `docs/JS_PORT_PLAN.md` for the full contract.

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

- `static/index.html`, `static/styles.css` - page structure and styles
- `static/app.js` - shared state and helpers
- `static/api.js` - worker coordination entry points used by the UI
- `static/render.js`, `static/events.js` - rendering and event handlers
- `static/js/model.js` - dictionaries, LogData helpers, time formatting, meta
- `static/js/parser.js` - combined log parser, serial builder, and shard parser
- `static/js/parallel-parse.js` - chunk planning and partial dataset merge
- `static/js/mmdb.js` - MaxMind database reader
- `static/js/query.js` - cross-filter query engine, facets, sorting, bandwidth
- `static/js/parallel.js` - query sharding and partial-result merge
- `static/js/worker.js` - worker message protocol
- `static/js/worker-client.js` - main thread worker client
- `static/db/GeoLite2-Country.mmdb` - country database bundled with the static site
- `tests/js/` - Node tests for the JS modules
- `src/`, `docs/RUST_PORT_SPEC.md` - reference Rust implementation and its contract
- `docs/JS_PORT_PLAN.md` - binding interface used for the parallel JS port

Rust source files stay under 500 lines; JS source files stay under 500 lines. Tests are kept
in separate files from the source.

## Original prompts
Read them [here](docs/original-prompt.md).
