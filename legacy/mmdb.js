// Minimal MaxMind DB reader for offline IP-to-country lookups.
// Supports the data types and 24/28/32-bit tree records used by GeoLite2 Country.
(() => {
'use strict';

const MMDB_MARKER = [0xab, 0xcd, 0xef, 0x4d, 0x61, 0x78, 0x4d, 0x69, 0x6e, 0x64, 0x2e, 0x63, 0x6f, 0x6d];
const MMDB_POINTER_OFFSET = [0, 2048, 526336, 0];
const MMDB_MAX_VALUES = 65536;
const MMDB_MAX_DEPTH = 512;
const MMDB_MAX_PAYLOAD = 2 * 1024 * 1024;
const decoder = new TextDecoder('utf-8');

function mmdbUInt(bytes, offset, length) {
  let value = 0;
  for (let i = 0; i < length; i++) value = value * 256 + bytes[offset + i];
  return value;
}

function mmdbMetadataStart(bytes) {
  for (let i = bytes.length - MMDB_MARKER.length; i >= 0; i--) {
    let found = true;
    for (let j = 0; j < MMDB_MARKER.length; j++) {
      if (bytes[i + j] !== MMDB_MARKER[j]) { found = false; break; }
    }
    if (found) return i + MMDB_MARKER.length;
  }
  throw new Error('MaxMind DB metadata not found');
}

function mmdbPointer(bytes, ctrl, offset, base) {
  const size = (ctrl >> 3) & 3;
  let packed;
  if (size === 0) packed = ((ctrl & 7) << 8) | bytes[offset];
  else if (size === 1) packed = ((ctrl & 7) << 16) | mmdbUInt(bytes, offset, 2);
  else if (size === 2) packed = ((ctrl & 7) << 24) | mmdbUInt(bytes, offset, 3);
  else packed = mmdbUInt(bytes, offset, 4);
  return { offset: offset + size + 1, value: base + MMDB_POINTER_OFFSET[size] + packed };
}

function mmdbDecode(bytes, offset, base) {
  return mmdbValue(bytes, offset, base, { values: 0, payload: 0 }, 0, true).value;
}

function mmdbValue(bytes, offset, base, budget, depth, count) {
  if (count && ++budget.values > MMDB_MAX_VALUES) throw new Error('MaxMind DB value limit exceeded');
  if (depth > MMDB_MAX_DEPTH) throw new Error('MaxMind DB nesting limit exceeded');

  const ctrl = bytes[offset++];
  let type = ctrl >> 5;

  if (type === 1) {
    const pointer = mmdbPointer(bytes, ctrl, offset, base);
    if ((bytes[pointer.value] >> 5) === 1) throw new Error('MaxMind DB pointer to pointer');
    const target = mmdbValue(bytes, pointer.value, base, budget, depth + 1, false);
    return { value: target.value, offset: pointer.offset };
  }
  if (type === 0) {
    type = bytes[offset++] + 7;
    if (type < 8) throw new Error('Invalid MaxMind DB extended type');
  }

  const rawSize = ctrl & 31;
  let size = rawSize;
  if (rawSize === 29) { size = 29 + bytes[offset]; offset++; }
  else if (rawSize === 30) { size = 285 + mmdbUInt(bytes, offset, 2); offset += 2; }
  else if (rawSize === 31) { size = 65821 + mmdbUInt(bytes, offset, 3); offset += 3; }

  switch (type) {
    case 2: {
      budget.payload += size;
      if (budget.payload > MMDB_MAX_PAYLOAD) throw new Error('MaxMind DB payload limit exceeded');
      return { value: decoder.decode(bytes.subarray(offset, offset + size)), offset: offset + size };
    }
    case 7:
    case 11: {
      if (size > MMDB_MAX_VALUES - budget.values) throw new Error('MaxMind DB value limit exceeded');
      const out = type === 7 ? {} : [];
      for (let i = 0; i < size; i++) {
        const key = mmdbValue(bytes, offset, base, budget, depth + 1, true);
        const value = type === 7
          ? mmdbValue(bytes, key.offset, base, budget, depth + 1, true)
          : key;
        if (type === 7) out[key.value] = value.value;
        else out.push(key.value);
        offset = value.offset;
      }
      return { value: out, offset };
    }
    case 5:
    case 6:
    case 9:
    case 10:
    case 8: {
      let value = mmdbUInt(bytes, offset, size);
      if (type === 8 && size === 4 && value >= 0x80000000) value -= 0x100000000;
      return { value, offset: offset + size };
    }
    case 3: {
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 8);
      return { value: view.getFloat64(0), offset: offset + 8 };
    }
    case 15: {
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
      return { value: view.getFloat32(0), offset: offset + 4 };
    }
    case 14:
      return { value: size !== 0, offset };
    case 4: {
      budget.payload += size;
      if (budget.payload > MMDB_MAX_PAYLOAD) throw new Error('MaxMind DB payload limit exceeded');
      return { value: bytes.subarray(offset, offset + size), offset: offset + size };
    }
    default:
      return { value: null, offset: offset + size };
  }
}

function mmdbParseIp(value) {
  const host = String(value).split('%')[0];
  if (host.indexOf(':') === -1) {
    const parts = host.split('.');
    if (parts.length !== 4) return null;
    const out = new Uint8Array(4);
    for (let i = 0; i < 4; i++) {
      if (!/^\d+$/.test(parts[i]) || Number(parts[i]) > 255) return null;
      out[i] = Number(parts[i]);
    }
    return out;
  }

  const text = host.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (match, a, b, c, d) =>
    `${(Number(a) << 8 | Number(b)).toString(16)}:${(Number(c) << 8 | Number(d)).toString(16)}`);
  const sides = text.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides[1] ? sides[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (sides.length === 1 && missing !== 0)) return null;
  const groups = [...left, ...new Array(missing).fill('0'), ...right];
  const out = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    const n = Number.parseInt(groups[i], 16);
    if (!Number.isFinite(n) || n > 0xffff || n < 0) return null;
    out[i * 2] = n >> 8;
    out[i * 2 + 1] = n & 255;
  }
  return out;
}

