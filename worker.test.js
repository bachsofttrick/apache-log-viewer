'use strict';

// Runs worker.js in Node with a minimal `self` shim to check multi-file parsing.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const messages = [];
global.self = { postMessage: (message) => messages.push(message) };
vm.runInThisContext(fs.readFileSync(path.join(__dirname, 'worker.js'), 'utf8'), { filename: 'worker.js' });

const line = (day, ip, status, target) =>
  `${ip} - - [${String(day).padStart(2, '0')}/Nov/2026:00:00:47 -0800] "GET ${target} HTTP/1.1" ${status} 100 "-" "UA"`;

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

console.log('Multi-file worker tests passed.');
