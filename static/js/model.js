(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AL = Object.assign(root.AL || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const UNKNOWN_COUNTRY = 'Unknown';
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const hasOwn = Object.prototype.hasOwnProperty;

  function createDictionary() {
    return { values: [], lower: [], map: Object.create(null) };
  }

  function idFor(dict, value) {
    if (hasOwn.call(dict.map, value)) return dict.map[value];
    const id = dict.values.length;
    dict.values.push(value);
    dict.lower.push(value.toLowerCase());
    dict.map[value] = id;
    return id;
  }

  function createLogData() {
    return {
      files: [],
      fileNames: [],
      spans: [],
      timeMs: [],
      ip: [],
      method: [],
      status: [],
      bytes: [],
      path: [],
      referer: [],
      ua: [],
      country: [],
      order: [],
      dictIp: createDictionary(),
      dictMethod: createDictionary(),
      dictPath: createDictionary(),
      dictReferer: createDictionary(),
      dictUa: createDictionary(),
      dictCountry: createDictionary(),
      countryCodes: [],
      countryByIp: [],
      tzOffsetMin: 0,
      minTime: 0,
      maxTime: 0,
      parseErrors: 0,
    };
  }

  function finishLogData(data) {
    data.timeMs = Float64Array.from(data.timeMs);
    data.ip = Uint32Array.from(data.ip);
    data.path = Uint32Array.from(data.path);
    data.referer = Uint32Array.from(data.referer);
    data.ua = Uint32Array.from(data.ua);
    data.method = Uint16Array.from(data.method);
    data.country = Uint16Array.from(data.country);
    data.countryByIp = Uint16Array.from(data.countryByIp);
    data.status = Int32Array.from(data.status);
    data.bytes = Float64Array.from(data.bytes);
    data.order = Uint32Array.from(data.order);
    const spans = data.spans;
    data.spans = {
      file: Uint32Array.from(spans.map((span) => span.file)),
      start: Uint32Array.from(spans.map((span) => span.start)),
      end: Uint32Array.from(spans.map((span) => span.end)),
    };
    return data;
  }

  function rawLine(data, row) {
    const spans = data.spans;
    if (!spans) return '';
    let file;
    let start;
    let end;
    if (Array.isArray(spans)) {
      const span = spans[row];
      if (!span) return '';
      file = span.file;
      start = span.start;
      end = span.end;
    } else {
      if (row < 0 || row >= spans.file.length) return '';
      file = spans.file[row];
      start = spans.start[row];
      end = spans.end[row];
    }
    const bytes = data.files[file];
    if (!bytes) return '';
    const from = Math.min(start, bytes.length);
    const to = Math.max(from, Math.min(end, bytes.length));
    return decoder.decode(bytes.subarray(from, to));
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  // Hinnant civil-from-days, valid for every day count within JS safe integers.
  function civilFromDays(daysSinceEpoch) {
    const z = daysSinceEpoch + 719468;
    const era = Math.floor(z / 146097);
    const dayOfEra = z - era * 146097;
    const yearOfEra = Math.floor(
      (dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) -
        Math.floor(dayOfEra / 146096)) /
        365,
    );
    let year = yearOfEra + era * 400;
    const dayOfYear =
      dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
    const monthPrime = Math.floor((5 * dayOfYear + 2) / 153);
    const day = dayOfYear - Math.floor((153 * monthPrime + 2) / 5) + 1;
    const month = monthPrime + (monthPrime < 10 ? 3 : -9);
    if (month <= 2) year += 1;
    return [year, month, day];
  }

  function formatTime(data, row) {
    const ms = data.timeMs[row];
    if (ms === undefined || ms === 0) return '-';
    const shifted = ms + data.tzOffsetMin * 60000;
    const days = Math.floor(shifted / 86400000);
    const millisOfDay = ((shifted % 86400000) + 86400000) % 86400000;
    const seconds = Math.floor(millisOfDay / 1000);
    const parts = civilFromDays(days);
    const year = parts[0] >= 0 && parts[0] <= 9999 ? pad2Year(parts[0]) : String(parts[0]);
    return (
      year +
      '-' +
      pad2(parts[1]) +
      '-' +
      pad2(parts[2]) +
      ' ' +
      pad2(Math.floor(seconds / 3600)) +
      ':' +
      pad2(Math.floor((seconds % 3600) / 60)) +
      ':' +
      pad2(seconds % 60)
    );
  }

  function pad2Year(year) {
    return String(year).padStart(4, '0');
  }

  function buildMeta(data, options) {
    const opts = options || {};
    const meta = {
      name: opts.name,
      size: opts.size,
      file_count: opts.fileCount,
      total_lines: data.timeMs.length,
      parse_errors: data.parseErrors,
      min_time: data.minTime,
      max_time: data.maxTime,
      tz_offset_min: data.tzOffsetMin,
      country_available: opts.countryAvailable,
      distinct: {
        ip: data.dictIp.values.length,
        method: data.dictMethod.values.length,
        path: data.dictPath.values.length,
        referer: data.dictReferer.values.length,
        ua: data.dictUa.values.length,
        country: Math.max(0, data.dictCountry.values.length - 1),
      },
      elapsed_ms: opts.elapsedMs,
    };
    if (opts.countryError !== undefined && opts.countryError !== null) {
      meta.countryError = opts.countryError;
    }
    return meta;
  }

  return {
    UNKNOWN_COUNTRY,
    createDictionary,
    idFor,
    createLogData,
    finishLogData,
    rawLine,
    formatTime,
    buildMeta,
  };
});
