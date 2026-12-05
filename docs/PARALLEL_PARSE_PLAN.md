# Parallel parse design contract

Goal: one upload must be parsed by several CPU cores. Workers decode newline-aligned chunks of
the log bytes into partial columnar data; the main thread merges them into the exact same
`LogData` shape the serial parser produces.

## Worker layout

- N workers, `N = Math.min(navigator.hardwareConcurrency || 2, 8)` (overridable with global
  `AL_QUERY_WORKERS`). The same pool parses uploads and answers queries.
- There is no dedicated parse worker. The main thread opens the MaxMind database during worker
  initialization and keeps it for the merge.
- `parseFilesInWorker(files, onProgress)` reads files with `FileReader`, creates `Uint8Array`
  views, plans chunks, and posts one `parseShard` message per chunk, round-robin across workers.
  Each segment's bytes are copied and transferred, so no `ArrayBuffer` is shared.

## Chunk planning

`AL.planParseChunks(views, count)` returns `[{ size, segments: [{ file, start, end }] }]`.

- `target = ceil(totalBytes / count)`.
- Cuts land on the first newline at or after the target offset, or at the end of a file.
- A chunk may span file boundaries; segments keep their original file index and byte offsets.
- Every byte of every file belongs to exactly one segment. Coverage is checked by test.

## Parse shards

`AL.parseShard(segments, onProgress)` uses the serial parser's `scanLines` and `appendRow`
helpers. It returns a `LogData` with local typed-array columns, local dictionaries, spans that
reference global file indices and byte offsets, and no country column or row order.
`model.finishLogData` converts its columns so the partial survives structured clone with a
transfer list.

## Merge

`AL.mergeParseShards(partials, { files, fileNames, countryInfo })` returns a complete `LogData`.

- Preallocate typed arrays of `sum(partial.timeMs.length)` rows; fill them in partial order.
- Build global dictionaries by interning each partial's local dictionary values in order. Because
  each field's first-appearance order is unchanged, ids match the serial parser.
- Remap local ids to global ids with small typed arrays, then copy columns and spans.
- Take the timezone offset from the first partial with rows, sum parse errors, and track global
  min/max time while copying.
- Resolve countries once per distinct IP with the main thread's MaxMind reader, then fill the
  country column and the stable time-ordered row index.

The result is deep-equal to `AL.parseFiles(inputs, lookup)` for the same inputs and lookup.

## Worker protocol

`static/js/worker.js` handles `{ type: 'parseShard', requestId, chunkIndex, segments }` and
replies `{ type: 'parseProgress', requestId, chunkIndex, pct }` plus
`{ type: 'parsedShard', requestId, chunkIndex, partial }`. All worker messages share one handler
on the main thread; parse jobs are keyed by request id so superseded uploads are ignored.

## Verification

- `tests/js/parallel-parse.test.js`: chunk coverage, one to eight shards, multiple files, CRLF,
  garbage lines, missing final newline, long lines, country enrichment, and the 600-line sample
  with the real MMDB. All deep-equal the serial parser.
- `node /tmp/opencode/cpu-parse.js` on `apachelog/access_log` (1,002,465 rows): serial parse and
  finish 4.3 s, parallel parse 1.5 s across six workers, merge 1.0 s, end-to-end 2.3 s (1.8x).
  Thread CPU during the parse phase is about 3.3x wall time, confirming multiple cores.
- Browser check: uploaded a 100,000-line slice of `apachelog/access_log`; 6 workers parsed it in
  1128 ms, all lines parsed, 102 countries, and the query result matched the serial JS engine
  exactly for totals, stats, facets, bandwidth, and raw rows.
