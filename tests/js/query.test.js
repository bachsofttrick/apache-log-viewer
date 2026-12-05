'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.AL = Object.assign(globalThis.AL || {}, {
  formatTime: (data, row) => {
    const time = data.timeMs[row];
    if (!time) return '-';
    const shifted = new Date(time + (data.tzOffsetMin || 0) * 60000);
    return shifted.toISOString().slice(0, 19).replace('T', ' ');
  },
  rawLine: (data, row) => {
    const file = data.spans.file[row];
    const bytes = data.files[file].subarray(data.spans.start[row], data.spans.end[row]);
    return Buffer.from(bytes).toString('utf8');
  },
});

const { runQuery } = require('../../static/js/query.js');

function dict(values) {
  const map = Object.create(null);
  const lower = [];
  for (let i = 0; i < values.length; i++) {
    map[values[i]] = i;
    lower.push(values[i].toLowerCase());
  }
  return { values: values.slice(), lower, map };
}

function spec(ip, status, bytes, ua, sec) {
  return { ip, method: 'GET', status, bytes, path: '/', referer: '-', ua, country: 'Unknown', code: '', sec };
}

function build(specs) {
  const ips = [];
  const methods = [];
  const paths = [];
  const referers = [];
  const uas = [];
  const countries = ['Unknown'];
  const countryCodes = [''];
  for (const s of specs) {
    if (!ips.includes(s.ip)) ips.push(s.ip);
    if (!methods.includes(s.method)) methods.push(s.method);
    if (!paths.includes(s.path)) paths.push(s.path);
    if (!referers.includes(s.referer)) referers.push(s.referer);
    if (!uas.includes(s.ua)) uas.push(s.ua);
    if (!countries.includes(s.country)) {
      countries.push(s.country);
      countryCodes.push(s.code);
    }
  }
  const ipIds = new Map(ips.map((value, id) => [value, id]));
  const countryIds = new Map(countries.map((value, id) => [value, id]));
  const n = specs.length;
  const countryByIp = new Uint16Array(ips.length);
  const timeMs = new Float64Array(n);
  const ip = new Uint32Array(n);
  const method = new Uint16Array(n);
  const status = new Int32Array(n);
  const bytes = new Float64Array(n);
  const path = new Uint32Array(n);
  const referer = new Uint32Array(n);
  const ua = new Uint32Array(n);
  const country = new Uint16Array(n);
  const spans = {
    file: new Uint32Array(n),
    start: new Uint32Array(n),
    end: new Uint32Array(n),
  };
  const file = [];
  for (let i = 0; i < n; i++) {
    const s = specs[i];
    const ipId = ipIds.get(s.ip);
    countryByIp[ipId] = countryIds.get(s.country);
    timeMs[i] = 1700000000000 + s.sec * 1000;
    ip[i] = ipId;
    method[i] = methods.indexOf(s.method);
    status[i] = s.status;
    bytes[i] = s.bytes;
    path[i] = paths.indexOf(s.path);
    referer[i] = referers.indexOf(s.referer);
    ua[i] = uas.indexOf(s.ua);
    country[i] = countryIds.get(s.country);
    const raw = `raw line ${i}`;
    spans.file[i] = 0;
    spans.start[i] = file.length;
    spans.end[i] = file.length + raw.length;
    for (const ch of raw) file.push(ch.charCodeAt(0));
    file.push(10);
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => timeMs[a] - timeMs[b]);
  return {
    files: [Uint8Array.from(file)],
    fileNames: ['fixture.log'],
    spans,
    timeMs,
    ip,
    method,
    status,
    bytes,
    path,
    referer,
    ua,
    country,
    order: Uint32Array.from(order),
    dictIp: dict(ips),
    dictMethod: dict(methods),
    dictPath: dict(paths),
    dictReferer: dict(referers),
    dictUa: dict(uas),
    dictCountry: dict(countries),
    countryCodes,
    countryByIp,
    tzOffsetMin: -480,
    minTime: n ? Math.min(...timeMs) : 0,
    maxTime: n ? Math.max(...timeMs) : 0,
    parseErrors: 0,
  };
}

function fixture() {
  return build([
    { ...spec('1.1.1.1', 200, 100, 'UA-A', 30), path: '/a', country: 'United States', code: 'US' },
    { ...spec('1.1.1.1', 404, 200, 'UA-B', 10), path: '/b', country: 'United States', code: 'US' },
    { ...spec('2.2.2.2', 500, 300, 'UA-C', 50), path: '/c', country: 'Australia', code: 'AU' },
    spec('3.3.3.3', 301, -1, 'UA-A', 20),
    { ...spec('4.4.4.4', 403, 400, 'UA-X', 40), path: '/e', country: 'Brazil', code: 'BR' },
    { ...spec('2.2.2.2', 200, 500, 'UA-C', 60), path: '/f', country: 'Australia', code: 'AU' },
  ]);
}

