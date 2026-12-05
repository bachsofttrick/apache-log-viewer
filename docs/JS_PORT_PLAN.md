# Static JS port design contract

Goal: remove the Axum backend. The whole app is static files under `static/`.
All parsing, country lookup, and querying run in Web Worker threads in the browser.

## Module layout

Every shared module is a UMD-style classic script so the same file works in three
contexts: browser `<script>`, Web Worker `importScripts`, and Node `require` for tests.
Use exactly this wrapper in every file under `static/js/`:

```js
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AL = Object.assign(root.AL || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  // declarations
  return { exportedName, otherName };
});
```

Do not use ES `import`/`export`. Do not use browser-only globals in shared modules
except `TextDecoder` in `model.js` (Node 26 has it globally).

| File | Responsibility |
| --- | --- |
| `static/js/model.js` | Dictionary, LogData helpers, raw line, time format, meta |
| `static/js/parser.js` | Apache combined line parser, file merge, country enrichment |
| `static/js/mmdb.js` | Minimal MaxMind DB reader, `CountryLookup` compatible object |
| `static/js/query.js` | Query engine: filters, facets, sorting, bandwidth, stats |
| `static/js/worker.js` | Worker entry, `importScripts` the four modules above, message protocol |
| `static/js/worker-client.js` | Main thread worker pool, mmdb fetch, progress, promises |
| `static/api.js` | Replace HTTP fetch/XHR with worker-client calls |
| `static/index.html` | Add worker-client script tag, fix upload hint strings |
| `static/db/GeoLite2-Country.mmdb` | Copy of `db/GeoLite2-Country.mmdb` so static hosting is self-contained |

Keep `static/app.js`, `static/styles.css`, `static/render.js`, `static/events.js`
unchanged. They already define the UI state and rendering.

## Interfaces (exact names and shapes)

### `model.js`

- `AL.UNKNOWN_COUNTRY` = `'Unknown'`
- `AL.createDictionary()` -> `{ values: [], lower: [], map: Object.create(null) }`
- `AL.idFor(dict, value)` -> integer id, appends lowercase copy, case-sensitive map
- `AL.createLogData()` -> skeleton with plain arrays and five dictionaries
  (`dictIp`, `dictMethod`, `dictPath`, `dictReferer`, `dictUa`, `dictCountry`)
- `AL.finishLogData(data)` -> converts numeric arrays to typed arrays in place:
  `timeMs` Float64Array, `ip`/`path`/`referer`/`ua` Uint32Array,
  `method`/`country`/`countryByIp` Uint16Array, `status` Int32Array,
  `bytes` Float64Array, `order` Uint32Array, and `spans` into
  `{ file: Uint32Array, start: Uint32Array, end: Uint32Array }`. Returns data.
- `AL.rawLine(data, row)` -> UTF-8 lossy decode of `files[span.file][start..end]`
- `AL.formatTime(data, row)` -> `YYYY-MM-DD HH:MM:SS` shifted by `tzOffsetMin`, or `'-'`
  when time is 0. Use Hinnant civil-from-days, never host timezone.
- `AL.buildMeta(data, { name, size, fileCount, elapsedMs, countryAvailable, countryError })`
  -> object with these exact keys: `id` is added by caller; `name`, `size`,
  `file_count`, `total_lines`, `parse_errors`, `min_time`, `max_time`,
  `tz_offset_min`, `country_available`, `distinct` (`ip`,`method`,`path`,`referer`,`ua`,`country`),
  `elapsed_ms`, and optional `countryError`.

LogData field names (camelCase) mirror the Rust struct:
`files` (array of Uint8Array), `fileNames`, `spans`, `timeMs`, `ip`, `method`,
`status`, `bytes`, `path`, `referer`, `ua`, `country`, `order`, `dictIp`,
`dictMethod`, `dictPath`, `dictReferer`, `dictUa`, `dictCountry`, `countryCodes`,
`countryByIp`, `tzOffsetMin`, `minTime`, `maxTime`, `parseErrors`.

### `parser.js`

`AL.parseFiles(inputs, lookup, onProgress)` -> LogData. The third argument is optional:
when present it receives an integer percentage (0..100) as bytes are consumed.
- `inputs`: array of `{ name: string, bytes: Uint8Array }`, already sorted by name.
- `lookup`: object with `lookup(ip)` returning `{ name, code }` or `null`.
- Mirror `src/parser.rs` exactly: line counting (newlines + trailing partial line),
  `\r` strip, strict combined-log token parser, status `ddd` or `-` (0), bytes
  digits or `-` (-1), time `dd/Mon/yyyy:hh:mm:ss ±hhmm`, epoch millis = UTC minus
  offset, `tzOffsetMin` from first valid line, request split at first space with
  trailing whitespace + `HTTP/...` removed, dictionary interning, country
  enrichment seeded with `Unknown`/`""`, stable `order` sorted by `timeMs` then row
  index, `minTime`/`maxTime`, `parseErrors` for unmatched lines.
- Call `AL.finishLogData(data)` before returning.

### `mmdb.js`

`AL.openMmdb(arrayBuffer)` -> `{ available, error, lookup(ip) }`.
- Find metadata marker `\xab\xcd\xefMaxMind.com` from the end, decode the metadata
  map. Support `record_size` 24, 28, 32 and IPv4/IPv6 trees.
- Walk the search tree. IPv4 lookups start at node 96 when `ip_version` is 6.
- Decode the data section types needed for GeoLite2-Country: pointer, utf8_string,
  map, uint16/uint32, array, boolean, bytes. Resolve pointers including the
  data-section-relative form.
