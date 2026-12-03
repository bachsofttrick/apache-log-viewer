'use strict';

// Parses an uploaded Apache combined access log and answers cross-filter queries entirely in the browser.

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const LINE_RE = /^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d{3}|-) (\d+|-) "([^"]*)" "([^"]*)"/;
const TIME_RE = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;
const FIELD_TO_COLUMN = {
  ip: 'ipId', method: 'methodId', status: 'status', path: 'pathId',
  referer: 'refId', ua: 'uaId',
};
const FILTER_FIELDS = Object.keys(FIELD_TO_COLUMN);

const decoder = new TextDecoder('utf-8');
let db = null;

function makeDict() {
  return { list: [], lower: [], map: new Map() };
}

function idFor(dict, value) {
  const existing = dict.map.get(value);
  if (existing !== undefined) return existing;
  const id = dict.list.length;
  dict.list.push(value);
  dict.lower.push(value.toLowerCase());
  dict.map.set(value, id);
  return id;
}

function parseTime(raw) {
  const m = TIME_RE.exec(raw);
  if (!m) return { ms: 0, offset: 0 };
  const [, dd, mon, yyyy, hh, mm, ss, sign, oh, om] = m;
  const offsetMin = (sign === '+' ? 1 : -1) * (Number(oh) * 60 + Number(om));
  const ms = Date.UTC(Number(yyyy), MONTHS[mon] || 0, Number(dd), Number(hh), Number(mm), Number(ss)) - offsetMin * 60000;
  return { ms, offset: offsetMin };
}

function init(buffer, name, size, job) {
  const started = performance.now();
  const bytes = new Uint8Array(buffer);
  let lineCount = 0;
  for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) lineCount++;
  if (bytes.length && bytes[bytes.length - 1] !== 10) lineCount++;

  const offsets = new Uint32Array(lineCount + 1);
  const valid = new Uint8Array(lineCount);
  const ts = new Float64Array(lineCount);
  const ipId = new Uint32Array(lineCount);
  const methodId = new Uint16Array(lineCount);
  const pathId = new Uint32Array(lineCount);
  const status = new Int32Array(lineCount);
  const byteCount = new Int32Array(lineCount);
  const refId = new Uint32Array(lineCount);
  const uaId = new Uint32Array(lineCount);
  const dict = { ip: makeDict(), method: makeDict(), path: makeDict(), referer: makeDict(), ua: makeDict() };

  let n = 0;
  let errors = 0;
  let tzOffset = -480;
  let pos = 0;
  let minTime = Infinity;
  let maxTime = -Infinity;
  const reportEvery = Math.max(1, Math.floor(lineCount / 20));

  for (let i = 0; i < lineCount; i++) {
    let end = bytes.indexOf(10, pos);
    if (end === -1) end = bytes.length;
    offsets[n] = pos;
    let stop = end;
    if (stop > pos && bytes[stop - 1] === 13) stop--;
    const line = decoder.decode(bytes.subarray(pos, stop));
    pos = end + 1;

    const m = LINE_RE.exec(line);
    if (!m) { errors++; n++; continue; }

    const [, ip, timeRaw, request, statusRaw, bytesRaw, referer, ua] = m;
    const parsedTime = parseTime(timeRaw);
    if (n === 0) tzOffset = parsedTime.offset;

    const firstSpace = request.indexOf(' ');
    const method = firstSpace === -1 ? request : request.slice(0, firstSpace);
    const requestTarget = firstSpace === -1 ? '' : request.slice(firstSpace + 1).replace(/\s+HTTP\/[\d.]+$/, '');

    ts[n] = parsedTime.ms;
    ipId[n] = idFor(dict.ip, ip);
    methodId[n] = idFor(dict.method, method);
    pathId[n] = idFor(dict.path, requestTarget);
    status[n] = statusRaw === '-' ? 0 : Number(statusRaw);
    byteCount[n] = bytesRaw === '-' ? -1 : Number(bytesRaw);
    refId[n] = idFor(dict.referer, referer);
    uaId[n] = idFor(dict.ua, ua);
    valid[n] = 1;
    if (parsedTime.ms) {
      if (parsedTime.ms < minTime) minTime = parsedTime.ms;
      if (parsedTime.ms > maxTime) maxTime = parsedTime.ms;
    }
    n++;
    if (i % reportEvery === 0) {
      self.postMessage({ type: 'progress', phase: 'parse', pct: Math.round(i / lineCount * 90), processed: i, total: lineCount, job });
    }
  }
  offsets[n] = bytes.length;
  self.postMessage({ type: 'progress', phase: 'sort', pct: 92, processed: n, total: lineCount, job });

  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => ts[a] - ts[b]);

  db = { bytes, offsets, valid, ts, ipId, methodId, pathId, status, byteCount, refId, uaId, dict, order, n, errors, tzOffset, minTime, maxTime };
  self.postMessage({
    type: 'ready',
    job,
    meta: {
      name, size, totalLines: n, parseErrors: errors, minTime, maxTime, tzOffset,
      distinct: {
        ip: dict.ip.list.length, method: dict.method.list.length,
        path: dict.path.list.length, referer: dict.referer.list.length, ua: dict.ua.list.length,
      },
      elapsedMs: Math.round(performance.now() - started),
    },
  });
}

