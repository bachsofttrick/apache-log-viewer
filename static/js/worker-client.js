'use strict';

const client = {
  queryWorkers: [],
  dataset: null,
  ready: null,
  countryInfo: { available: false, error: null, lookup: () => null },
  countryError: '',
  parseJobs: new Map(),
  nextParseId: 1,
  adoptPending: null,
  nextAdoptId: 1,
  queries: new Map(),
  shardQueries: new Map(),
  nextRequestId: 1,
};

function now() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function queryWorkerCount() {
  const override = Number(globalThis.AL_QUERY_WORKERS);
  if (Number.isFinite(override) && override >= 1) return Math.max(1, Math.floor(override));
  const cores = (globalThis.navigator && globalThis.navigator.hardwareConcurrency) || 2;
  return Math.min(cores, 8);
}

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

function initWorkers() {
  if (client.ready) return client.ready;
  client.queryWorkers = [];
  const count = queryWorkerCount();
  for (let index = 0; index < count; index++) {
    const worker = new Worker('./js/worker.js');
    worker.addEventListener('message', handleWorkerMessage);
    worker.addEventListener('error', handleWorkerError);
    client.queryWorkers.push(worker);
  }
  client.ready = fetch('./db/GeoLite2-Country.mmdb')
    .then((response) => {
      if (!response.ok) throw new Error(`Country database unavailable (HTTP ${response.status})`);
      return response.arrayBuffer();
    })
    .then((buffer) => {
      client.countryInfo = globalThis.AL.openMmdb(buffer);
      if (!client.countryInfo.available) {
        client.countryError = client.countryInfo.error || 'Country database unavailable';
      }
    })
    .catch((error) => {
      client.countryError = String(error && error.message || error);
      client.countryInfo = { available: false, error: client.countryError, lookup: () => null };
    });
  return client.ready;
}

function reportParseProgress(job) {
  if (typeof job.onProgress !== 'function') return;
  let total = 0;
  let done = 0;
  for (let index = 0; index < job.chunks.length; index++) {
    total += job.chunks[index].size;
    done += job.chunks[index].size * ((job.pcts[index] || 0) / 100);
  }
  const pct = total ? Math.round(done / total * 100) : 100;
  job.onProgress('Parsing files', pct, job.detail);
}

function finishParse(job) {
  client.parseJobs.delete(job.requestId);
  let data;
  try {
    data = globalThis.AL.mergeParseShards(job.partials, {
      files: job.views,
      fileNames: job.names,
      countryInfo: client.countryInfo,
    });
  } catch (error) {
    job.reject(error);
    return;
  }
  const meta = globalThis.AL.buildMeta(data, {
    name: job.name,
    size: job.totalBytes,
    fileCount: job.names.length,
    elapsedMs: Date.now() - job.startedAt,
    countryAvailable: Boolean(client.countryInfo.available),
    countryError: client.countryError,
  });
  adoptData(data).then(() => job.resolve({ meta, data }), job.reject);
}

function settleShardQuery(requestId, error) {
  const pending = client.shardQueries.get(requestId);
  if (!pending) return false;
  client.shardQueries.delete(requestId);
  pending.reject(error);
  return true;
}

function finishShardQuery(pending) {
  client.shardQueries.delete(pending.requestId);
  let result;
  try {
    result = globalThis.AL.mergeShards(
      pending.partials,
      client.dataset,
      pending.params,
      pending.startedAt,
    );
  } catch (error) {
    pending.reject(error);
    return;
  }
  pending.resolve(result);
}

function handleWorkerMessage(event) {
  const message = event.data || {};
  if (message.type === 'parseProgress') {
    const job = client.parseJobs.get(message.requestId);
    if (!job || message.chunkIndex == null) return;
    const pct = Math.max(job.pcts[message.chunkIndex] || 0, Number(message.pct) || 0);
    job.pcts[message.chunkIndex] = Math.min(100, pct);
    reportParseProgress(job);
    return;
  }
  if (message.type === 'parsedShard') {
    const job = client.parseJobs.get(message.requestId);
    if (!job || message.chunkIndex == null) return;
    if (job.partials[message.chunkIndex] !== undefined) return;
    job.partials[message.chunkIndex] = message.partial;
    job.pcts[message.chunkIndex] = 100;
    job.remaining -= 1;
    reportParseProgress(job);
    if (job.remaining === 0) finishParse(job);
    return;
  }
  if (message.type === 'adopted') {
    const pending = client.adoptPending;
    if (!pending) return;
    if (message.adoptId !== undefined && message.adoptId !== pending.id) return;
    pending.resolve();
    return;
  }
  if (message.type === 'shardQueried') {
    const pending = client.shardQueries.get(message.requestId);
    if (!pending || message.shardIndex == null) return;
    if (pending.partials[message.shardIndex] !== undefined) return;
    pending.partials[message.shardIndex] = message.partial;
    pending.remaining -= 1;
    if (pending.remaining === 0) finishShardQuery(pending);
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
      const job = client.parseJobs.get(message.requestId);
      if (job) {
        client.parseJobs.delete(message.requestId);
        job.reject(new Error(message.message));
        return;
      }
      if (!settleShardQuery(message.requestId, new Error(message.message))) {
        const pending = client.queries.get(message.requestId);
        if (pending) {
          client.queries.delete(message.requestId);
          pending.reject(new Error(message.message));
        }
      }
      return;
    }
    const pending = client.adoptPending;
    if (pending) pending.reject(new Error(message.message));
  }
}

