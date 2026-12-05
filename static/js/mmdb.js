(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AL = Object.assign(root.AL || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MARKER = [0xab, 0xcd, 0xef, 0x4d, 0x61, 0x78, 0x4d, 0x69, 0x6e, 0x64, 0x2e, 0x63, 0x6f, 0x6d];
  const LANGUAGES = ['en', 'pt-BR', 'zh-CN', 'de', 'es', 'fr', 'ja', 'ru'];
  const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

  function unavailable(message) {
    return { available: false, error: message, lookup: () => null };
  }

  function findMarker(bytes) {
    for (let start = bytes.length - MARKER.length; start >= 0; start--) {
      if (bytes[start] !== MARKER[0]) continue;
      let found = true;
      for (let i = 1; i < MARKER.length; i++) {
        if (bytes[start + i] !== MARKER[i]) {
          found = false;
          break;
        }
      }
      if (found) return start;
    }
    return -1;
  }

  function decodeText(bytes) {
    if (textDecoder) return textDecoder.decode(bytes);
    let text = '';
    for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
    return text;
  }

  function makeDecoder(bytes, base, start) {
    let pos = start;

    function byte() {
      if (pos < 0 || pos >= bytes.length) throw new Error('truncated MaxMind DB data');
      return bytes[pos++];
    }

    function take(count) {
      if (count < 0 || pos + count > bytes.length) throw new Error('truncated MaxMind DB data');
      const slice = bytes.subarray(pos, pos + count);
      pos += count;
      return slice;
    }

    function control() {
      const first = byte();
      let type = first >>> 5;
      if (type === 0) type = byte() + 7;
      let size = first & 0x1f;
      if (size >= 29 && type !== 1) {
        if (size === 29) size = 29 + byte();
        else if (size === 30) size = 285 + byte() * 256 + byte();
        else size = 65821 + byte() * 65536 + byte() * 256 + byte();
      }
      return { type, size };
    }

    function uint(count, signed) {
      const raw = take(count);
      let value = 0;
      for (let i = 0; i < raw.length; i++) value = value * 256 + raw[i];
      if (signed && raw.length > 0 && raw[0] >= 128) value -= Math.pow(2, raw.length * 8);
      return value;
    }

    function pointer(size) {
      const count = ((size >>> 3) & 3) + 1;
      if (count === 4) return uint(4, false) + 16;
      let value = size & 7;
      if (count === 1) return value * 256 + byte();
      if (count === 2) return (value * 256 + byte()) * 256 + byte() + 2048;
      return ((value * 256 + byte()) * 256 + byte()) * 256 + byte() + 526336;
    }

    function decodeAt(offset, depth) {
      const saved = pos;
      pos = base + offset;
      try {
        return decode(depth);
      } finally {
        pos = saved;
      }
    }

    function decode(depth) {
      if (depth > 32) throw new Error('MaxMind DB pointer recursion limit');
      const header = control();
      const { type, size } = header;
      if (type === 1) return decodeAt(pointer(size), depth + 1);
      if (type === 2) return decodeText(take(size));
      if (type === 3) {
        const raw = take(size);
        return new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getFloat64(0, false);
      }
      if (type === 4) return take(size);
      if (type === 5 || type === 6 || type === 9 || type === 10) return uint(size, false);
      if (type === 8) return uint(size, true);
      if (type === 14) return size !== 0;
      if (type === 15) {
        const raw = take(size);
        return new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getFloat32(0, false);
      }
      if (type === 7) {
        const map = Object.create(null);
        for (let i = 0; i < size; i++) map[decode(depth + 1)] = decode(depth + 1);
        return map;
      }
      if (type === 11) {
        const list = [];
        for (let i = 0; i < size; i++) list.push(decode(depth + 1));
        return list;
      }
      throw new Error('unsupported MaxMind DB data type: ' + type);
    }

    return { decode };
  }

  function parseIpv4(text) {
    const part = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
    if (!new RegExp('^' + part + '(?:\\.' + part + '){3}$').test(text)) return null;
    let value = 0;
    for (const segment of text.split('.')) value = value * 256 + Number(segment);
    return value;
  }

  function parseIpv6(text) {
    if (!/^[0-9a-fA-F:.]+$/.test(text)) return null;
    const halves = text.split('::');
    if (halves.length > 2) return null;

    function expand(segment) {
      const groups = [];
      for (let i = 0; i < segment.length; i++) {
        const item = segment[i];
        if (item.indexOf('.') >= 0) {
          if (i !== segment.length - 1) return null;
          const ipv4 = parseIpv4(item);
          if (ipv4 === null) return null;
          groups.push(Math.floor(ipv4 / 65536), Math.floor(ipv4 / 256) % 256);
        } else {
          if (!/^[0-9a-fA-F]{1,4}$/.test(item)) return null;
          groups.push(parseInt(item, 16));
        }
      }
      return groups;
    }

    const head = expand(halves[0] ? halves[0].split(':') : []);
    const tail = expand(halves.length === 2 && halves[1] ? halves[1].split(':') : []);
    if (head === null || tail === null) return null;
    const groups = [0, 0, 0, 0, 0, 0, 0, 0];
    if (halves.length === 1) {
      if (head.length !== 8) return null;
      for (let i = 0; i < 8; i++) groups[i] = head[i];
    } else {
      if (head.length + tail.length >= 8) return null;
      for (let i = 0; i < head.length; i++) groups[i] = head[i];
      for (let i = 0; i < tail.length; i++) groups[7 - i] = tail[tail.length - 1 - i];
    }
    let high = 0;
    let low = 0;
    for (let i = 0; i < 4; i++) high = high * 65536 + groups[i];
    for (let i = 4; i < 8; i++) low = low * 65536 + groups[i];
    return { high, low };
  }

  function readRecord(bytes, node, bit, recordSize) {
    if (recordSize === 24) {
      const offset = node * 6 + bit * 3;
      return bytes[offset] * 65536 + bytes[offset + 1] * 256 + bytes[offset + 2];
    }
    if (recordSize === 28) {
      const offset = node * 7;
      if (bit === 0) {
        return bytes[offset] * 1048576 + bytes[offset + 1] * 4096 +
          bytes[offset + 2] * 16 + (bytes[offset + 3] >>> 4);
      }
      return (bytes[offset + 3] & 15) * 16777216 + bytes[offset + 4] * 65536 +
        bytes[offset + 5] * 256 + bytes[offset + 6];
    }
    const offset = node * 8 + bit * 4;
    return bytes[offset] * 16777216 + bytes[offset + 1] * 65536 +
      bytes[offset + 2] * 256 + bytes[offset + 3];
  }

  function pickCountry(record) {
    if (!record || typeof record !== 'object') return null;
    let entry = record.country;
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length === 0) {
      entry = record.registered_country;
    }
    if (!entry || typeof entry !== 'object' || !entry.names || typeof entry.names !== 'object') {
      return null;
    }
    for (const language of LANGUAGES) {
      const name = entry.names[language];
      if (typeof name === 'string' && name.length > 0) {
        return { name, code: typeof entry.iso_code === 'string' ? entry.iso_code : '' };
      }
    }
    return null;
  }

  function openMmdb(arrayBuffer) {
    try {
      let bytes;
      if (ArrayBuffer.isView(arrayBuffer)) {
        bytes = new Uint8Array(arrayBuffer.buffer, arrayBuffer.byteOffset, arrayBuffer.byteLength);
      } else if (arrayBuffer instanceof ArrayBuffer) {
        bytes = new Uint8Array(arrayBuffer);
      } else {
        throw new Error('expected an ArrayBuffer');
      }

      const marker = findMarker(bytes);
      if (marker < 0) throw new Error('MaxMind DB metadata marker not found');
      const metadataStart = marker + MARKER.length;
      const metadata = makeDecoder(bytes, metadataStart, metadataStart).decode(0);
      const nodeCount = Number(metadata.node_count);
      const recordSize = Number(metadata.record_size);
      const ipVersion = Number(metadata.ip_version);
      if (!Number.isInteger(nodeCount) || nodeCount <= 0) throw new Error('invalid node_count');
      if (recordSize !== 24 && recordSize !== 28 && recordSize !== 32) {
        throw new Error('unsupported record_size');
      }
      if (ipVersion !== 4 && ipVersion !== 6) throw new Error('invalid ip_version');

      const treeSize = nodeCount * 2 * (recordSize / 8);
      if (treeSize + 16 > marker) throw new Error('invalid search tree size');
      const dataStart = treeSize + 16;
      const treeEnd = treeSize;

      function lookup(ip) {
        try {
          if (typeof ip !== 'string') return null;
          const ipv4 = ip.indexOf(':') < 0 ? parseIpv4(ip) : null;
          let node = 0;
          let bits = 0;
          let high = 0;
          let low = 0;
          if (ipv4 !== null) {
            bits = 32;
            high = ipv4;
            node = ipVersion === 6 ? 96 : 0;
          } else {
            const ipv6 = parseIpv6(ip);
            if (ipv6 === null) return null;
            bits = 128;
            high = ipv6.high;
            low = ipv6.low;
          }
          if (node >= nodeCount || node * (recordSize / 4) + recordSize / 4 > treeEnd) return null;

          for (let i = 0; i < bits; i++) {
            if (node * (recordSize / 4) + recordSize / 4 > treeEnd) return null;
            const bit = bits === 32
              ? Math.floor(high / Math.pow(2, 31 - i)) % 2
              : Math.floor((i < 64 ? high : low) / Math.pow(2, (i < 64 ? 63 : 127) - i)) % 2;
            node = readRecord(bytes, node, bit, recordSize);
            if (node > nodeCount) break;
            if (node === nodeCount) return null;
          }
          if (node <= nodeCount) return null;
          const offset = node - nodeCount - 16;
          const decoder = makeDecoder(bytes, dataStart, dataStart + offset);
          return pickCountry(decoder.decode(0));
        } catch (error) {
          return null;
        }
      }

      return { available: true, error: null, lookup };
    } catch (error) {
      return unavailable(error && error.message ? error.message : String(error));
    }
  }

  return { openMmdb };
});
