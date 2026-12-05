'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');

const model = require('../../static/js/model.js');
const parser = require('../../static/js/parser.js');

const { parseFiles, parseLine, parseTime, splitRequest } = parser;
const encoder = new TextEncoder();

function input(name, text) {
  return { name, bytes: encoder.encode(text) };
}

function line(day, ip, status, target) {
  return `${ip} - - [${String(day).padStart(2, '0')}/Nov/2026:00:00:47 -0800] "GET ${target} HTTP/1.1" ${status} 100 "-" "UA"`;
}

function noLookup() {
  return { lookup: () => null };
}

test('UMD exports are reachable through the AL global', () => {
  const expected = [
    'createDictionary', 'idFor', 'createLogData', 'finishLogData',
    'rawLine', 'formatTime', 'buildMeta', 'parseFiles',
  ];
  for (const name of expected) assert.equal(typeof globalThis.AL[name], 'function');
  assert.equal(globalThis.AL.UNKNOWN_COUNTRY, 'Unknown');
  assert.equal(globalThis.AL.parseFiles, parser.parseFiles);
});

test('dictionary interns values and keeps lowercase copies', () => {
  const dict = model.createDictionary();
  assert.equal(model.idFor(dict, 'MiXeD'), 0);
  assert.equal(model.idFor(dict, 'plain'), 1);
  assert.equal(model.idFor(dict, 'MiXeD'), 0);
  assert.deepEqual(dict.values, ['MiXeD', 'plain']);
  assert.deepEqual(dict.lower, ['mixed', 'plain']);
  assert.equal(dict.map.plain, 1);
  assert.equal(Object.keys(dict.map).length, 2);
});

test('parseLine extracts fields and allows trailing text', () => {
  const text = line(1, '1.1.1.1', '200', '/a');
  const expected = {
    ip: '1.1.1.1',
    timeRaw: '01/Nov/2026:00:00:47 -0800',
    request: 'GET /a HTTP/1.1',
    status: '200',
    byteCount: '100',
    referer: '-',
    ua: 'UA',
  };
  assert.deepEqual(parseLine(text), expected);
  assert.deepEqual(parseLine(`${text} trailing`), expected);
  assert.equal(parseLine('1.1.1.1 - -'), null);
});

test('multi-file merge, CRLF, and raw lines follow sorted file order', () => {
  const first = `${line(1, '1.1.1.1', '200', '/a')}\n${line(2, '2.2.2.2', '404', '/b')}\n`;
  const second = `${line(3, '3.3.3.3', '500', '/c')}\r\n${line(4, '4.4.4.4', '301', '/d')}`;
  const data = parseFiles([input('a.log', first), input('b.log', second)], noLookup());

  assert.deepEqual(data.fileNames, ['a.log', 'b.log']);
  assert.equal(data.timeMs.length, 4);
  assert.equal(data.parseErrors, 0);
  assert.equal(data.tzOffsetMin, -480);
  assert.equal(data.minTime, 1793520047000);
  assert.equal(data.maxTime, 1793779247000);
  assert.equal(data.dictIp.values.length, 4);
  assert.deepEqual(Array.from(data.spans.file), [0, 0, 1, 1]);
  assert.deepEqual(
    Array.from({ length: 4 }, (_, row) => model.rawLine(data, row)),
    [
      line(1, '1.1.1.1', '200', '/a'),
      line(2, '2.2.2.2', '404', '/b'),
      line(3, '3.3.3.3', '500', '/c'),
      line(4, '4.4.4.4', '301', '/d'),
    ],
  );
  assert.deepEqual(Array.from(data.order), [0, 1, 2, 3]);
});

test('garbage lines are counted and excluded', () => {
  const text = `garbage\n${line(1, '1.1.1.1', '200', '/a')}\n\n${line(3, '3.3.3.3', '500', '/c')}\n`;
  const data = parseFiles([input('a.log', text)], noLookup());
  assert.equal(data.timeMs.length, 2);
  assert.equal(data.parseErrors, 2);
  assert.deepEqual(data.dictIp.values, ['1.1.1.1', '3.3.3.3']);
  assert.equal(model.rawLine(data, 0), line(1, '1.1.1.1', '200', '/a'));
  assert.equal(model.rawLine(data, 1), line(3, '3.3.3.3', '500', '/c'));
});