function handleWorkerError(event) {
  const message = String(event.message || 'Worker error');
  for (const [requestId, job] of client.parseJobs) {
    client.parseJobs.delete(requestId);
    job.reject(new Error(message));
  }
  const adopt = client.adoptPending;
  client.adoptPending = null;
  if (adopt) adopt.reject(new Error(message));
  for (const [requestId, pending] of client.queries) {
    pending.reject(new Error(message));
    client.queries.delete(requestId);
  }
  for (const [requestId, pending] of client.shardQueries) {
    pending.reject(new Error(message));
    client.shardQueries.delete(requestId);
  }
  if (typeof event.preventDefault === 'function') event.preventDefault();
}

function slim(data) {
  const copy = Object.assign({}, data);
  delete copy.files;
  delete copy.spans;
  return copy;
}

function adoptData(data) {
  client.dataset = data;
  const slimData = slim(data);
  const adoptId = client.nextAdoptId++;
  return new Promise((resolve, reject) => {
    if (client.adoptPending) client.adoptPending.reject(new Error('Superseded by a new dataset'));
    let remaining = client.queryWorkers.length;
    let settled = false;
    const pending = {
      id: adoptId,
      resolve: () => {
        remaining -= 1;
        if (remaining !== 0 || settled) return;
        settled = true;
        client.adoptPending = null;
        resolve();
      },
      reject: (error) => {
        if (settled) return;
        settled = true;
        client.adoptPending = null;
        reject(error);
      },
    };
    client.adoptPending = pending;
    for (const worker of client.queryWorkers) {
      worker.postMessage({ type: 'adopt', data: slimData, adoptId });
    }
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
      const views = buffers.map((buffer) => new Uint8Array(buffer));
      const chunks = globalThis.AL.planParseChunks(views, client.queryWorkers.length);
      const requestId = client.nextParseId++;
      const job = {
        requestId,
        resolve: null,
        reject: null,
        onProgress: report,
        detail: label,
        name: label,
        names: list.map((file) => file.name),
        totalBytes,
        startedAt: Date.now(),
        views,
        chunks,
        partials: new Array(chunks.length),
        pcts: new Array(chunks.length).fill(0),
        remaining: chunks.length,
      };
      return new Promise((resolve, reject) => {
        job.resolve = resolve;
        job.reject = reject;
        for (const [oldId, pending] of client.parseJobs) {
          pending.reject(new Error('Superseded by a new dataset'));
          client.parseJobs.delete(oldId);
        }
        client.parseJobs.set(requestId, job);
        report('Reading files', 100, label);
        chunks.forEach((chunk, index) => {
          const transfers = [];
          const segments = chunk.segments.map((segment) => {
            const copy = views[segment.file].slice(segment.start, segment.end);
            transfers.push(copy.buffer);
            return { file: segment.file, start: segment.start, bytes: copy };
          });
          const worker = client.queryWorkers[index % client.queryWorkers.length];
          worker.postMessage({ type: 'parseShard', requestId, chunkIndex: index, segments }, transfers);
        });
        if (!chunks.length) finishParse(job);
      });
    });
  });
}

function queryInWorker(params) {
  return initWorkers().then(() => new Promise((resolve, reject) => {
    const requestId = client.nextRequestId++;
    const count = client.queryWorkers.length;
    const pending = {
      requestId,
      resolve,
      reject,
      params: params || {},
      partials: new Array(count),
      remaining: count,
      startedAt: now(),
    };
    client.shardQueries.set(requestId, pending);
    for (let index = 0; index < count; index++) {
      client.queryWorkers[index].postMessage({
        type: 'queryShard',
        params: pending.params,
        shardIndex: index,
        shardCount: count,
        requestId,
      });
    }
  }));
}

globalThis.initWorkers = initWorkers;
globalThis.parseFilesInWorker = parseFilesInWorker;
globalThis.queryInWorker = queryInWorker;
globalThis.collectBuffers = collectBuffers;
