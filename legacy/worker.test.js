'use strict';

// Runs worker.js in Node with a minimal `self` shim to check multi-file parsing and country lookup.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const messages = [];
const mmdbFile = fs.readFileSync(path.join(__dirname, 'GeoLite2-Country.mmdb'));
const mmdbBuffer = mmdbFile.buffer.slice(mmdbFile.byteOffset, mmdbFile.byteOffset + mmdbFile.byteLength);
global.self = { postMessage: (message) => messages.push(message) };
global.fetch = async () => ({ ok: true, arrayBuffer: async () => mmdbBuffer });
vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'mmdb.js'), 'utf8'), { filename: 'mmdb.js' });
vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'worker.js'), 'utf8'), { filename: 'worker.js' });

const lineWith = (day, ip, status, target, bytes, ua) =>
  `${ip} - - [${String(day).padStart(2, '0')}/Nov/2026:00:00:47 -0800] "GET ${target} HTTP/1.1" ${status} ${bytes} "-" "${ua}"`;
const line = (day, ip, status, target) => lineWith(day, ip, status, target, 100, 'UA');

function payload(name, text) {
  const source = Buffer.from(text);
  const bytes = new Uint8Array(source.length);
  bytes.set(source);
  return { name, size: source.length, buffer: bytes.buffer };
}

async function init(files) {
  messages.length = 0;
  const name = files.length === 1 ? files[0].name : `${files[0].name} + ${files.length - 1} more`;
  self.onmessage({ data: { type: 'init', files, name, job: 1 } });
  for (let i = 0; i < 1000; i++) {
    if (messages.some((message) => message.type === 'ready' || message.type === 'error')) break;
    await new Promise((resolve) => setImmediate(resolve));
  }
  const ready = messages.find((message) => message.type === 'ready');
  assert.ok(ready, `worker must report ready: ${JSON.stringify(messages.filter((m) => m.type === 'error'))}`);
  return ready.meta;
}

function query(params) {
  messages.length = 0;
  self.onmessage({ data: { type: 'query', id: 1, params } });
  const response = messages.find((message) => message.type === 'queryResult');
  assert.ok(response && !response.error, `query failed: ${response && response.error}`);
  return response.result;
}

const rawLines = () => query({ sort: 'time', dir: 'asc', limit: 200 }).rows.map((row) => row.raw);
const first = `${line(1, '1.1.1.1', 200, '/a')}\n${line(2, '2.2.2.2', 404, '/b')}\n`;
const second = `${line(3, '3.3.3.3', 500, '/c')}\r\n${line(4, '4.4.4.4', 301, '/d')}`;

