'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const JS = path.join(ROOT, 'static/js');

require(path.join(JS, 'model.js'));
globalThis.AL.formatTime = (data, row) => {
  const time = data.timeMs[row];
  if (!time) return '-';
  const shifted = new Date(time + (data.tzOffsetMin || 0) * 60000);
  return shifted.toISOString().slice(0, 19).replace('T', ' ');
};
globalThis.AL.rawLine = (data, row) => {
  const file = data.spans.file[row];
  const bytes = data.files[file].subarray(data.spans.start[row], data.spans.end[row]);
  return Buffer.from(bytes).toString('utf8');
};
require(path.join(JS, 'parser.js'));
require(path.join(JS, 'mmdb.js'));
const { runQuery } = require(path.join(JS, 'query.js'));
const { queryShard, mergeShards } = require(path.join(JS, 'parallel.js'));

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
  const spans = { file: new Uint32Array(n), start: new Uint32Array(n), end: new Uint32Array(n) };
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
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => timeMs[a] - timeMs[b] || a - b);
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

function focusFixture() {
  const specs = [];
  for (let i = 0; i < 20; i++) {
    specs.push({ ...spec('5.5.5.5', 200, 100, 'UA-1', i), path: `/x${String(i).padStart(2, '0')}` });
  }
  for (let i = 0; i < 30; i++) {
    specs.push({ ...spec('6.6.6.6', 200, 10, 'UA-2', 100 + i), path: `/imglib-${String(i).padStart(2, '0')}` });
  }
  return build(specs);
}

function wideFixture() {
  const specs = [];
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 0; i < 400; i++) {
      specs.push({
        ...spec('7.7.7.7', 200, 10 + i, 'UA-W', pass * 400 + i),
        path: `/w${String(i).padStart(3, '0')}`,
      });
    }
  }
  return build(specs);
}

function parallelResult(data, params, shardCount) {
  const count = shardCount || 4;
  const partials = Array.from({ length: count }, (_, index) => queryShard(data, params, index, count));
  return mergeShards(structuredClone(partials), data, params, 0);
}

function assertSame(data, params, shardCount) {
  const expected = runQuery(data, params);
  const actual = parallelResult(data, params, shardCount);
  delete expected.elapsedMs;
  delete actual.elapsedMs;
  assert.deepStrictEqual(actual, expected);
}

const cases = new Map([
  ['default', {}],
  ['q', { q: 'ua-c' }],
  ['statusClass', { statusClass: [2, 4] }],
  ['sort by bytes ascending', { sort: 'bytes', dir: 'asc' }],
  ['sort by status descending', { sort: 'status', dir: 'desc', limit: 3 }],
  ['sort by time ascending', { sort: 'time', dir: 'asc', limit: 4 }],
  ['pagination', { offset: 1, limit: 2 }],
  ['offset with limit 200', { offset: 3, limit: 200 }],
  ['facet focus and limit', { facetFocus: 'path', facetQuery: '/b', facetLimits: { path: 30 } }],
  ['country filter', { country: ['United States'] }],
  ['combined filters', { q: 'GET', statusClass: [2], bytesMin: 100, ip: ['2.2.2.2'] }],
  ['empty result', { status: ['999'] }],
]);

for (const [name, params] of cases) {
  test(name, () => assertSame(fixture(), params, 4));
}

test('shard counts one through six agree with serial', () => {
  const data = fixture();
  const params = { sort: 'bytes', dir: 'asc', facetFocus: 'ua', facetQuery: 'UA' };
  for (let count = 1; count <= 6; count++) assertSame(data, params, count);
});

test('absent selected values and empty dataset agree with serial', () => {
  assertSame(fixture(), { ip: ['9.9.9.9'], country: ['ZZ'] }, 3);
  assertSame(build([]), {}, 3);
});

test('wide data agrees with serial for pagination, sorts and one versus six shards', () => {
  const data = wideFixture();
  assertSame(data, { offset: 137, limit: 200 }, 6);
  assertSame(data, { offset: 0, limit: 200, sort: 'bytes', dir: 'asc' }, 6);
  assertSame(data, { sort: 'bytes', dir: 'desc', offset: 100, limit: 200 }, 1);
  assertSame(data, {
    sort: 'bytes', dir: 'asc', offset: 100, limit: 200,
    facetFocus: 'path', facetQuery: 'w1', facetLimits: { path: 40 },
  }, 6);
});

