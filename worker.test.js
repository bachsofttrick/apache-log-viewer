'use strict';

// Runs worker.js in Node with a minimal `self` shim to check multi-file parsing.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const messages = [];
global.self = { postMessage: (message) => messages.push(message) };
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

function init(files) {
  messages.length = 0;
  const name = files.length === 1 ? files[0].name : `${files[0].name} + ${files.length - 1} more`;
  self.onmessage({ data: { type: 'init', files, name, job: 1 } });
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

const meta = init([payload('a.log', first), payload('b.log', second)]);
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

assert.strictEqual(init([payload('empty.log', ''), payload('b.log', second)]).totalLines, 2);
assert.deepStrictEqual(rawLines(), [line(3, '3.3.3.3', 500, '/c'), line(4, '4.4.4.4', 301, '/d')]);

assert.strictEqual(init([payload('one.log', first)]).fileCount, 1);
assert.deepStrictEqual(rawLines(), [line(1, '1.1.1.1', 200, '/a'), line(2, '2.2.2.2', 404, '/b')]);

const broken = init([payload('a.log', `garbage\n${line(1, '1.1.1.1', 200, '/a')}\n`), payload('b.log', second)]);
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
init([payload('bandwidth.log', bwLog)]);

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

init([payload('tie.log', `${lineWith(1, '2.2.2.2', 200, '/a', 500, 'UA-A')}\n${lineWith(2, '1.1.1.1', 200, '/b', 500, 'UA-B')}\n`)]);
assert.deepStrictEqual(query({}).bandwidth.leaders.map((l) => l.ip), ['1.1.1.1', '2.2.2.2']);

console.log('Bandwidth aggregation tests passed.');
console.log('Multi-file worker tests passed.');