async function main() {
  const meta = await init([payload('a.log', first), payload('b.log', second)]);
  assert.strictEqual(meta.fileCount, 2);
  assert.strictEqual(meta.totalLines, 4);
  assert.strictEqual(meta.size, Buffer.byteLength(first) + Buffer.byteLength(second));
  assert.strictEqual(meta.parseErrors, 0);
  assert.strictEqual(meta.distinct.ip, 4);
  assert.strictEqual(meta.minTime, Date.UTC(2026, 10, 1, 8, 0, 47));
  assert.strictEqual(meta.maxTime, Date.UTC(2026, 10, 4, 8, 0, 47));
  assert.deepStrictEqual(rawLines(), [
    line(1, '1.1.1.1', 200, '/a'), line(2, '2.2.2.2', 404, '/b'),
    line(3, '3.3.3.3', 500, '/c'), line(4, '4.4.4.4', 301, '/d'),
  ]);

  const statuses = query({ statusClass: [5], limit: 200 });
  assert.strictEqual(statuses.total, 1);
  assert.strictEqual(statuses.rows[0].ip, '3.3.3.3');

  const byStatus = query({ status: ['500'], limit: 200 });
  assert.strictEqual(byStatus.total, 1);
  assert.strictEqual(byStatus.rows[0].ip, '3.3.3.3');
  assert.deepStrictEqual(byStatus.facets.ip.values.map((value) => value.value), ['3.3.3.3']);

  assert.strictEqual((await init([payload('empty.log', ''), payload('b.log', second)])).totalLines, 2);
  assert.deepStrictEqual(rawLines(), [line(3, '3.3.3.3', 500, '/c'), line(4, '4.4.4.4', 301, '/d')]);

  assert.strictEqual((await init([payload('one.log', first)])).fileCount, 1);
  assert.deepStrictEqual(rawLines(), [line(1, '1.1.1.1', 200, '/a'), line(2, '2.2.2.2', 404, '/b')]);

  const broken = await init([payload('a.log', `garbage\n${line(1, '1.1.1.1', 200, '/a')}\n`), payload('b.log', second)]);
  assert.strictEqual(broken.parseErrors, 1);
  assert.strictEqual(broken.totalLines, 4);
  assert.deepStrictEqual(rawLines(), [
    line(1, '1.1.1.1', 200, '/a'), line(3, '3.3.3.3', 500, '/c'), line(4, '4.4.4.4', 301, '/d'),
  ]);

  // Bandwidth aggregation follows all matched rows, not just the current page.
  const bwLog = [
    lineWith(1, '1.1.1.1', 200, '/a', 800, 'UA-A'),
    lineWith(2, '1.1.1.1', 200, '/b', 800, 'UA-A'),
    lineWith(3, '1.1.1.1', 404, '/c', 100, 'UA-B'),
    lineWith(4, '2.2.2.2', 500, '/d', 1000, 'UA-X'),
    lineWith(5, '3.3.3.3', 200, '/e', 1600, 'UA-Y'),
  ].join('\n') + '\n';
  await init([payload('bandwidth.log', bwLog)]);

  const bw = query({ limit: 1 }).bandwidth;
  assert.strictEqual(bw.totalBytes, 4300);
  // 1700 summed over three rows outranks a single 1600-byte request.
  assert.deepStrictEqual(bw.leaders.map((l) => l.ip), ['1.1.1.1', '3.3.3.3', '2.2.2.2']);
  assert.deepStrictEqual(bw.leaders.map((l) => l.bytes), [1700, 1600, 1000]);
  // UA bytes aggregate across rows and sort by bytes: UA-A (800 + 800) beats UA-B (100).
  assert.deepStrictEqual(bw.leaders[0].uas, [
    { ua: 'UA-A', bytes: 1600 },
    { ua: 'UA-B', bytes: 100 },
  ]);
  assert.strictEqual(bw.leaders[0].requests, 3);
  assert.strictEqual(bw.leaders[0].share, 1700 / 4300);
  assert.strictEqual(bw.leaders[1].share, 1600 / 4300);

  const bw500 = query({ status: ['500'] }).bandwidth;
  assert.strictEqual(bw500.totalBytes, 1000);
  assert.strictEqual(bw500.leaders.length, 1);
  assert.strictEqual(bw500.leaders[0].ip, '2.2.2.2');
  assert.strictEqual(bw500.leaders[0].share, 1);

  const bwNone = query({ status: ['999'] }).bandwidth;
  assert.deepStrictEqual(bwNone, { totalBytes: 0, leaders: [] });

  await init([payload('tie.log', `${lineWith(1, '2.2.2.2', 200, '/a', 500, 'UA-A')}\n${lineWith(2, '1.1.1.1', 200, '/b', 500, 'UA-B')}\n`)]);
  assert.deepStrictEqual(query({}).bandwidth.leaders.map((l) => l.ip), ['1.1.1.1', '2.2.2.2']);

  // Country lookup uses the local database, including the registered_country fallback.
  const countryLog = [
    lineWith(1, '8.8.8.8', 200, '/a', 100, 'UA-A'),
    lineWith(2, '8.8.8.8', 404, '/b', 200, 'UA-A'),
    lineWith(3, '1.1.1.1', 200, '/c', 300, 'UA-B'),
    lineWith(4, '104.22.182.85', 500, '/d', 400, 'UA-C'),
  ].join('\n') + '\n';
  const countryMeta = await init([payload('countries.log', countryLog)]);
  assert.strictEqual(countryMeta.countryAvailable, true);
  assert.strictEqual(countryMeta.distinct.country, 3);

  const countryRows = query({ sort: 'time', dir: 'asc', limit: 200 }).rows;
  assert.deepStrictEqual(countryRows.map((row) => row.country), ['US', 'US', 'AU', 'BR']);
  assert.deepStrictEqual(countryRows.map((row) => row.countryName), [
    'United States', 'United States', 'Australia', 'Brazil',
  ]);

  const countryFacet = query({}).facets.country;
  assert.deepStrictEqual(countryFacet.values.map((v) => [v.value, v.count]), [
    ['United States', 2], ['Australia', 1], ['Brazil', 1],
  ]);

  const australia = query({ country: ['Australia'] });
  assert.strictEqual(australia.total, 1);
  assert.strictEqual(australia.rows[0].ip, '1.1.1.1');
  assert.deepStrictEqual(australia.facets.status.values.map((v) => v.value), ['200']);

  const okCountries = query({ status: ['200'] }).facets.country.values;
  assert.deepStrictEqual(okCountries.map((v) => [v.value, v.count]), [
    ['Australia', 1], ['United States', 1],
  ]);

  assert.strictEqual(query({ q: 'brazil' }).total, 1);
  assert.strictEqual(query({ q: 'united states' }).total, 2);
  assert.deepStrictEqual(query({ sort: 'country', dir: 'asc', limit: 200 }).rows.map((r) => r.country), [
    'US', 'US', 'AU', 'BR',
  ]);

  const bwWithCountries = query({}).bandwidth.leaders;
  assert.deepStrictEqual(bwWithCountries.map((l) => [l.ip, l.country, l.countryName]), [
    ['104.22.182.85', 'BR', 'Brazil'],
    ['1.1.1.1', 'AU', 'Australia'],
    ['8.8.8.8', 'US', 'United States'],
  ]);

  // Both ranking panels stop at five entries and follow the active filters.
  const sixLog = [
    lineWith(1, '8.8.8.8', 200, '/a', 600, 'UA-A'),
    lineWith(2, '1.1.1.1', 200, '/b', 500, 'UA-B'),
    lineWith(3, '114.114.114.114', 200, '/c', 400, 'UA-C'),
    lineWith(4, '77.88.8.8', 200, '/d', 300, 'UA-D'),
    lineWith(5, '168.126.63.1', 200, '/e', 200, 'UA-E'),
    lineWith(6, '202.14.67.4', 200, '/f', 100, 'UA-F'),
  ].join('\n') + '\n';
  await init([payload('six.log', sixLog)]);

  const ipTop = query({}).bandwidth;
  assert.strictEqual(ipTop.leaders.length, 5);
  assert.deepStrictEqual(ipTop.leaders.map((l) => l.bytes), [600, 500, 400, 300, 200]);

  const countryTop = query({}).countryBandwidth;
  assert.strictEqual(countryTop.totalBytes, 2100);
  assert.deepStrictEqual(countryTop.leaders.map((l) => [l.countryName, l.bytes, l.requests, l.share]), [
    ['United States', 600, 1, 600 / 2100],
    ['Australia', 500, 1, 500 / 2100],
    ['China', 400, 1, 400 / 2100],
    ['Russia', 300, 1, 300 / 2100],
    ['South Korea', 200, 1, 200 / 2100],
  ]);
  assert.deepStrictEqual(countryTop.leaders[0].ips, [{ ip: '8.8.8.8', bytes: 600 }]);

  const onlyChina = query({ country: ['China'] }).countryBandwidth;
  assert.strictEqual(onlyChina.totalBytes, 400);
  assert.deepStrictEqual(onlyChina.leaders.map((l) => [l.countryName, l.share]), [['China', 1]]);

  console.log('Country bandwidth tests passed.');
  console.log('Country lookup tests passed.');
  console.log('Bandwidth aggregation tests passed.');
  console.log('Multi-file worker tests passed.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
