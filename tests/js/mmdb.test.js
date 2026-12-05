const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { openMmdb } = require('../../static/js/mmdb.js');

const dbPath = path.join(__dirname, '..', '..', 'db', 'GeoLite2-Country.mmdb');
const raw = fs.readFileSync(dbPath);
const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);

test('opens the bundled GeoLite2 Country database', () => {
  const db = openMmdb(buffer);
  assert.equal(db.available, true, db.error);
  assert.equal(db.error, null);
  assert.equal(typeof db.lookup, 'function');
});

test('resolves well-known IPs to country names and codes', () => {
  const { lookup } = openMmdb(buffer);
  assert.deepEqual(lookup('8.8.8.8'), { name: 'United States', code: 'US' });
  assert.deepEqual(lookup('1.1.1.1'), { name: 'Australia', code: 'AU' });
});

test('resolves addresses from the bundled access log', () => {
  const { lookup } = openMmdb(buffer);
  assert.equal(lookup('104.22.182.85').code, 'BR');
  assert.equal(typeof lookup('104.22.182.85').name, 'string');
  for (const ip of ['172.69.138.152', '104.22.24.215', '172.71.124.135', '162.158.170.159']) {
    const result = lookup(ip);
    assert.notEqual(result, null, ip);
    assert.equal(typeof result.name, 'string', ip);
    assert.ok(result.name.length > 0, ip);
    assert.equal(typeof result.code, 'string', ip);
  }
});

test('returns null for invalid addresses without throwing', () => {
  const { lookup } = openMmdb(buffer);
  for (const input of ['garbage', '999.1.1.1', '1.2.3', '1.2.3.4.5', ':::', '2001:db8::1::2', '', null, 42]) {
    assert.equal(lookup(input), null, String(input));
  }
  assert.deepEqual(lookup('::ffff:8.8.8.8'), { name: 'United States', code: 'US' });
});

test('reports an error for a corrupt buffer and keeps lookup safe', () => {
  const broken = openMmdb(new ArrayBuffer(64));
  assert.equal(broken.available, false);
  assert.ok(broken.error.length > 0);
  assert.equal(broken.lookup('8.8.8.8'), null);

  const missing = openMmdb(null);
  assert.equal(missing.available, false);
  assert.equal(missing.lookup('8.8.8.8'), null);
});

function buildIpv4Database(recordSize) {
  const marker = Buffer.concat([Buffer.from([0xab, 0xcd, 0xef]), Buffer.from('MaxMind.com')]);
  const str = (text) => Buffer.concat([Buffer.from([0x40 | text.length]), Buffer.from(text)]);
  const map = (entries) => Buffer.concat([
    Buffer.from([0xe0 | entries.length]),
    ...entries.map(([key, value]) => Buffer.concat([str(key), value])),
  ]);
  const uint8 = (value) => Buffer.from([0xa1, value]);
  const data = map([['country', map([
    ['names', map([['en', str('Testland')]])],
    ['iso_code', str('TL')],
  ])]]);
  const metadata = Buffer.concat([marker, map([
    ['node_count', uint8(2)],
    ['record_size', uint8(recordSize)],
    ['ip_version', uint8(4)],
  ])]);
  const tree = Buffer.alloc(2 * (recordSize / 4));
  function put(node, index, value) {
    if (recordSize === 24) tree.writeUIntBE(value, node * 6 + index * 3, 3);
    else if (recordSize === 32) tree.writeUInt32BE(value, node * 8 + index * 4);
    else if (index === 0) {
      tree[node * 7] = value >>> 20;
      tree[node * 7 + 1] = (value >>> 12) & 255;
      tree[node * 7 + 2] = (value >>> 4) & 255;
      tree[node * 7 + 3] = (value & 15) << 4;
    } else {
      tree[node * 7 + 3] = (value >>> 24) & 15;
      tree[node * 7 + 4] = (value >>> 16) & 255;
      tree[node * 7 + 5] = (value >>> 8) & 255;
      tree[node * 7 + 6] = value & 255;
    }
  }
  put(0, 0, 1);
  put(0, 1, 18);
  put(1, 0, 2);
  put(1, 1, 18);
  const file = Buffer.concat([tree, Buffer.alloc(16), data, metadata]);
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
}

test('supports 24, 28, and 32-bit records in IPv4 databases', () => {
  for (const recordSize of [24, 28, 32]) {
    const db = openMmdb(buildIpv4Database(recordSize));
    assert.equal(db.available, true, db.error);
    assert.equal(db.lookup('0.0.0.0'), null);
    assert.deepEqual(db.lookup('128.0.0.1'), { name: 'Testland', code: 'TL' });
  }
});