function values(facet) {
  return facet.values.map((entry) => [entry.value, entry.count]);
}

function indices(result) {
  return result.rows.map((row) => row.index);
}

test('result has the exact JSON-compatible shape', () => {
  const result = runQuery(fixture(), {});
  assert.deepEqual(Object.keys(result).sort(), [
    'bandwidth', 'countryBandwidth', 'elapsedMs', 'facets', 'rows', 'stats', 'total',
  ]);
  assert.deepEqual(Object.keys(result.facets).sort(), [
    'country', 'ip', 'method', 'path', 'referer', 'status', 'statusClass', 'ua',
  ]);
  assert.deepEqual(Object.keys(result.rows[0]), [
    'index', 'time', 'ip', 'country', 'countryName', 'method', 'status', 'bytes',
    'path', 'referer', 'ua', 'raw',
  ]);
  assert.deepEqual(Object.keys(result.stats), ['bytesSum', 'bytesAvg', 'bytes_count', 'statusTotals']);
  assert.deepEqual(Object.keys(result.bandwidth).sort(), ['leaders', 'totalBytes']);
  assert.deepEqual(Object.keys(result.bandwidth.leaders[0]).sort(), [
    'bytes', 'country', 'countryName', 'ip', 'ips', 'requests', 'share', 'uas',
  ]);
  assert.deepEqual(Object.keys(result.facets.ip.values[0]).sort(), ['count', 'key', 'value']);
  assert.equal(typeof result.elapsedMs, 'number');
});

test('status and statusClass filters', () => {
  const data = fixture();
  const byStatus = runQuery(data, { status: ['500'] });
  assert.equal(byStatus.total, 1);
  assert.deepEqual(indices(byStatus), [2]);
  assert.equal(byStatus.rows[0].ip, '2.2.2.2');
  assert.deepEqual(values(byStatus.facets.ip), [['2.2.2.2', 1]]);

  const byClass = runQuery(data, { statusClass: [5] });
  assert.deepEqual(indices(byClass), indices(byStatus));
  assert.deepEqual(values(byClass.facets.statusClass), [['2', 2], ['4', 2], ['3', 1], ['5', 1]]);

  const mixed = runQuery(data, { statusClass: [2, 4] });
  assert.equal(mixed.total, 4);
  assert.deepEqual(mixed.stats.statusTotals, [0, 0, 2, 0, 2, 0]);

  const zeroClass = runQuery(data, { statusClass: [0] });
  assert.equal(zeroClass.total, 6);
});

test('cross-filter facet counts', () => {
  const data = fixture();
  const byStatus = runQuery(data, { status: ['200'] });
  assert.deepEqual(values(byStatus.facets.ip), [['1.1.1.1', 1], ['2.2.2.2', 1]]);
  assert.deepEqual(values(byStatus.facets.method), [['GET', 2]]);
  assert.deepEqual(values(byStatus.facets.statusClass), [['2', 2]]);

  const byIp = runQuery(data, { ip: ['1.1.1.1'] });
  assert.deepEqual(values(byIp.facets.ip), [
    ['1.1.1.1', 2], ['2.2.2.2', 2], ['3.3.3.3', 1], ['4.4.4.4', 1],
  ]);
  assert.deepEqual(values(byIp.facets.status), [['200', 1], ['404', 1]]);
  assert.equal(byIp.facets.ip.distinct, 4);
});

test('q search lowercases and searches dictionaries and status', () => {
  const data = fixture();
  assert.equal(runQuery(data, { q: 'GET' }).total, 6);
  assert.deepEqual(indices(runQuery(data, { q: 'ua-c' })), [5, 2]);
  assert.deepEqual(indices(runQuery(data, { q: 'brazil' })), [4]);
  assert.deepEqual(indices(runQuery(data, { q: '404' })), [1]);
  assert.deepEqual(indices(runQuery(data, { q: '2.2.2.2' })), [5, 2]);
});

test('date and byte bounds are inclusive', () => {
  const data = fixture();
  const dates = runQuery(data, {
    dateFrom: 1700000000000 + 20000,
    dateTo: 1700000000000 + 40000,
  });
  assert.deepEqual(indices(dates), [4, 0, 3]);

  const sized = runQuery(data, { bytesMin: 200, bytesMax: 400 });
  assert.deepEqual(indices(sized), [2, 4, 1]);

  const missing = runQuery(data, { bytesMin: -1, bytesMax: -1 });
  assert.deepEqual(indices(missing), [3]);
  assert.equal(missing.rows[0].bytes, '-');
});