test('empty file and missing final newline', () => {
  const empty = parseFiles([input('empty.log', '')], noLookup());
  assert.equal(empty.timeMs.length, 0);
  assert.deepEqual(
    [empty.parseErrors, empty.minTime, empty.maxTime, empty.tzOffsetMin],
    [0, 0, 0, 0],
  );

  const oneLine = line(1, '1.1.1.1', '200', '/a');
  const single = parseFiles([input('a.log', oneLine)], noLookup());
  assert.equal(single.timeMs.length, 1);
  assert.equal(single.parseErrors, 0);

  const twoEmpty = parseFiles(
    [
      input('empty.log', ''),
      input('b.log', `${line(3, '3.3.3.3', '500', '/c')}\r\n${line(4, '4.4.4.4', '301', '/d')}\r\n`),
    ],
    noLookup(),
  );
  assert.equal(twoEmpty.timeMs.length, 2);
  assert.equal(twoEmpty.parseErrors, 0);
});

test('empty referer, status dash, and byte dash', () => {
  const text = '1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] "GET /a HTTP/1.1" - - "" ""\n';
  const data = parseFiles([input('a.log', text)], noLookup());
  assert.equal(data.timeMs.length, 1);
  assert.deepEqual([data.status[0], data.bytes[0]], [0, -1]);
  assert.deepEqual(data.dictReferer.values, ['']);
  assert.deepEqual(data.dictUa.values, ['']);
});

test('method and path split including HTTP suffix and no-space request', () => {
  const text = [
    '1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] "POST /submit HTTP/1.1" 200 1 "-" "UA"',
    '1.1.1.1 - - [02/Nov/2026:00:00:47 -0800] "GET /raw" 200 1 "-" "UA"',
    '1.1.1.1 - - [03/Nov/2026:00:00:47 -0800] "GET /a b  HTTP/2.0" 200 1 "-" "UA"',
    '1.1.1.1 - - [04/Nov/2026:00:00:47 -0800] "OPTIONS * HTTP/1.0" 200 1 "-" "UA"',
  ].join('\n');
  const data = parseFiles([input('a.log', text)], noLookup());
  assert.deepEqual(data.dictMethod.values, ['POST', 'GET', 'OPTIONS']);
  assert.deepEqual(data.dictPath.values, ['/submit', '/raw', '/a b', '*']);
  assert.equal(data.dictIp.values.length, 1);
  assert.deepEqual(splitRequest('GET /raw'), ['GET', '/raw']);
  assert.deepEqual(splitRequest('GET /a  HTTP/1.1'), ['GET', '/a']);
});

test('timezone conversion, invalid time, and first-valid-line offset', () => {
  const text = [
    '1.1.1.1 - - [01/Jan/2020:00:30:00 +0530] "GET /a HTTP/1.1" 200 1 "-" "UA"',
    '2.2.2.2 - - [29/Nov/2026:00:00:47 -0800] "GET /b HTTP/1.1" 200 1 "-" "UA"',
    '3.3.3.3 - - [bogus/time] "GET /c HTTP/1.1" 200 1 "-" "UA"',
  ].join('\n');
  const data = parseFiles([input('a.log', text)], noLookup());
  assert.equal(data.tzOffsetMin, 330);
  assert.deepEqual(Array.from(data.timeMs), [1577818800000, 1795939247000, 0]);
  assert.equal(data.minTime, 0);
  assert.equal(data.maxTime, 1795939247000);
  assert.equal(data.parseErrors, 0);
  assert.deepEqual(parseTime('29/Nov/2026:00:00:47 -0800'), [1795939247000, -480]);
});

test('invalid status or byte count is not a row', () => {
  const text = [
    '1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] "GET /a HTTP/1.1" 2000 1 "-" "UA"',
    '1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] "GET /a HTTP/1.1" 200 x "-" "UA"',
    '1.1.1.1 - - [01/Nov/2026:00:00:47 -0800] "GET /a HTTP/1.1" 200 12 "-" "UA" trailing',
  ].join('\n');
  const data = parseFiles([input('a.log', text)], noLookup());
  assert.equal(data.timeMs.length, 1);
  assert.deepEqual(Array.from(data.bytes), [12]);
  assert.equal(data.parseErrors, 2);
});

test('order is stable for equal timestamps', () => {
  const text = [
    line(1, '3.3.3.3', '200', '/a'),
    line(1, '2.2.2.2', '200', '/b'),
    line(1, '1.1.1.1', '200', '/c'),
  ].join('\n');
  const data = parseFiles([input('a.log', text)], noLookup());
  assert.deepEqual(Array.from(data.order), [0, 1, 2]);
});

