'use strict';

importScripts('./model.js', './parser.js', './mmdb.js', './query.js', './parallel.js', './parallel-parse.js');

let countryInfo = { available: false, error: null, lookup: () => null };
let dataset = null;

function transferBuffers(value) {
  const buffers = [];
  const seen = new Set();
  const visited = new Set();
  const visit = (item) => {
    if (item == null) return;
    if (item instanceof ArrayBuffer) {
      if (!seen.has(item)) {
        seen.add(item);
        buffers.push(item);
      }
      return;
    }
    if (ArrayBuffer.isView(item)) {
      visit(item.buffer);
      return;
    }
    if (typeof item !== 'object' || visited.has(item)) return;
    visited.add(item);
    if (Array.isArray(item)) {
      for (const entry of item) visit(entry);
      return;
    }
    for (const key of Object.keys(item)) visit(item[key]);
  };
  visit(value);
  return buffers;
}

function reply(message, transfer) {
  self.postMessage(message, transfer || []);
}

function fail(message, requestId) {
  const response = { type: 'error', message: String(message && message.message || message) };
  if (requestId !== undefined) response.requestId = requestId;
  reply(response);
}

self.addEventListener('message', (event) => {
  const message = event.data || {};
  try {
    switch (message.type) {
      case 'openMmdb':
        countryInfo = AL.openMmdb(message.buffer);
        reply({
          type: 'mmdbOpened',
          available: Boolean(countryInfo.available),
          error: countryInfo.error || null,
        });
        break;

      case 'parse': {
        const files = (message.files || []).map((file) => ({
          name: file.name,
          bytes: file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes || []),
        }));
        let lastPct = 0;
        const onProgress = (pct) => {
          const value = Math.max(lastPct, Math.min(100, Number(pct) || 0));
          if (value <= lastPct) return;
          lastPct = value;
          reply({ type: 'progress', phase: 'Parsing files', pct: value });
        };
        const data = AL.parseFiles(files, countryInfo || { lookup: () => null }, onProgress);
        const input = message.meta || {};
        const meta = AL.buildMeta(data, {
          name: input.name,
          size: input.size,
          fileCount: input.fileCount,
          elapsedMs: Date.now() - (input.startedAt || Date.now()),
          countryAvailable: Boolean(countryInfo.available),
          countryError: countryInfo.error || null,
        });
        onProgress(100);
        reply({ type: 'parsed', meta, data }, transferBuffers(data));
        break;
      }

      case 'parseShard': {
        const segments = (message.segments || []).map((segment) => ({
          file: segment.file,
          start: segment.start,
          bytes: segment.bytes instanceof Uint8Array
            ? segment.bytes
            : new Uint8Array(segment.bytes || []),
        }));
        let lastPct = 0;
        const onProgress = (pct) => {
          const value = Math.max(lastPct, Math.min(100, Number(pct) || 0));
          if (value <= lastPct) return;
          lastPct = value;
          reply({
            type: 'parseProgress',
            requestId: message.requestId,
            chunkIndex: message.chunkIndex,
            pct: value,
          });
        };
        const partial = AL.parseShard(segments, onProgress);
        reply({
          type: 'parsedShard',
          requestId: message.requestId,
          chunkIndex: message.chunkIndex,
          partial,
        }, transferBuffers(partial));
        break;
      }

      case 'adopt': {
        dataset = message.data;
        const adopted = { type: 'adopted' };
        if (message.adoptId !== undefined) adopted.adoptId = message.adoptId;
        reply(adopted);
        break;
      }

      case 'query': {
        if (!dataset) throw new Error('No dataset has been adopted');
        const result = AL.runQuery(dataset, message.params || {});
        reply({ type: 'queried', requestId: message.requestId, result });
        break;
      }

      case 'queryShard': {
        if (!dataset) throw new Error('No dataset has been adopted');
        const partial = AL.queryShard(dataset, message.params || {}, message.shardIndex, message.shardCount);
        reply({ type: 'shardQueried', requestId: message.requestId, shardIndex: message.shardIndex, partial });
        break;
      }

      default:
        fail(`Unknown message type: ${message.type}`, message.requestId);
    }
  } catch (error) {
    fail(error, message.requestId);
  }
});