test('focused facet keeps a low-count value outside the unfiltered top N', () => {
  const data = focusFixture();
  const params = { facetFocus: 'path', facetQuery: 'imglib', facetLimits: { path: 5 } };
  const expected = runQuery(data, params);
  const actual = parallelResult(data, params, 6);
  delete expected.elapsedMs;
  delete actual.elapsedMs;
  assert.deepStrictEqual(actual, expected);
  assert.equal(actual.facets.path.distinct, 50);
  assert.equal(actual.facets.path.distinct, expected.facets.path.distinct);
  assert.ok(actual.facets.path.values.some((entry) => entry.value === '/imglib-29'));
  const partial = queryShard(data, params, 0, 6);
  const payload = partial.facetCounts.path;
  assert.equal(payload.floor, 0);
  assert.ok(payload.allKeys.length > payload.top.keys.length);
  assert.ok(payload.top.keys.length > 0);
  assert.ok(!Array.from(payload.top.keys).some((key) => {
    const value = data.dictPath.values[key];
    return String(value).indexOf('imglib') === -1;
  }));
});

test('truncated shard facets fall back to full counts', () => {
  const data = wideFixture();
  const params = { sort: 'bytes', dir: 'desc', limit: 200 };
  const partial = queryShard(data, params, 0, 6);
  assert.equal(partial.facetCounts.path.top.keys.length, 12);
  assert.ok(partial.facetCounts.path.floor > 0);
  assertSame(data, params, 6);
});

test('shard partials use typed arrays and survive structured clone', () => {
  const partial = queryShard(fixture(), {}, 0, 3);
  assert.deepStrictEqual(structuredClone(partial), partial);
  const visit = (value) => {
    if (value instanceof Map || value instanceof Set) throw new Error('unsafe value in partial');
    if (ArrayBuffer.isView(value)) return;
    if (value && typeof value === 'object') for (const key of Object.keys(value)) visit(value[key]);
  };
  visit(partial);
  assert.deepStrictEqual(Object.keys(partial).sort(), [
    'byCountryBytes', 'byCountryIds', 'byCountryRequests', 'byIpBytes', 'byIpIds',
    'byIpRequests', 'bytesCount', 'bytesSum', 'countryDetail', 'countryPairs',
    'facetCounts', 'ipDetail', 'ipPairs', 'matchedTop', 'statusTotals', 'total',
  ]);
  assert.ok(partial.matchedTop instanceof Uint32Array);
  assert.ok(partial.matchedTop.length <= 50);
  assert.ok(partial.byIpIds instanceof Uint32Array);
  assert.ok(partial.byIpBytes instanceof Float64Array);
  assert.ok(partial.byIpRequests instanceof Uint32Array);
  assert.ok(partial.ipPairs.ids instanceof Uint32Array);
  assert.ok(partial.ipPairs.bytes instanceof Float64Array);
  for (const field of ['ip', 'method', 'status', 'statusClass', 'path', 'referer', 'ua', 'country']) {
    const facet = partial.facetCounts[field];
    assert.deepStrictEqual(Object.keys(facet).sort(), ['allCounts', 'allKeys', 'floor', 'top']);
    assert.ok(facet.allKeys instanceof Uint32Array);
    assert.ok(facet.allCounts instanceof Uint32Array);
    assert.ok(facet.top.keys instanceof Uint32Array);
    assert.ok(facet.top.counts instanceof Uint32Array);
  }
});

test('real sample and MMDB match the Rust expected JSON', () => {
  const sample = '/tmp/opencode/sample_access_log.txt';
  const queryDir = '/tmp/opencode/queries';
  const expectedDir = '/tmp/opencode/expected';
  const mmdbPath = path.join(ROOT, 'db/GeoLite2-Country.mmdb');
  if (![sample, queryDir, expectedDir, mmdbPath].every((entry) => fs.existsSync(entry))) return;
  const countryInfo = globalThis.AL.openMmdb(fs.readFileSync(mmdbPath));
  assert.equal(countryInfo.available, true);
  const raw = fs.readFileSync(sample);
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const data = globalThis.AL.parseFiles([{ name: 'access_log', bytes }], countryInfo);
  const names = fs.readdirSync(queryDir).filter((name) => name.endsWith('.json')).sort();
  assert.equal(names.length, 7);
  for (const shardCount of [1, 6]) {
    for (const name of names) {
      const params = JSON.parse(fs.readFileSync(path.join(queryDir, name), 'utf8'));
      const expected = JSON.parse(fs.readFileSync(path.join(expectedDir, name), 'utf8'));
      const actual = parallelResult(data, params, shardCount);
      delete expected.elapsedMs;
      delete actual.elapsedMs;
      assert.deepStrictEqual(actual, expected, `${name} with ${shardCount} shards`);
    }
  }
});
