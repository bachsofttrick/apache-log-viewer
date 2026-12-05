'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const JS = path.join(ROOT, 'static/js');
const encoder = new TextEncoder();

const model = require(path.join(JS, 'model.js'));
const parser = require(path.join(JS, 'parser.js'));
require(path.join(JS, 'mmdb.js'));
const { planParseChunks, mergeParseShards } = require(path.join(JS, 'parallel-parse.js'));

function input(name, text) {
  return { name, bytes: encoder.encode(text) };
}

function line(day, ip, status, target) {
  return `${ip} - - [${String(day).padStart(2, '0')}/Nov/2026:00:00 -0800] "GET ${target} HTTP/1.1" ${status} 100 "-" "UA"`;
}

function noLookup() {
  return { lookup: () => null };
}

function fakeLookup() {
  return {
    lookup: (ip) => {
      if (ip === '1.1.1.1') return { name: 'United States', code: 'US' };
      if (ip === '2.2.2.2') return { name: 'Australia', code: 'AU' };
      return null;
    },
  };
}

function parallelParse(inputs, count, lookup) {
  const views = inputs.map((entry) => entry.bytes);
  const chunks = planParseChunks(views, count);
  const partials = chunks.map((chunk) => parser.parseShard(chunk.segments.map((segment) => ({
    file: segment.file,
    start: segment.start,
    bytes: views[segment.file].subarray(segment.start, segment.end),
  }))));
  return mergeParseShards(structuredClone(partials), {
    files: views,
    fileNames: inputs.map((entry) => entry.name),
    countryInfo: lookup || noLookup(),
  });
}

function fixtures() {
  const first = `garbage\n${line(1, '1.1.1.1', '200', '/a')}\n${line(2, '2.2.2.2', '404', '/b')}\n`;
  const second = `${line(3, '1.1.1.1', '500', '/c')}\r\n${line(4, '3.3.3.3', '301', '/d')}`;
  return [
    [input('a.log', first), input('b.log', second)],
  ];
}

test('UMD exports are reachable through the AL global', () => {
  assert.equal(typeof globalThis.AL.planParseChunks, 'function');
  assert.equal(typeof globalThis.AL.mergeParseShards, 'function');
  assert.equal(globalThis.AL.planParseChunks, planParseChunks);
  assert.equal(typeof globalThis.AL.parseShard, 'function');
});

test('chunk plan covers every byte exactly once at newline boundaries', () => {
  const views = fixtures()[0].map((entry) => entry.bytes);
  for (let count = 1; count <= 8; count++) {
    const chunks = planParseChunks(views, count);
    assert.ok(chunks.length >= 1);
    for (let file = 0; file < views.length; file++) {
      const covered = new Uint8Array(views[file].length);
      for (const chunk of chunks) {
        for (const segment of chunk.segments) {
          if (segment.file !== file) continue;
          assert.ok(segment.start <= segment.end);
          if (segment.start > 0) assert.equal(views[file][segment.start - 1], 10);
          if (segment.end < views[file].length) assert.equal(views[file][segment.end - 1], 10);
          for (let i = segment.start; i < segment.end; i++) {
            assert.equal(covered[i], 0, `byte ${i} covered twice with ${count} workers`);
            covered[i] = 1;
          }
        }
      }
      assert.ok(covered.every((value) => value === 1), `gap with ${count} workers`);
    }
  }
});

test('chunk plan handles empty input and uneven files', () => {
  assert.deepEqual(planParseChunks([], 4), []);
  assert.deepEqual(planParseChunks([new Uint8Array(0)], 4), []);
  const views = [new Uint8Array(0), encoder.encode('a\nb\n'), encoder.encode('c')];
  const chunks = planParseChunks(views, 3);
  assert.ok(chunks.length >= 1);
  const all = chunks.flatMap((chunk) => chunk.segments.map((segment) => segment.file));
  assert.ok(all.includes(1));
  assert.ok(all.includes(2));
});

test('one to eight shards match the serial parser byte for byte', () => {
  const inputs = fixtures()[0];
  const expected = parser.parseFiles(inputs, noLookup());
  for (let count = 1; count <= 8; count++) {
    const actual = parallelParse(inputs, count, noLookup());
    assert.deepStrictEqual(actual, expected, `${count} shards`);
  }
});

test('country enrichment matches the serial parser', () => {
  const inputs = fixtures()[0];
  const expected = parser.parseFiles(inputs, fakeLookup());
  for (let count = 1; count <= 6; count++) {
    const actual = parallelParse(inputs, count, fakeLookup());
    assert.deepStrictEqual(actual, expected, `${count} shards`);
  }
  assert.equal(model.buildMeta(parallelParse(inputs, 4, fakeLookup()), {
    name: 'a.log + 1 more', size: 1, fileCount: 2, elapsedMs: 0, countryAvailable: true,
  }).distinct.country, 2);
});

test('a single very long line and empty lines stay in one piece', () => {
  const longTarget = '/' + 'x'.repeat(20000);
  const text = `\n${line(1, '1.1.1.1', '200', longTarget)}\n${line(2, '2.2.2.2', '200', '/short')}\n`;
  const inputs = [input('long.log', text)];
  const expected = parser.parseFiles(inputs, noLookup());
  assert.deepStrictEqual(parallelParse(inputs, 5, noLookup()), expected);
});

test('real sample with MMDB matches the serial parser and meta', () => {
  const sample = '/tmp/opencode/sample_access_log.txt';
  const mmdbPath = path.join(ROOT, 'db/GeoLite2-Country.mmdb');
  if (!fs.existsSync(sample) || !fs.existsSync(mmdbPath)) return;
  const countryInfo = globalThis.AL.openMmdb(fs.readFileSync(mmdbPath));
  assert.equal(countryInfo.available, true);
  const raw = fs.readFileSync(sample);
  const bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  const inputs = [{ name: 'access_log', bytes }];
  const expected = parser.parseFiles(inputs, countryInfo);
  for (const count of [1, 3, 6]) {
    assert.deepStrictEqual(parallelParse(inputs, count, countryInfo), expected, `${count} shards`);
  }
  const data = parallelParse(inputs, 6, countryInfo);
  const options = { name: 'access_log', size: bytes.length, fileCount: 1, elapsedMs: 0, countryAvailable: true };
  assert.deepStrictEqual(model.buildMeta(data, options), model.buildMeta(expected, options));
});
