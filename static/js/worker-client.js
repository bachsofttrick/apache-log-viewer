'use strict';

const client = {
  parseWorker: null,
  queryWorker: null,
  ready: null,
  resolveReady: null,
  readyResolved: false,
  countryAvailable: false,
  countryError: '',
  parsePending: null,
  adoptPending: null,
  queries: new Map(),
  nextRequestId: 1,
};

function collectBuffers(value) {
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

function resolveWorkers(available, error) {
  if (client.readyResolved) return;
  client.readyResolved = true;
  client.countryAvailable = Boolean(available);
  client.countryError = error || '';
  client.resolveReady({ countryAvailable: client.countryAvailable, countryError: client.countryError });
}

function initWorkers() {
  if (client.ready) return client.ready;
  client.parseWorker = new Worker('./js/worker.js');
  client.queryWorker = new Worker('./js/worker.js');
  client.parseWorker.addEventListener('message', handleParseMessage);
  client.queryWorker.addEventListener('message', handleQueryMessage);
  client.parseWorker.addEventListener('error', handleWorkerError);
  client.queryWorker.addEventListener('error', handleWorkerError);
  client.ready = new Promise((resolve) => { client.resolveReady = resolve; });
  fetch('./db/GeoLite2-Country.mmdb')
    .then((response) => {
      if (!response.ok) throw new Error(`Country database unavailable (HTTP ${response.status})`);
      return response.arrayBuffer();
    })
    .then((buffer) => {
      client.parseWorker.postMessage({ type: 'openMmdb', buffer }, [buffer]);
    })
    .catch((error) => {
      resolveWorkers(false, String(error && error.message || error));
    });
  return client.ready;
}

function handleParseMessage(event) {
  const message = event.data || {};
  if (message.type === 'mmdbOpened') {
    resolveWorkers(message.available, message.error);
    return;
  }
  if (message.type === 'progress') {
    const pending = client.parsePending;
    if (pending && typeof pending.onProgress === 'function') {
      pending.onProgress(message.phase || 'Parsing files', message.pct, pending.detail);
    }
    return;
  }
  if (message.type === 'parsed') {
    const pending = client.parsePending;
    client.parsePending = null;
    if (!pending) return;
    adoptData(message.data).then(
      () => pending.resolve({ meta: message.meta, data: message.data }),
      pending.reject,
    );
    return;
  }
  if (message.type === 'error') {
    const pending = client.parsePending;
    client.parsePending = null;
    if (pending) pending.reject(new Error(message.message));
    resolveWorkers(false, message.message);
  }
}

function handleQueryMessage(event) {
  const message = event.data || {};
  if (message.type === 'adopted') {
    const pending = client.adoptPending;
    client.adoptPending = null;
    if (pending) pending.resolve();
    return;
  }
  if (message.type === 'queried') {
    const pending = client.queries.get(message.requestId);
    if (!pending) return;
    client.queries.delete(message.requestId);
    pending.resolve(message.result);
    return;
  }
  if (message.type === 'error') {
    if (message.requestId !== undefined) {
      const pending = client.queries.get(message.requestId);
      if (pending) {
        client.queries.delete(message.requestId);
        pending.reject(new Error(message.message));
      }
      return;
    }
    const pending = client.adoptPending;
    client.adoptPending = null;
    if (pending) pending.reject(new Error(message.message));
  }
}

function handleWorkerError(event) {
  const message = String(event.message || 'Worker error');
  resolveWorkers(false, message);
  const parse = client.parsePending;
  client.parsePending = null;
  if (parse) parse.reject(new Error(message));
  const adopt = client.adoptPending;
  client.adoptPending = null;
  if (adopt) adopt.reject(new Error(message));
  for (const [requestId, pending] of client.queries) {
    pending.reject(new Error(message));
    client.queries.delete(requestId);
  }
  if (typeof event.preventDefault === 'function') event.preventDefault();
}

function adoptData(data) {
  return new Promise((resolve, reject) => {
    if (client.adoptPending) client.adoptPending.reject(new Error('Superseded by a new dataset'));
    client.adoptPending = { resolve, reject };
    client.queryWorker.postMessage({ type: 'adopt', data }, collectBuffers(data));
  });
}

function readFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (event) => {
      onProgress(event.lengthComputable ? Math.round(event.loaded / event.total * 100) : null);
    };
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}`));
    reader.readAsArrayBuffer(file);
  });
}

function parseFilesInWorker(files, onProgress) {
  return initWorkers().then(() => {
    const list = Array.from(files || []);
    if (!list.length) throw new Error('No files to parse');
    const totalBytes = list.reduce((sum, file) => sum + file.size, 0);
    const label = list.length === 1 ? list[0].name : `${list[0].name} + ${list.length - 1} more`;
    const loaded = new Array(list.length).fill(0);
    const report = (phase, pct, detail) => {
      if (typeof onProgress === 'function') onProgress(phase, pct, detail == null ? label : detail);
    };
    const reads = list.map((file, index) => readFile(file, (pct) => {
      loaded[index] = (pct == null ? 0 : pct) / 100 * file.size;
      const overall = totalBytes
        ? Math.min(100, Math.round(loaded.reduce((sum, value) => sum + value, 0) / totalBytes * 100))
        : null;
      report('Reading files', overall, label);
    }));
    return Promise.all(reads).then((buffers) => {
      const inputs = buffers.map((buffer, index) => ({ name: list[index].name, bytes: new Uint8Array(buffer) }));
      return new Promise((resolve, reject) => {
        if (client.parsePending) client.parsePending.reject(new Error('Superseded by a new dataset'));
        client.parsePending = { resolve, reject, onProgress: report, detail: label };
        client.parseWorker.postMessage({
          type: 'parse',
          files: inputs,
          meta: { name: label, size: totalBytes, fileCount: list.length, startedAt: Date.now() },
        }, buffers);
      });
    });
  });
}

function queryInWorker(params) {
  return initWorkers().then(() => new Promise((resolve, reject) => {
    const requestId = client.nextRequestId++;
    client.queries.set(requestId, { resolve, reject });
    client.queryWorker.postMessage({ type: 'query', params: params || {}, requestId });
  }));
}

globalThis.initWorkers = initWorkers;
globalThis.parseFilesInWorker = parseFilesInWorker;
globalThis.queryInWorker = queryInWorker;
globalThis.collectBuffers = collectBuffers;