test('country enrichment does one lookup per distinct IP', () => {
  const first = `${line(1, '1.1.1.1', '200', '/a')}\n${line(2, '2.2.2.2', '200', '/b')}\n`;
  const second = `${line(3, '3.3.3.3', '200', '/a')}\n${line(4, '1.1.1.1', '200', '/a')}`;
  const names = {
    '1.1.1.1': { name: 'Australia', code: 'AU' },
    '2.2.2.2': { name: 'Australia', code: 'wrong-code' },
  };
  let calls = 0;
  const lookup = {
    lookup(ip) {
      calls += 1;
      return names[ip] || null;
    },
  };
  const data = parseFiles([input('a.log', first), input('b.log', second)], lookup);

  assert.equal(calls, 3);
  assert.deepEqual(data.dictCountry.values, ['Unknown', 'Australia']);
  assert.deepEqual(data.countryCodes, ['', 'AU']);
  assert.deepEqual(Array.from(data.countryByIp), [1, 1, 0]);
  assert.deepEqual(Array.from(data.country), [1, 1, 0, 1]);
  assert.equal(
    model.buildMeta(data, { name: '', size: 0, fileCount: 2, elapsedMs: 0, countryAvailable: true })
      .distinct.country,
    1,
  );
});

test('finishLogData converts numeric columns to typed arrays', () => {
  const data = parseFiles([input('a.log', `${line(1, '1.1.1.1', '200', '/a')}\n`)], noLookup());
  assert.ok(data.timeMs instanceof Float64Array);
  assert.ok(data.ip instanceof Uint32Array);
  assert.ok(data.path instanceof Uint32Array);
  assert.ok(data.referer instanceof Uint32Array);
  assert.ok(data.ua instanceof Uint32Array);
  assert.ok(data.method instanceof Uint16Array);
  assert.ok(data.country instanceof Uint16Array);
  assert.ok(data.countryByIp instanceof Uint16Array);
  assert.ok(data.status instanceof Int32Array);
  assert.ok(data.bytes instanceof Float64Array);
  assert.ok(data.order instanceof Uint32Array);
  assert.ok(data.spans.file instanceof Uint32Array);
  assert.ok(data.spans.start instanceof Uint32Array);
  assert.ok(data.spans.end instanceof Uint32Array);
});

test('rawLine decodes lossily and tolerates missing spans', () => {
  const data = model.createLogData();
  data.files.push(Uint8Array.of(0x61, 0xff, 0x7a));
  data.spans.push({ file: 0, start: 0, end: 3 });
  assert.equal(model.rawLine(data, 0), 'a\uFFFDz');
  assert.equal(model.rawLine(data, 99), '');
});

test('formatTime shifts by stored offset without host timezone', () => {
  const data = model.createLogData();
  data.timeMs = [0, 1795939247000, -60000];
  data.tzOffsetMin = -480;
  assert.equal(model.formatTime(data, 0), '-');
  assert.equal(model.formatTime(data, 1), '2026-11-29 00:00:47');
  assert.equal(model.formatTime(data, 2), '1969-12-31 15:59:00');
  assert.equal(model.formatTime(data, 99), '-');

  data.tzOffsetMin = -60;
  assert.equal(model.formatTime(data, 2), '1969-12-31 22:59:00');

  data.tzOffsetMin = 330;
  data.timeMs = [1577818800000];
  assert.equal(model.formatTime(data, 0), '2020-01-01 00:30:00');
});

test('formatTime handles leap day', () => {
  const data = model.createLogData();
  data.timeMs = [1709164800000];
  assert.equal(model.formatTime(data, 0), '2024-02-29 00:00:00');
});

test('buildMeta reports exact keys and distinct counts', () => {
  const data = model.createLogData();
  data.timeMs = [10, 20];
  data.parseErrors = 3;
  data.minTime = 10;
  data.maxTime = 20;
  data.tzOffsetMin = -480;
  model.idFor(data.dictIp, '1.1.1.1');
  model.idFor(data.dictIp, '2.2.2.2');
  model.idFor(data.dictMethod, 'GET');
  model.idFor(data.dictMethod, 'GET');
  model.idFor(data.dictCountry, 'Unknown');
  model.idFor(data.dictCountry, 'United States');

  const meta = model.buildMeta(data, {
    name: 'a.log', size: 123, fileCount: 2, elapsedMs: 7, countryAvailable: true,
  });
  assert.deepEqual(meta, {
    name: 'a.log',
    size: 123,
    file_count: 2,
    total_lines: 2,
    parse_errors: 3,
    min_time: 10,
    max_time: 20,
    tz_offset_min: -480,
    country_available: true,
    distinct: { ip: 2, method: 1, path: 0, referer: 0, ua: 0, country: 1 },
    elapsed_ms: 7,
  });
});

test('buildMeta never underflows country count and passes through countryError', () => {
  const data = model.createLogData();
  const meta = model.buildMeta(data, {
    name: '', size: 0, fileCount: 0, elapsedMs: 0,
    countryAvailable: false, countryError: 'mmdb missing',
  });
  assert.equal(meta.distinct.country, 0);
  assert.equal(meta.country_available, false);
  assert.equal(meta.countryError, 'mmdb missing');
  const withoutError = model.buildMeta(data, { name: '', size: 0, fileCount: 0, elapsedMs: 0 });
  assert.ok(!('countryError' in withoutError));
});
