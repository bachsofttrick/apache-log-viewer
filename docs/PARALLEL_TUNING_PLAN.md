# Parallel query tuning contract

Measured problem on `apachelog/access_log` (1,002,465 rows, 6 workers):

- Serial `AL.runQuery`: ~1.2 s at ~105% CPU.
- Current parallel: ~2.5 s at ~245% CPU. Merge alone ~1.2 s; structured clone ~0.44 s per shard.
- Cause: partials carry 167k matched row ids, dense 66k-entry aggregate arrays with nested
  objects/Maps per shard, and merge walks every shard times every dictionary entry.

Goal: make the parallel path faster than serial on full-result queries and push CPU well above
300% by shrinking partial payloads and the single-threaded merge.

## New partial shape (structured-clone friendly)

`AL.queryShard(data, params, shardIndex, shardCount)` returns:

```
{
  total: number,
  matchedTop: Uint32Array,        // at most f.offset + f.limit row ids, sorted by the query comparator
  facetCounts: { field: [Uint32Array keys, Uint32Array counts] },  // sparse, per field
  byIpIds: Uint32Array,           // ids with requests > 0
  byIpBytes: Float64Array,        // aligned with byIpIds, negative bytes already clamped to 0
  byIpRequests: Uint32Array,
  byCountryIds: Uint32Array,
  byCountryBytes: Float64Array,
  byCountryRequests: Uint32Array,
  ipDetail: Array<{ id, bytes, requests, uas: { uaId: bytes } }>,  // this shard's top 5 IPs by bytes
  countryDetail: Array<{ id, bytes, requests, ips: { ipId: bytes } }>, // this shard's top 5 non-Unknown countries
  bytesSum: number,
  bytesCount: number,
  statusTotals: number[6],
}
```

Why top-N is safe: a row beyond position `offset + limit` in its own shard has at least
`offset + limit` rows ahead of it in that shard, so it can never appear in the global page.
An IP or country outside a shard's top 5 by bytes cannot be in the global top 5 either.

`queryShard` must still scan only its own rows (`row = shardIndex; row < n; row += shardCount`)
and use `matches(..., skip)` from `AL._internals` for facet counts.

## `AL.mergeShards(partials, data, params, startedAt)`

Produce the exact serial `QueryResult` (deep-equal except `elapsedMs`):

1. K-way merge the `matchedTop` arrays with the query comparator; the global page is the
   slice from 0 (each shard already capped at offset+limit). Total is the sum of partial
   totals.
2. Merge sparse facet counts by key across shards into a Map, convert to `[key, count]`
   entries, and call `AL._internals.selectFacetFromCounts` once per field. This keeps global
   top-N, focus filtering, and selected-value appending identical to serial.
3. Merge aggregate ids into dense numeric arrays (or Maps) with no nested objects, then rank:
   - IP leaders: sort ids by bytes desc then dictionary value asc, take 5. Total bytes is the
     sum over all ids. Share is leader bytes / total bytes.
   - Country leaders: skip `Unknown`, total bytes only over non-Unknown, sort by bytes desc
     then country name asc, take 5.
   - For each leader, find its `uas`/`ips` detail by merging matching entries from all
     partials' `ipDetail`/`countryDetail`, then sort by bytes desc then name asc. Both arrays
     always exist (empty when not applicable).
   - Country leader `country` is the ISO code, `countryName` the dictionary name; IP leader
     `country`/`countryName` come from `countryByIp`.
4. Build page rows with `AL._internals.buildRow`.
5. Sum stats; `bytes_avg` via `AL._internals.average`; `bytes_count` stays snake_case.
6. `elapsedMs` from `startedAt`.

No `Map` or `Set` inside the returned partials. Use typed arrays for bulk numeric data.

## `query.js` internals

Add `dictValue` and `compareText` to `AL._internals` if `parallel.js` needs them. Do not
change any serial result.

## Verification

- `tests/js/parallel.test.js` must be updated to the new partial shape and still assert
  deep equality with `AL.runQuery` for at least 8 query cases, including offset > 0,
  `limit` 200, facet focus, sorts, and the real 600-line sample with the real MMDB.
- Rust cross-check via `/tmp/opencode/expected` and `/tmp/opencode/queries` must remain 7/7.
- CPU harness `/tmp/opencode/cpu-parallel.js` must show wall time below the serial baseline
  (~1.2 s per default query on the full log) and parallel-section CPU above 300%.
- N=1 and N=6 results must remain identical.

Keep each source file under 500 lines. Minimal comments. No em dashes in comments.
