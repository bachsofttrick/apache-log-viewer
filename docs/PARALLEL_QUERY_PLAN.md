# Parallel query design contract

Goal: a single query must use several CPU cores. Workers hold shards of the row scan and
compute partials; the main thread merges them into the exact same `QueryResult` shape the
serial engine produces.

## Worker layout

- One parse worker as before.
- N query workers, `N = Math.min(navigator.hardwareConcurrency || 2, 8)` (overridable with
  global `AL_QUERY_WORKERS` for tests). Each query worker holds a **slim dataset copy**:
  all typed-array columns, dictionaries, `countryCodes`, `countryByIp`, `tzOffsetMin`,
  `minTime`, `maxTime`, but NOT `files` or `spans`. The main thread keeps the full dataset
  so it can build the page's row details and raw lines.
- On each `queryInWorker(params)`, the client broadcasts `queryShard` to every query worker
  with a shared request id and collects N partials. It then merges them in the main thread.

## `query.js` internals to expose

Change the UMD return to:

```js
return { runQuery, _internals: {
  FACET_FIELDS, compile, matches, columnValue, countField,
  selectFacetFromCounts, buildRow, bandwidthOf, countryBandwidthOf,
  average, makeAgg, addBytes,
} };
```

Refactor without changing serial results:

- `selectFacetFromCounts(data, field, f, counted)` contains the entries/sort/top-N/focused
  filter/selected-values logic now in `facetValues`. `facetValues` becomes a thin wrapper:
  `selectFacetFromCounts(data, field, f, countField(data, field, f))`.
- `buildRow(data, row)` contains the row construction now inside `runQuery`'s map callback.
- `countField(data, field, f, shardIndex, shardCount)` gets optional shard arguments. When
  `shardCount` is 1 (default) it scans all rows; otherwise it scans
  `row = shardIndex; row < n; row += shardCount`. Both paths must produce identical counts.

## `static/js/parallel.js` (new, UMD)

Uses `AL._internals` from `query.js`. Exports:

- `AL.queryShard(data, params, shardIndex, shardCount)` -> serializable partial:
  - `total`: number of matched rows in this shard
  - `matched`: array of row indices sorted by the same comparator as serial `runQuery`
    (column value of `f.sort`, then row index, honoring `f.dir`; for `time` the column
    value is `timeMs`, which is equivalent to the `order` array)
  - `facetCounts`: object keyed by each facet field, value = array of `[key, count]` entries
    from the shard-aware `countField`
  - `byIp`, `byCountry`: dense arrays indexed by dictionary id, each entry
    `{ bytes, requests, uas: {uaId: bytes}, ips: {ipId: bytes} }` as plain objects so it
    survives structured clone
  - `bytesSum`, `bytesCount`, `statusTotals`
- `AL.mergeShards(partials, data, params, startedAt)` -> final `QueryResult`:
  - K-way merge the sorted `matched` arrays into one sorted array (linear, not a re-sort).
  - Sum facet counts by key across shards, then call `selectFacetFromCounts` once per field
    so top-N, focus filtering, and selected-value appending are globally correct.
  - Merge `byIp`/`byCountry` into dense arrays of Agg objects with `Map`s, then call
    `bandwidthOf` and `countryBandwidthOf`.
  - Build the page rows with `buildRow` for `offset..offset+limit` of the merged list.
  - Sum stats and compute `average` once. `elapsedMs` = now minus `startedAt` supplied by
    the caller.
  - Result must be deep-equal (except `elapsedMs`) to `AL.runQuery(data, params)`.

Keep `parallel.js` under 500 lines. Do not duplicate query logic; reuse `_internals`.

## Worker changes

`static/js/worker.js`:
- `importScripts` add `./parallel.js`.
- Handle `{ type: 'queryShard', params, shardIndex, shardCount, requestId }` -> reply
  `{ type: 'shardQueried', requestId, partial }` using `AL.queryShard`.
- Keep the existing `query` message as the serial path for tests.

`static/js/worker-client.js`:
- Keep the parse worker; create N query workers. Track them in `client.queryWorkers`.
- After parse, store `client.dataset = data` in the main thread and send each query worker
  a slim copy via `postMessage({type:'adopt', data: slim(data)})` with NO transfer list.
  `slim(data)` removes `files` and `spans`.
- `queryInWorker(params)` broadcasts `queryShard` to all query workers with one shared
  request id, collects all partials, calls `AL.mergeShards(partials, client.dataset, params,
  startedAt)`, and resolves the final result. Reject on any worker error.
- `index.html` loads `js/model.js`, `js/query.js`, `js/parallel.js` as classic scripts
  before `js/worker-client.js`, so the main thread has `AL.mergeShards`.

## Verification contract

- `tests/js/parallel.test.js`: for several query cases (including filters, sorts, facet
  focus, pagination), `mergeShards` of 3 or 4 shards must deep-equal serial `runQuery`
  except `elapsedMs`. Also test the real 600-line sample with the real MMDB.
- Cross-check against the Rust outputs in `/tmp/opencode/expected` using the parallel path.
- CPU: a Node `worker_threads` harness that runs `queryShard` in N threads and merges in
  the main thread must show user CPU time greater than wall time, proving multi-core use.
  The old serial path shows user time near wall time.