function normalize(p) {
  return {
    q: (p.q || '').toLowerCase(),
    selections: {
      ip: p.ip || [], method: p.method || [], status: (p.status || []).map(String),
      path: p.path || [], referer: p.referer || [], ua: p.ua || [],
    },
    statusClasses: (p.statusClass || []).map(Number).filter(Boolean),
    dateFrom: p.dateFrom === '' || p.dateFrom == null ? -Infinity : Number(p.dateFrom),
    dateTo: p.dateTo === '' || p.dateTo == null ? Infinity : Number(p.dateTo),
    bytesMin: p.bytesMin === '' || p.bytesMin == null ? -Infinity : Number(p.bytesMin),
    bytesMax: p.bytesMax === '' || p.bytesMax == null ? Infinity : Number(p.bytesMax),
    sort: p.sort || 'time',
    dir: p.dir === 'asc' ? 'asc' : 'desc',
    offset: Math.max(0, Number(p.offset) || 0),
    limit: Math.min(200, Math.max(1, Number(p.limit) || 50)),
    facetFocus: p.facetFocus || '',
    facetQuery: (p.facetQuery || '').toLowerCase(),
  };
}

function toIds(field, values) {
  const out = new Set();
  const map = db.dict[field] ? db.dict[field].map : null;
  for (const v of values) {
    if (field === 'status') { out.add(Number(v)); continue; }
    if (map && map.has(v)) out.add(map.get(v));
  }
  return out;
}

function compile(f) {
  const sel = {};
  for (const field of FILTER_FIELDS) sel[field] = toIds(field, f.selections[field]);
  sel.statusClass = new Set(f.statusClasses);
  return sel;
}

function matches(i, f, sel, skip) {
  if (!db.valid[i]) return false;
  if (skip !== 'date' && (db.ts[i] < f.dateFrom || db.ts[i] > f.dateTo)) return false;
  if (skip !== 'bytes' && (db.byteCount[i] < f.bytesMin || db.byteCount[i] > f.bytesMax)) return false;
  if (f.q && skip !== 'q') {
    if (!db.dict.ip.lower[db.ipId[i]].includes(f.q) &&
        !db.dict.method.lower[db.methodId[i]].includes(f.q) &&
        !db.dict.path.lower[db.pathId[i]].includes(f.q) &&
        !db.dict.referer.lower[db.refId[i]].includes(f.q) &&
        !db.dict.ua.lower[db.uaId[i]].includes(f.q) &&
        !String(db.status[i]).includes(f.q)) return false;
  }
  for (const field of FILTER_FIELDS) {
    if (skip === field) continue;
    const ids = sel[field];
    if (!ids.size) continue;
    const value = field === 'status' ? db.status[i] : db[FIELD_TO_COLUMN[field]][i];
    if (!ids.has(value)) return false;
  }
  if (skip !== 'statusClass' && sel.statusClass.size) {
    const cls = Math.floor(db.status[i] / 100);
    if (!sel.statusClass.has(cls)) return false;
  }
  return true;
}