class MMDBReader {
  constructor(buffer) {
    const bytes = new Uint8Array(buffer);
    const metaStart = mmdbMetadataStart(bytes);
    this.bytes = bytes;
    this.metadata = mmdbDecode(bytes, metaStart, metaStart);
    this.nodeCount = this.metadata.node_count;
    this.recordSize = this.metadata.record_size;
    if ([24, 28, 32].indexOf(this.recordSize) === -1) throw new Error('Unsupported MaxMind DB record size');
    this.nodeByteSize = this.recordSize / 4;
    this.treeSize = this.nodeCount * this.nodeByteSize;
    this.dataBase = this.treeSize + 16;
    this.ipv4Start = this.findIpv4Start();
  }

  readNode(offset, right) {
    const bytes = this.bytes;
    if (this.recordSize === 24) return mmdbUInt(bytes, offset + (right ? 3 : 0), 3);
    if (this.recordSize === 28) {
      return right
        ? ((bytes[offset + 3] & 15) << 24) | mmdbUInt(bytes, offset + 4, 3)
        : ((bytes[offset + 3] & 240) << 20) | mmdbUInt(bytes, offset, 3);
    }
    return mmdbUInt(bytes, offset + (right ? 4 : 0), 4);
  }

  findIpv4Start() {
    if (this.metadata.ip_version === 4) return 0;
    let node = 0;
    for (let i = 0; i < 96 && node < this.nodeCount; i++) {
      node = this.readNode(node * this.nodeByteSize, false);
    }
    return node;
  }

  lookup(ip) {
    const address = mmdbParseIp(ip);
    if (!address) return null;
    let node = address.length === 4 ? this.ipv4Start : 0;
    const bits = address.length * 8;
    for (let depth = 0; depth < bits && node < this.nodeCount; depth++) {
      const bit = (address[depth >> 3] >>> (7 - (depth & 7))) & 1;
      node = this.readNode(node * this.nodeByteSize, bit === 1);
    }
    if (node <= this.nodeCount) return null;
    const offset = node - this.nodeCount + this.treeSize;
    return mmdbDecode(this.bytes, offset, this.dataBase);
  }
}

self.MMDBReader = MMDBReader;
})();