test('sorting honors time order columns and direction', () => {
  const data = fixture();
  const desc = runQuery(data, {});
  assert.deepEqual(indices(desc), [5, 2, 4, 0, 3, 1]);
  assert.equal(desc.rows[0].raw, 'raw line 5');

  const asc = runQuery(data, { sort: 'time', dir: 'asc' });
  assert.deepEqual(indices(asc), [1, 3, 0, 4, 2, 5]);
  assert.equal(asc.rows[0].time, '2023-11-14 14:13:30');

  assert.deepEqual(indices(runQuery(data, { sort: 'bytes', dir: 'asc' })), [3, 0, 1, 2, 4, 5]);
  assert.deepEqual(indices(runQuery(data, { sort: 'bytes' })), [5, 4, 2, 1, 0, 3]);
  assert.deepEqual(indices(runQuery(data, { sort: 'status', dir: 'asc' })), [0, 5, 3, 4, 1, 2]);
  assert.deepEqual(indices(runQuery(data, { sort: 'status' })), [2, 1, 4, 3, 5, 0]);
});

test('pagination clamps limit and offset', () => {
  const data = fixture();
  assert.equal(runQuery(data, {}).rows.length, 6);
  const page = runQuery(data, { offset: 1, limit: 2 });
  assert.deepEqual(indices(page), [2, 4]);
  assert.equal(page.total, 6);
  assert.equal(runQuery(data, { limit: 500 }).rows.length, 6);
  const pastEnd = runQuery(data, { offset: 100 });
  assert.deepEqual(pastEnd.rows, []);
  assert.equal(pastEnd.total, 6);
});

test('bandwidth ranks all matched rows and uses shares', () => {
  const data = fixture();
  const result = runQuery(data, { limit: 1 });
  const bandwidth = result.bandwidth;
  assert.equal(bandwidth.totalBytes, 1500);
  assert.deepEqual(bandwidth.leaders.map((leader) => leader.ip), [
    '2.2.2.2', '4.4.4.4', '1.1.1.1', '3.3.3.3',
  ]);
  assert.deepEqual(bandwidth.leaders.map((leader) => leader.bytes), [800, 400, 300, 0]);
  assert.equal(bandwidth.leaders[0].requests, 2);
  assert.equal(bandwidth.leaders[0].share, 800 / 1500);
  assert.equal(bandwidth.leaders[3].share, 0);
  assert.equal(bandwidth.leaders[3].requests, 1);
  assert.deepEqual(bandwidth.leaders[0].ips, []);
  assert.deepEqual(bandwidth.leaders[0].uas, [{ ua: 'UA-C', bytes: 800 }]);

  const filtered = runQuery(data, { status: ['500'] });
  assert.equal(filtered.bandwidth.totalBytes, 300);
  assert.equal(filtered.bandwidth.leaders.length, 1);
  assert.equal(filtered.bandwidth.leaders[0].share, 1);

  const six = build([
    spec('1.1.1.1', 200, 100, 'UA-A', 1),
    spec('2.2.2.2', 200, 200, 'UA-A', 2),
    spec('3.3.3.3', 200, 300, 'UA-A', 3),
    spec('4.4.4.4', 200, 400, 'UA-A', 4),
    spec('5.5.5.5', 200, 500, 'UA-A', 5),
    spec('6.6.6.6', 200, 600, 'UA-A', 6),
  ]);
  const top = runQuery(six, {});
  assert.equal(top.bandwidth.leaders.length, 5);
  assert.deepEqual(top.bandwidth.leaders.map((leader) => leader.bytes), [600, 500, 400, 300, 200]);
});

test('country bandwidth skips unknown country', () => {
  const countries = runQuery(fixture(), {}).countryBandwidth;
  assert.equal(countries.totalBytes, 1500);
  assert.deepEqual(countries.leaders.map((leader) => [leader.countryName, leader.bytes, leader.requests]), [
    ['Australia', 800, 2], ['Brazil', 400, 1], ['United States', 300, 2],
  ]);
  assert.equal(countries.leaders[0].country, 'AU');
  assert.equal(countries.leaders[0].share, 800 / 1500);
  assert.deepEqual(countries.leaders[0].uas, []);
  assert.deepEqual(countries.leaders[0].ips, [{ ip: '2.2.2.2', bytes: 800 }]);

  const onlyUnknown = build([spec('9.9.9.9', 200, 123, 'UA-A', 1)]);
  assert.equal(runQuery(onlyUnknown, {}).countryBandwidth.totalBytes, 0);
});