function facetValues(field, f, sel) {
  const focused = f.facetFocus === field && f.facetQuery;
  const limit = focused ? 60 : 12;
  const counts = new Map();

  if (field === 'statusClass') {
    for (let i = 0; i < db.n; i++) {
      if (!matches(i, f, sel, 'statusClass')) continue;
      const cls = Math.floor(db.status[i] / 100);
      counts.set(cls, (counts.get(cls) || 0) + 1);
    }
  } else {
    const col = db[FIELD_TO_COLUMN[field]];
    for (let i = 0; i < db.n; i++) {
      if (!matches(i, f, sel, field)) continue;
      const id = col[i];
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }

  const dict = db.dict[field];
  const distinct = counts.size;
  let entries = [...counts].map(([key, count]) => ({
    value: field === 'statusClass' ? String(key) : (dict ? dict.list[key] : String(key)),
    count,
    key: String(key),
  }));
  if (focused) entries = entries.filter((e) => e.value.toLowerCase().includes(f.facetQuery));

  const selectedValues = field === 'statusClass' ? f.statusClasses.map(String) : f.selections[field];
  const selectedSet = new Set(selectedValues);
  for (const v of selectedSet) if (!entries.some((e) => e.value === v)) entries.push({ value: v, count: 0, key: v });

  entries.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  return { values: entries.slice(0, limit), distinct };
}

function formatTime(ms) {
  if (!ms) return '-';
  const shifted = new Date(ms + db.tzOffset * 60000);
  const p = (x) => String(x).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())} ${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}:${p(shifted.getUTCSeconds())}`;
}

function rawLine(i) {
  let end = db.offsets[i + 1];
  if (end > db.offsets[i] && db.bytes[end - 1] === 10) end--;
  if (end > db.offsets[i] && db.bytes[end - 1] === 13) end--;
  return decoder.decode(db.bytes.subarray(db.offsets[i], end));
}

function runQuery(rawParams) {
  const started = performance.now();
  const f = normalize(rawParams);
  const sel = compile(f);
  const matched = [];
  let bytesSum = 0;
  let bytesCount = 0;
  const statusTotals = [0, 0, 0, 0, 0, 0];

  const timeDesc = f.sort === 'time' && f.dir === 'desc';
  const timeAsc = f.sort === 'time' && f.dir === 'asc';
  for (let k = 0; k < db.n; k++) {
    const i = timeDesc ? db.order[db.n - 1 - k] : (timeAsc ? db.order[k] : k);
    if (!matches(i, f, sel, null)) continue;
    matched.push(i);
    if (db.byteCount[i] >= 0) { bytesSum += db.byteCount[i]; bytesCount++; }
    const cls = Math.floor(db.status[i] / 100);
    if (cls >= 1 && cls <= 5) statusTotals[cls]++;
  }

  if (!timeDesc && !timeAsc) {
    const sortColumns = { ip: db.ipId, method: db.methodId, status: db.status, bytes: db.byteCount, path: db.pathId, referer: db.refId, ua: db.uaId };
    const column = sortColumns[f.sort] || db.ts;
    matched.sort((a, b) => {
      const cmp = column[a] === column[b] ? a - b : (column[a] < column[b] ? -1 : 1);
      return f.dir === 'asc' ? cmp : -cmp;
    });
  }

  const rows = matched.slice(f.offset, f.offset + f.limit).map((i) => ({
    index: i,
    time: formatTime(db.ts[i]),
    ip: db.dict.ip.list[db.ipId[i]],
    method: db.dict.method.list[db.methodId[i]],
    status: db.status[i] || '-',
    bytes: db.byteCount[i] >= 0 ? db.byteCount[i] : '-',
    path: db.dict.path.list[db.pathId[i]],
    referer: db.dict.referer.list[db.refId[i]],
    ua: db.dict.ua.list[db.uaId[i]],
    raw: rawLine(i),
  }));

  const facets = {};
  for (const field of ['ip', 'method', 'status', 'statusClass', 'path', 'referer', 'ua']) {
    facets[field] = facetValues(field, f, sel);
  }

  return {
    total: matched.length,
    facets,
    rows,
    stats: { bytesSum, bytesAvg: bytesCount ? Math.round(bytesSum / bytesCount) : 0, bytesCount, statusTotals },
    elapsedMs: Math.round(performance.now() - started),
  };
}

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    try {
      init(msg.buffer, msg.name, msg.size, msg.job);
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message, job: msg.job });
    }
    return;
  }
  if (msg.type === 'query') {
    if (!db) {
      self.postMessage({ type: 'queryResult', id: msg.id, error: 'No log loaded' });
      return;
    }
    try {
      self.postMessage({ type: 'queryResult', id: msg.id, result: runQuery(msg.params) });
    } catch (error) {
      self.postMessage({ type: 'queryResult', id: msg.id, error: error.message });
    }
  }
};
