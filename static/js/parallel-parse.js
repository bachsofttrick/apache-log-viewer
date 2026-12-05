(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AL = Object.assign(root.AL || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const hasOwn = Object.prototype.hasOwnProperty;
  const DICT_FIELDS = ['ip', 'method', 'path', 'referer', 'ua'];

  function getModel() {
    if (typeof globalThis !== 'undefined' && globalThis.AL && globalThis.AL.createLogData) {
      return globalThis.AL;
    }
    return require('./model.js');
  }

  function dictName(field) {
    return 'dict' + field[0].toUpperCase() + field.slice(1);
  }

  // Cuts at newline boundaries so every line belongs to exactly one chunk.
  function planParseChunks(views, count) {
    const workers = Math.max(1, Number(count) || 1);
    const total = views.reduce((sum, view) => sum + view.length, 0);
    if (!total) return [];
    const target = Math.ceil(total / workers);
    const chunks = [];
    let segments = [];
    let size = 0;
    for (let file = 0; file < views.length; file += 1) {
      const bytes = views[file];
      let start = 0;
      while (start < bytes.length) {
        const cut = start + (target - size);
        if (cut >= bytes.length) {
          segments.push({ file, start, end: bytes.length });
          size += bytes.length - start;
          if (size >= target) {
            chunks.push({ size, segments });
            segments = [];
            size = 0;
          }
          break;
        }
        let pos = cut;
        while (pos < bytes.length && bytes[pos] !== 10) pos += 1;
        const end = pos < bytes.length ? pos + 1 : bytes.length;
        segments.push({ file, start, end });
        size += end - start;
        chunks.push({ size, segments });
        segments = [];
        size = 0;
        start = end;
      }
    }
    if (segments.length) chunks.push({ size, segments });
    return chunks;
  }

  function appendDictionary(model, data, part, field, remap) {
    const dict = part[dictName(field)];
    const ids = new Uint32Array(dict.values.length);
    for (let id = 0; id < dict.values.length; id += 1) {
      ids[id] = model.idFor(data[dictName(field)], dict.values[id]);
    }
    remap[field] = ids;
  }

  function mergeParseShards(partials, options) {
    const model = getModel();
    const opts = options || {};
    const rows = partials.reduce((sum, part) => sum + part.timeMs.length, 0);
    const data = model.createLogData();
    data.files = opts.files || [];
    data.fileNames = opts.fileNames || [];
    data.timeMs = new Float64Array(rows);
    data.ip = new Uint32Array(rows);
    data.method = new Uint16Array(rows);
    data.path = new Uint32Array(rows);
    data.referer = new Uint32Array(rows);
    data.ua = new Uint32Array(rows);
    data.status = new Int32Array(rows);
    data.bytes = new Float64Array(rows);
    data.country = new Uint16Array(rows);
    data.spans = {
      file: new Uint32Array(rows),
      start: new Uint32Array(rows),
      end: new Uint32Array(rows),
    };

    const remaps = partials.map((part) => {
      const remap = {};
      for (const field of DICT_FIELDS) appendDictionary(model, data, part, field, remap);
      return remap;
    });

    let row = 0;
    let firstWithRows = true;
    for (let p = 0; p < partials.length; p += 1) {
      const part = partials[p];
      const remap = remaps[p];
      data.parseErrors += part.parseErrors;
      if (part.timeMs.length && firstWithRows) {
        data.tzOffsetMin = part.tzOffsetMin;
        firstWithRows = false;
      }
      const spans = part.spans;
      for (let r = 0; r < part.ip.length; r += 1) {
        const millis = part.timeMs[r];
        data.timeMs[row] = millis;
        data.ip[row] = remap.ip[part.ip[r]];
        data.method[row] = remap.method[part.method[r]];
        data.path[row] = remap.path[part.path[r]];
        data.status[row] = part.status[r];
        data.bytes[row] = part.bytes[r];
        data.referer[row] = remap.referer[part.referer[r]];
        data.ua[row] = remap.ua[part.ua[r]];
        data.spans.file[row] = spans.file[r];
        data.spans.start[row] = spans.start[r];
        data.spans.end[row] = spans.end[r];
        if (row === 0) {
          data.minTime = millis;
          data.maxTime = millis;
        } else {
          if (millis < data.minTime) data.minTime = millis;
          if (millis > data.maxTime) data.maxTime = millis;
        }
        row += 1;
      }
    }

    const doLookup = Boolean(opts.countryInfo && typeof opts.countryInfo.lookup === 'function');
    model.idFor(data.dictCountry, model.UNKNOWN_COUNTRY);
    data.countryCodes.push('');
    data.countryByIp = new Uint16Array(data.dictIp.values.length);
    for (let index = 0; index < data.dictIp.values.length; index += 1) {
      if (!doLookup) break;
      const result = opts.countryInfo.lookup(data.dictIp.values[index]);
      if (!result || result.name === undefined || result.name === null) continue;
      const name = result.name;
      const code = result.code === undefined || result.code === null ? '' : result.code;
      if (!hasOwn.call(data.dictCountry.map, name)) {
        model.idFor(data.dictCountry, name);
        data.countryCodes.push(code);
      }
      data.countryByIp[index] = data.dictCountry.map[name];
    }
    for (let r = 0; r < rows; r += 1) data.country[r] = data.countryByIp[data.ip[r]];

    const order = new Uint32Array(rows);
    for (let i = 0; i < rows; i += 1) order[i] = i;
    order.sort((left, right) => {
      const a = data.timeMs[left];
      const b = data.timeMs[right];
      if (a < b) return -1;
      if (a > b) return 1;
      return left - right;
    });
    data.order = order;
    return data;
  }

  return { planParseChunks, mergeParseShards };
});
