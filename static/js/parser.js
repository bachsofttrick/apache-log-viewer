(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AL = Object.assign(root.AL || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const MONTHS = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  const DIGITS = [0, 1, 7, 8, 9, 10, 12, 13, 15, 16, 18, 19, 22, 23, 24, 25];
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const hasOwn = Object.prototype.hasOwnProperty;

  function isSpace(code) {
    return code === 32 || code === 9 || code === 10 || code === 13 || code === 11 || code === 12;
  }

  function isDigit(code) {
    return code >= 48 && code <= 57;
  }

  function isAlpha(code) {
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
  }

  function takeNonspace(line, cur) {
    const start = cur.i;
    while (cur.i < line.length && !isSpace(line.charCodeAt(cur.i))) cur.i += 1;
    if (cur.i === start) return null;
    return line.slice(start, cur.i);
  }

  function expectByte(line, cur, expected) {
    if (line[cur.i] !== expected) return false;
    cur.i += 1;
    return true;
  }

  function takeUntil(line, cur, delimiter, allowEmpty) {
    const start = cur.i;
    while (cur.i < line.length && line[cur.i] !== delimiter) cur.i += 1;
    if (cur.i === line.length || (!allowEmpty && cur.i === start)) return null;
    const value = line.slice(start, cur.i);
    cur.i += 1;
    return value;
  }

  function takeStatus(line, cur) {
    if (line[cur.i] === '-') {
      cur.i += 1;
      return '-';
    }
    const start = cur.i;
    for (let n = 0; n < 3; n += 1) {
      if (!isDigit(line.charCodeAt(cur.i))) return null;
      cur.i += 1;
    }
    if (line[cur.i] !== ' ') return null;
    return line.slice(start, cur.i);
  }

  function takeByteCount(line, cur) {
    if (line[cur.i] === '-') {
      cur.i += 1;
      return '-';
    }
    const start = cur.i;
    while (isDigit(line.charCodeAt(cur.i))) cur.i += 1;
    if (cur.i === start || line[cur.i] !== ' ') return null;
    return line.slice(start, cur.i);
  }

  // Mirrors LINE_RE: ^(\S+) \S+ \S+ \[([^\]]+)\] "([^"]*)" (\d{3}|-) (\d+|-) "([^"]*)" "([^"]*)"
  function parseLine(line) {
    const cur = { i: 0 };
    const ip = takeNonspace(line, cur);
    if (ip === null || !expectByte(line, cur, ' ')) return null;
    if (takeNonspace(line, cur) === null || !expectByte(line, cur, ' ')) return null;
    if (takeNonspace(line, cur) === null || !expectByte(line, cur, ' ')) return null;
    if (!expectByte(line, cur, '[')) return null;
    const timeRaw = takeUntil(line, cur, ']', false);
    if (timeRaw === null || !expectByte(line, cur, ' ') || !expectByte(line, cur, '"')) return null;
    const request = takeUntil(line, cur, '"', true);
    if (request === null || !expectByte(line, cur, ' ')) return null;
    const status = takeStatus(line, cur);
    if (status === null || !expectByte(line, cur, ' ')) return null;
    const byteCount = takeByteCount(line, cur);
    if (byteCount === null || !expectByte(line, cur, ' ') || !expectByte(line, cur, '"')) return null;
    const referer = takeUntil(line, cur, '"', true);
    if (referer === null || !expectByte(line, cur, ' ') || !expectByte(line, cur, '"')) return null;
    const ua = takeUntil(line, cur, '"', true);
    if (ua === null) return null;
    return { ip, timeRaw, request, status, byteCount, referer, ua };
  }

  function daysFromCivil(year, month, day) {
    const shiftedYear = year - (month <= 2 ? 1 : 0);
    const era = Math.floor(shiftedYear / 400);
    const yearOfEra = shiftedYear - era * 400;
    const monthPrime = month + (month > 2 ? -3 : 9);
    const dayOfYear = Math.floor((153 * monthPrime + 2) / 5) + day - 1;
    const dayOfEra = yearOfEra * 365 + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100) + dayOfYear;
    return era * 146097 + dayOfEra - 719468;
  }

  function number(slice) {
    const value = parseInt(slice, 10);
    return Number.isNaN(value) ? 0 : value;
  }

  function parseTime(raw) {
    if (raw.length !== 26) return [0, 0];
    for (const index of DIGITS) {
      if (!isDigit(raw.charCodeAt(index))) return [0, 0];
    }
    for (let index = 3; index < 6; index += 1) {
      if (!isAlpha(raw.charCodeAt(index))) return [0, 0];
    }
    if (
      raw[2] !== '/' ||
      raw[6] !== '/' ||
      raw[11] !== ':' ||
      raw[14] !== ':' ||
      raw[17] !== ':' ||
      raw[20] !== ' ' ||
      (raw[21] !== '+' && raw[21] !== '-')
    ) {
      return [0, 0];
    }
    const monthName = raw.slice(3, 6).toLowerCase();
    const position = MONTHS.findIndex((name) => name.toLowerCase() === monthName);
    const month = (position < 0 ? 0 : position) + 1;
    const day = number(raw.slice(0, 2));
    const year = number(raw.slice(7, 11));
    const hour = number(raw.slice(12, 14));
    const minute = number(raw.slice(15, 17));
    const second = number(raw.slice(18, 20));
    const offsetHour = number(raw.slice(22, 24));
    const offsetMinute = number(raw.slice(24, 26));
    const offset = (raw[21] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
    const days = daysFromCivil(year, month, day);
    const millis =
      days * 86400000 +
      hour * 3600000 +
      minute * 60000 +
      second * 1000 -
      offset * 60000;
    return [millis, offset];
  }

  // Removes a trailing "\s+HTTP/<digits-or-dots>" the way /\s+HTTP\/[\d.]+$/ does.
  function stripHttpSuffix(target) {
    let end = target.length;
    while (end > 0 && (isDigit(target.charCodeAt(end - 1)) || target[end - 1] === '.')) end -= 1;
    if (end === target.length || end < 5 || target.slice(end - 5, end) !== 'HTTP/') return target;
    const versionStart = end - 5;
    let start = versionStart;
    while (start > 0 && isSpace(target.charCodeAt(start - 1))) start -= 1;
    if (start === versionStart) return target;
    return target.slice(0, start);
  }

  function splitRequest(request) {
    const index = request.indexOf(' ');
    if (index === -1) return [request, ''];
    return [request.slice(0, index), stripHttpSuffix(request.slice(index + 1))];
  }

  function countLines(bytes) {
    let newlines = 0;
    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] === 10) newlines += 1;
    }
    if (bytes.length > 0 && bytes[bytes.length - 1] !== 10) newlines += 1;
    return newlines;
  }

  function scanLines(bytes, onLine) {
    let pos = 0;
    const lines = countLines(bytes);
    for (let lineNumber = 0; lineNumber < lines; lineNumber += 1) {
      const start = pos;
      let end = bytes.length;
      for (let i = pos; i < bytes.length; i += 1) {
        if (bytes[i] === 10) {
          end = i;
          break;
        }
      }
      let stop = end;
      if (stop > pos && bytes[stop - 1] === 13) stop -= 1;
      onLine(start, stop, end + 1);
      pos = end + 1;
    }
  }

  function appendRow(data, parsed, model, fileIndex, start, stop) {
    const { ip, timeRaw, request, status, byteCount, referer, ua } = parsed;
    const [millis, offset] = parseTime(timeRaw);
    if (data.timeMs.length === 0) data.tzOffsetMin = offset;
    const [method, path] = splitRequest(request);
    const row = data.timeMs.length;
    data.timeMs.push(millis);
    data.ip.push(model.idFor(data.dictIp, ip));
    data.method.push(model.idFor(data.dictMethod, method));
    data.path.push(model.idFor(data.dictPath, path));
    data.status.push(status === '-' ? 0 : number(status));
    data.bytes.push(byteCount === '-' ? -1 : number(byteCount));
    data.referer.push(model.idFor(data.dictReferer, referer));
    data.ua.push(model.idFor(data.dictUa, ua));
    data.spans.push({ file: fileIndex, start, end: stop });
    if (row === 0) {
      data.minTime = millis;
      data.maxTime = millis;
    } else {
      data.minTime = Math.min(data.minTime, millis);
      data.maxTime = Math.max(data.maxTime, millis);
    }
  }

  function getModel() {
    if (typeof globalThis !== 'undefined' && globalThis.AL && globalThis.AL.createLogData) {
      return globalThis.AL;
    }
    return require('./model.js');
  }

  function parseFiles(inputs, lookup, onProgress) {
    const model = getModel();
    const data = model.createLogData();
    for (const input of inputs) {
      data.fileNames.push(input.name);
      data.files.push(input.bytes);
    }
    const totalBytes = data.files.reduce((sum, file) => sum + file.length, 0);
    let processedBytes = 0;
    let lastPct = 0;

    const doLookup = Boolean(lookup && typeof lookup.lookup === 'function');

    for (let fileIndex = 0; fileIndex < data.files.length; fileIndex += 1) {
      const bytes = data.files[fileIndex];
      scanLines(bytes, (start, stop, next) => {
        if (onProgress && totalBytes) {
          const pct = Math.floor((processedBytes + next) / totalBytes * 100);
          if (pct > lastPct) {
            lastPct = pct;
            onProgress(pct);
          }
        }
        const parsed = parseLine(decoder.decode(bytes.subarray(start, stop)));
        if (!parsed) {
          data.parseErrors += 1;
          return;
        }
        appendRow(data, parsed, model, fileIndex, start, stop);
      });
      processedBytes += bytes.length;
    }

    model.idFor(data.dictCountry, model.UNKNOWN_COUNTRY);
    data.countryCodes.push('');
    data.countryByIp = new Array(data.dictIp.values.length).fill(0);
    for (let index = 0; index < data.dictIp.values.length; index += 1) {
      if (!doLookup) break;
      const result = lookup.lookup(data.dictIp.values[index]);
      if (!result || result.name === undefined || result.name === null) continue;
      const name = result.name;
      const code = result.code === undefined || result.code === null ? '' : result.code;
      if (!hasOwn.call(data.dictCountry.map, name)) {
        model.idFor(data.dictCountry, name);
        data.countryCodes.push(code);
      }
      data.countryByIp[index] = data.dictCountry.map[name];
    }
    for (const ipId of data.ip) data.country.push(data.countryByIp[ipId]);

    data.order = [];
    for (let i = 0; i < data.timeMs.length; i += 1) data.order.push(i);
    data.order.sort((left, right) => {
      const a = data.timeMs[left];
      const b = data.timeMs[right];
      if (a < b) return -1;
      if (a > b) return 1;
      return left - right;
    });

    return model.finishLogData(data);
  }

  function parseShard(segments, onProgress) {
    const model = getModel();
    const data = model.createLogData();
    const totalBytes = segments.reduce((sum, segment) => sum + segment.bytes.length, 0);
    let processedBytes = 0;
    let lastPct = 0;
    for (const segment of segments) {
      const bytes = segment.bytes instanceof Uint8Array
        ? segment.bytes
        : new Uint8Array(segment.bytes || []);
      scanLines(bytes, (start, stop, next) => {
        if (onProgress && totalBytes) {
          const pct = Math.floor((processedBytes + next) / totalBytes * 100);
          if (pct > lastPct) {
            lastPct = pct;
            onProgress(pct);
          }
        }
        const parsed = parseLine(decoder.decode(bytes.subarray(start, stop)));
        if (!parsed) {
          data.parseErrors += 1;
          return;
        }
        appendRow(data, parsed, model, segment.file, segment.start + start, segment.start + stop);
      });
      processedBytes += bytes.length;
    }
    if (onProgress && totalBytes) onProgress(100);
    return model.finishLogData(data);
  }

  return { parseFiles, parseShard, parseLine, parseTime, splitRequest };
});