- `lookup` returns `{ name, code }` with name priority en, pt-BR, zh-CN, de, es,
  fr, ja, ru from `country`, else `registered_country`; `code` from `iso_code`
  default `''`. Return `null` for invalid IP, missing record, or missing name.
- On any open error return `{ available: false, error: message, lookup: () => null }`.

### `query.js`

`AL.runQuery(data, params)` -> result object. Mirror `src/query.rs` and its
submodules exactly, including:
- camelCase result keys: `total`, `facets` (object with `ip`, `method`, `status`,
  `statusClass`, `path`, `referer`, `ua`, `country`), `rows`, `bandwidth`,
  `countryBandwidth`, `stats`, `elapsedMs`.
- Row keys: `index`, `time`, `ip`, `country` (ISO code), `countryName`, `method`,
  `status` (`'-'` for 0), `bytes` (`'-'` for -1), `path`, `referer`, `ua`, `raw`.
- Bandwidth leader keys: `ip`, `country`, `countryName`, `bytes`, `requests`,
  `share`, `uas` (`[{ua,bytes}]`), `ips` (`[{ip,bytes}]`). Both arrays always present.
- Stats keys: `bytesSum`, `bytesAvg`, `bytes_count`, `statusTotals` (length 6). The
  Rust struct does not rename `bytes_count`, so it stays snake_case in JSON.
- Facet keys: `values` (`[{value,count,key}]`), `distinct`.
- All filters AND; each facet skips its own dimension; `q` lowercase substring
  over lower dictionary values plus decimal status; date/byte bounds inclusive;
  unknown selected values select nothing; `statusClass` values are status/100.
- Time sort uses `order` directly (reverse for desc); other sorts compare numeric
  column value then row index, then honor `dir`. `limit` clamp 1..200 default 50.
- Facet limit 12, 60 when focused with non-empty query, `facetLimits[name]` capped
  at 1000 and never below default; focused values filtered by lowercase substring;
  selected values appended with count 0; sort by count desc then value asc.
- Bandwidth over all matched rows, negative bytes as 0; IP leaders top 5 by bytes
  desc then ip asc; country leaders top 5 by bytes desc then country name asc and
  skip `Unknown`; `share` = leader bytes / total matched bytes, 0 when total 0;
  per-leader UA/IP lists sorted by bytes desc then name asc.
- `bytesAvg` uses round-half-up of sum/count over rows with bytes >= 0.
- `elapsedMs` measured with `performance.now()` (Date.now fallback in Node).

### `worker.js` message protocol

Classic worker. On load: `importScripts('./model.js','./parser.js','./mmdb.js','./query.js')`.

Messages received:
- `{ type: 'openMmdb', buffer: ArrayBuffer }` -> `{ type: 'mmdbOpened', available, error }`
- `{ type: 'parse', files: [{name, bytes}], meta: {name,size,fileCount,startedAt} }`
  -> progress messages `{ type: 'progress', phase: 'Parsing files', pct: number }`
  every ~100k lines, then `{ type: 'parsed', meta, data }`.
  The worker keeps `data` as its dataset ONLY if it is also the query worker;
  see worker-client below for the two-worker split.
- `{ type: 'adopt', data }` -> `{ type: 'adopted' }`, stores data as its dataset.
- `{ type: 'query', params, requestId }` -> `{ type: 'queried', requestId, result }`

Errors: `{ type: 'error', requestId?, message }`.

### `worker-client.js`

Classic script loaded before `api.js`. Exposes globals:
- `initWorkers()` -> Promise resolving `{ countryAvailable, countryError }`. Creates
  two workers from `./js/worker.js`: `parseWorker` and `queryWorker`. Fetches
  `./db/GeoLite2-Country.mmdb`, sends `openMmdb` to the parse worker, and reports
  availability. A failed fetch disables country features instead of failing the app.
- `parseFilesInWorker(files, onProgress)` -> Promise resolving `{ meta, data }`.
  Reads each `File` with `FileReader` (`readAsArrayBuffer`, `onprogress` drives
  `onProgress('Reading files', pct)`), posts `parse` with transferable buffers,
  forwards worker `progress` messages, then `adopt`s `data` into `queryWorker`.
- `queryInWorker(params)` -> Promise resolving the result; includes a monotonically
  increasing request id and ignores stale responses. `api.js` also keeps its own
  `requestId` guard, so keep both harmless.
- `collectBuffers(value)` helper that walks an object/array and returns unique
  ArrayBuffers of all typed arrays and ArrayBuffers for `postMessage` transfer.

`worker-client.js` must not import or depend on `state`, `$`, or other app globals
except passing values it is given.

## Frontend integration

`static/api.js`:
- `query()` calls `queryInWorker(queryParams())` and renders on success; keep the
  loading overlay and stale-response guard; on error show `Query failed: ...` in
  `resultSummary`.
- `loadFiles(fileList)` keeps reset logic, label, date input setup, and progress UI,
  but uses `parseFilesInWorker` instead of XHR. Show `Reading files` and `Parsing files`
  phases via `showProgress`. Set `state.datasetId` to a simple hex-like id from the
  client, `state.meta` to returned meta, then call `query()`.
- Hint strings: before upload `Files are parsed in your browser. Nothing is uploaded.`
  and after `Choose files to replace this set.`

`static/index.html`: add `<script src="js/worker-client.js"></script>` before
`api.js`, and apply the hint string change. No other markup changes.

## Serving and tests

- `static/db/GeoLite2-Country.mmdb` is a copy of the root `db/` file.
- Static server: `python3 -m http.server 3000 --directory static`.
- Node tests: `node --test tests/js/*.test.js`, using `require('../static/js/...')`.
- The Rust source stays as the reference implementation for cross-checking results.