test('empty results keep absent selections and zero stats', () => {
  const data = fixture();
  const result = runQuery(data, { status: ['999'] });
  assert.equal(result.total, 0);
  assert.deepEqual(result.rows, []);
  assert.equal(result.bandwidth.totalBytes, 0);
  assert.deepEqual(result.bandwidth.leaders, []);
  assert.equal(result.countryBandwidth.totalBytes, 0);
  assert.equal(result.stats.bytesSum, 0);
  assert.equal(result.stats.bytesAvg, 0);
  assert.equal(result.stats.bytes_count, 0);
  assert.equal(result.facets.status.distinct, 5);
  assert.deepEqual(values(result.facets.status), [
    ['200', 2], ['301', 1], ['403', 1], ['404', 1], ['500', 1], ['999', 0],
  ]);
  assert.equal(result.facets.status.values.at(-1).key, '999');

  const empty = runQuery(build([]), {});
  assert.equal(empty.total, 0);
  for (const facet of Object.values(empty.facets)) assert.deepEqual(facet.values, []);
});

test('facet top values use highest counts not first keys', () => {
  const paths = Array.from({ length: 15 }, (_, i) => `/p${String(i).padStart(2, '0')}`);
  const specs = [];
  paths.forEach((path, index) => {
    for (let i = 0; i <= index; i++) {
      specs.push({ ...spec('1.1.1.1', 200, 1, 'UA-A', 1), path });
    }
  });
  const result = runQuery(build(specs), {});
  const expected = paths.slice().reverse().slice(0, 12).map((path, rank) => [path, 15 - rank]);
  assert.deepEqual(values(result.facets.path), expected);
  assert.equal(result.facets.path.distinct, 15);
});

test('facet limit expands only the requested facet and never below default', () => {
  const paths = Array.from({ length: 15 }, (_, i) => `/p${String(i).padStart(2, '0')}`);
  const specs = paths.map((path) => ({ ...spec('1.1.1.1', 200, 1, 'UA-A', 1), path }));
  const data = build(specs);
  const result = runQuery(data, { facetLimits: { path: 60 } });
  assert.equal(result.facets.path.values.length, 15);
  assert.equal(result.facets.path.distinct, 15);
  assert.equal(result.facets.ip.values.length, 1);

  const capped = runQuery(data, { facetLimits: { path: 2 } });
  assert.equal(capped.facets.path.values.length, 12);
  const tooLarge = runQuery(data, { facetLimits: { path: 5000 } });
  assert.equal(tooLarge.facets.path.values.length, 15);
});

test('facet ties keep lexicographically smallest values', () => {
  const paths = Array.from({ length: 14 }, (_, i) => `/a${String(i).padStart(2, '0')}`);
  const specs = paths.map((path) => ({ ...spec('1.1.1.1', 200, 1, 'UA-A', 1), path }));
  for (let i = 0; i < 20; i++) {
    specs.push({ ...spec('1.1.1.1', 200, 1, 'UA-A', 1), path: '/zzz' });
  }
  const result = runQuery(build(specs), {});
  const expected = [['/zzz', 20], ...paths.slice(0, 11).map((path) => [path, 1])];
  assert.deepEqual(values(result.facets.path), expected);
});

test('focused facet filters values and appends absent selection', () => {
  const data = fixture();
  const focused = runQuery(data, { facetFocus: 'ua', facetQuery: 'UA-C' });
  assert.deepEqual(values(focused.facets.ua), [['UA-C', 2]]);
  assert.equal(focused.facets.ua.distinct, 4);

  const absent = runQuery(data, { ip: ['9.9.9.9'] });
  assert.deepEqual(values(absent.facets.ip), [
    ['1.1.1.1', 2], ['2.2.2.2', 2], ['3.3.3.3', 1], ['4.4.4.4', 1], ['9.9.9.9', 0],
  ]);
  assert.equal(absent.total, 6);
});

test('stats count non-negative bytes and round half up', () => {
  const stats = runQuery(fixture(), {}).stats;
  assert.equal(stats.bytesSum, 1500);
  assert.equal(stats.bytes_count, 5);
  assert.equal(stats.bytesAvg, 300);
  assert.deepEqual(stats.statusTotals, [0, 0, 2, 1, 2, 1]);

  const halves = build([
    spec('1.1.1.1', 200, 1, 'UA-A', 1),
    spec('1.1.1.1', 200, 2, 'UA-A', 2),
  ]);
  assert.equal(runQuery(halves, {}).stats.bytesAvg, 2);
});
