'use strict';

// Parses an uploaded Apache combined access log and answers cross-filter queries entirely in the browser.

if (typeof importScripts === 'function') importScripts('mmdb.js');

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const LINE_RE = /^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d{3}|-) (\d+|-) "([^"]*)" "([^"]*)"/;
const TIME_RE = /^(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;
const FIELD_TO_COLUMN = {
  ip: 'ipId', method: 'methodId', status: 'status', path: 'pathId',
  referer: 'refId', ua: 'uaId', country: 'countryId',
};
const FILTER_FIELDS = Object.keys(FIELD_TO_COLUMN);
const UNKNOWN_COUNTRY = 'Unknown';

const decoder = new TextDecoder('utf-8');
let db = null;
let countryReader = null;
let countryPromise = null;
let countryError = null;

async function loadCountryReader() {
  if (countryPromise) return countryPromise;
  countryPromise = (async () => {
    try {
      self.postMessage({ type: 'progress', phase: 'country', pct: 1, processed: 0, total: 1 });
      const response = await fetch('GeoLite2-Country.mmdb');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      countryReader = new self.MMDBReader(await response.arrayBuffer());
      return true;
    } catch (error) {
      countryError = error.message;
      return false;
    }
  })();
  return countryPromise;
}

function countryOf(ip) {
  if (!countryReader) return null;
  try {
    const record = countryReader.lookup(ip);
    const located = record && (record.country || record.registered_country);
    if (!located) return null;
    const names = located.names || {};
    const name = names.en || names['zh-CN'] || Object.values(names)[0];
    return name ? { name, code: located.iso_code || '' } : null;
  } catch (error) {
    return null;
  }
}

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

async function init(files, name, job) {
  const started = performance.now();
  await loadCountryReader();
  const prepared = files.map(({ buffer, size }) => {
    const bytes = new Uint8Array(buffer);
    let lineCount = 0;
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 10) lineCount++;
    if (bytes.length && bytes[bytes.length - 1] !== 10) lineCount++;
    return { bytes, size, lineCount };
  });
  const totalLines = prepared.reduce((sum, file) => sum + file.lineCount, 0);
  const totalBytes = prepared.reduce((sum, file) => sum + file.size, 0);

  const offsets = new Uint32Array(totalLines + 1);
  const valid = new Uint8Array(totalLines);
  const ts = new Float64Array(totalLines);
  const ipId = new Uint32Array(totalLines);
  const methodId = new Uint16Array(totalLines);
  const pathId = new Uint32Array(totalLines);
  const status = new Int32Array(totalLines);
  const byteCount = new Int32Array(totalLines);
  const refId = new Uint32Array(totalLines);
  const uaId = new Uint32Array(totalLines);
  const dict = { ip: makeDict(), method: makeDict(), path: makeDict(), referer: makeDict(), ua: makeDict() };
  const sources = [];
  let countryDict = null;
  let countryCodes = [];
  let countryByIpId = null;
  let countryId = null;

  let n = 0;
  let virtualPos = 0;
  let processed = 0;
  let errors = 0;
  let tzOffset = -480;
  let minTime = Infinity;
  let maxTime = -Infinity;
  const reportEvery = Math.max(1, Math.floor(totalLines / 20));

  for (const file of prepared) {
    const { bytes, lineCount } = file;
    const sourceStart = virtualPos;
    sources.push({ bytes, start: sourceStart, end: sourceStart + bytes.length });
    let pos = 0;
    for (let i = 0; i < lineCount; i++) {
      let end = bytes.indexOf(10, pos);
      if (end === -1) end = bytes.length;
      offsets[n] = sourceStart + pos;
      let stop = end;
      if (stop > pos && bytes[stop - 1] === 13) stop--;
      const line = decoder.decode(bytes.subarray(pos, stop));
      pos = end + 1;

      const m = LINE_RE.exec(line);
      if (!m) {
        errors++;
        n++;
      } else {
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
      }
      processed++;
      if (processed % reportEvery === 0) {
        self.postMessage({ type: 'progress', phase: 'parse', pct: Math.round(processed / totalLines * 90), processed, total: totalLines, job });
      }
    }
    virtualPos = sourceStart + bytes.length + 1;
  }
  offsets[n] = virtualPos;
  self.postMessage({ type: 'progress', phase: 'sort', pct: 92, processed: n, total: totalLines, job });

  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => ts[a] - ts[b]);

  countryDict = makeDict();
  idFor(countryDict, UNKNOWN_COUNTRY);
  countryCodes = [''];
  countryByIpId = new Uint16Array(dict.ip.list.length);
  for (let ipId = 0; ipId < dict.ip.list.length; ipId++) {
    const found = countryOf(dict.ip.list[ipId]);
    if (!found) continue;
    if (!countryDict.map.has(found.name)) {
      idFor(countryDict, found.name);
      countryCodes.push(found.code);
    }
    countryByIpId[ipId] = countryDict.map.get(found.name);
  }
  dict.country = countryDict;
  countryId = new Uint16Array(n);
  for (let i = 0; i < n; i++) countryId[i] = countryByIpId[ipId[i]];

  db = {
    sources, offsets, valid, ts, ipId, methodId, pathId, status, byteCount, refId, uaId,
    countryId, countryByIpId, countryCodes, dict, order, n, errors, tzOffset, minTime, maxTime,
  };
  self.postMessage({
    type: 'ready',
    job,
    meta: {
      name, size: totalBytes, fileCount: files.length, totalLines: n, parseErrors: errors, minTime, maxTime, tzOffset,
      countryAvailable: Boolean(countryReader), countryError,
      distinct: {
        ip: dict.ip.list.length, method: dict.method.list.length,
        path: dict.path.list.length, referer: dict.referer.list.length, ua: dict.ua.list.length,
        country: countryDict.list.length - 1,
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
      path: p.path || [], referer: p.referer || [], ua: p.ua || [], country: p.country || [],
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
        !db.dict.country.lower[db.countryId[i]].includes(f.q) &&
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
  const start = db.offsets[i];
  let end = db.offsets[i + 1];
  const sources = db.sources;
  let source = sources[sources.length - 1];
  let lo = 0;
  let hi = sources.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (start >= sources[mid].start) {
      source = sources[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const localStart = start - source.start;
  let localEnd = Math.min(end, source.end) - source.start;
  const bytes = source.bytes;
  if (localEnd > localStart && bytes[localEnd - 1] === 10) localEnd--;
  if (localEnd > localStart && bytes[localEnd - 1] === 13) localEnd--;
  return decoder.decode(bytes.subarray(localStart, localEnd));
}

function bandwidthOf(byIp) {
  let totalBytes = 0;
  const ranked = [];
  for (const [ipId, stat] of byIp) {
    totalBytes += stat.bytes;
    const uas = [...stat.uas].map(([uaId, bytes]) => ({
      ua: db.dict.ua.list[uaId], bytes,
    })).sort((a, b) => b.bytes - a.bytes || a.ua.localeCompare(b.ua));
    const countryId = db.countryByIpId[ipId];
    ranked.push({
      ip: db.dict.ip.list[ipId],
      country: db.countryCodes[countryId],
      countryName: db.dict.country.list[countryId],
      bytes: stat.bytes, requests: stat.requests, uas,
    });
  }
  ranked.sort((a, b) => b.bytes - a.bytes || a.ip.localeCompare(b.ip));
  const leaders = ranked.slice(0, 5).map((entry) => ({
    ...entry,
    share: totalBytes ? entry.bytes / totalBytes : 0,
  }));
  return { totalBytes, leaders };
}

function countryBandwidthOf(byCountry) {
  let totalBytes = 0;
  const ranked = [];
  for (const [countryId, stat] of byCountry) {
    if (db.dict.country.list[countryId] === UNKNOWN_COUNTRY) continue;
    totalBytes += stat.bytes;
    const ips = [...stat.ips].map(([ipId, bytes]) => ({
      ip: db.dict.ip.list[ipId], bytes,
    })).sort((a, b) => b.bytes - a.bytes || a.ip.localeCompare(b.ip));
    ranked.push({
      country: db.countryCodes[countryId],
      countryName: db.dict.country.list[countryId],
      bytes: stat.bytes,
      requests: stat.requests,
      ips,
    });
  }
  ranked.sort((a, b) => b.bytes - a.bytes || a.countryName.localeCompare(b.countryName));
  const leaders = ranked.slice(0, 5).map((entry) => ({
    ...entry,
    share: totalBytes ? entry.bytes / totalBytes : 0,
  }));
  return { totalBytes, leaders };
}

function runQuery(rawParams) {
  const started = performance.now();
  const f = normalize(rawParams);
  const sel = compile(f);
  const matched = [];
  const byIp = new Map();
  const byCountry = new Map();
  let bytesSum = 0;
  let bytesCount = 0;
  const statusTotals = [0, 0, 0, 0, 0, 0];

  const timeDesc = f.sort === 'time' && f.dir === 'desc';
  const timeAsc = f.sort === 'time' && f.dir === 'asc';
  for (let k = 0; k < db.n; k++) {
    const i = timeDesc ? db.order[db.n - 1 - k] : (timeAsc ? db.order[k] : k);
    if (!matches(i, f, sel, null)) continue;
    matched.push(i);
    const rowBytes = db.byteCount[i] >= 0 ? db.byteCount[i] : 0;
    if (db.byteCount[i] >= 0) { bytesSum += db.byteCount[i]; bytesCount++; }
    const ipStat = byIp.get(db.ipId[i]) || { bytes: 0, requests: 0, uas: new Map() };
    ipStat.bytes += rowBytes;
    ipStat.requests++;
    ipStat.uas.set(db.uaId[i], (ipStat.uas.get(db.uaId[i]) || 0) + rowBytes);
    byIp.set(db.ipId[i], ipStat);
    const countryId = db.countryId[i];
    const countryStat = byCountry.get(countryId) || { bytes: 0, requests: 0, ips: new Map() };
    countryStat.bytes += rowBytes;
    countryStat.requests++;
    countryStat.ips.set(db.ipId[i], (countryStat.ips.get(db.ipId[i]) || 0) + rowBytes);
    byCountry.set(countryId, countryStat);
    const cls = Math.floor(db.status[i] / 100);
    if (cls >= 1 && cls <= 5) statusTotals[cls]++;
  }

  if (!timeDesc && !timeAsc) {
    const sortColumns = { ip: db.ipId, method: db.methodId, status: db.status, bytes: db.byteCount, path: db.pathId, referer: db.refId, ua: db.uaId, country: db.countryId };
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
    country: db.countryCodes[db.countryId[i]],
    countryName: db.dict.country.list[db.countryId[i]],
    method: db.dict.method.list[db.methodId[i]],
    status: db.status[i] || '-',
    bytes: db.byteCount[i] >= 0 ? db.byteCount[i] : '-',
    path: db.dict.path.list[db.pathId[i]],
    referer: db.dict.referer.list[db.refId[i]],
    ua: db.dict.ua.list[db.uaId[i]],
    raw: rawLine(i),
  }));

  const facets = {};
  for (const field of ['ip', 'method', 'status', 'statusClass', 'path', 'referer', 'ua', 'country']) {
    facets[field] = facetValues(field, f, sel);
  }

  return {
    total: matched.length,
    facets,
    rows,
    bandwidth: bandwidthOf(byIp),
    countryBandwidth: countryBandwidthOf(byCountry),
    stats: { bytesSum, bytesAvg: bytesCount ? Math.round(bytesSum / bytesCount) : 0, bytesCount, statusTotals },
    elapsedMs: Math.round(performance.now() - started),
  };
}

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'init') {
    init(msg.files, msg.name, msg.job).catch((error) => {
      self.postMessage({ type: 'error', message: error.message, job: msg.job });
    });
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
