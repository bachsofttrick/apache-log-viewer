(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AL = Object.assign(root.AL || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : this;
  const FACET_FIELDS = ['ip', 'method', 'status', 'statusClass', 'path', 'referer', 'ua', 'country'];

  function now() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  function compareText(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  function dictValue(dict, id) {
    const value = dict && dict.values ? dict.values[id] : undefined;
    return value == null ? '' : value;
  }

  function lowerValue(dict, id) {
    const value = dict && dict.lower ? dict.lower[id] : undefined;
    return value == null ? '' : value;
  }

  function dictFor(data, field) {
    switch (field) {
      case 'ip': return data.dictIp;
      case 'method': return data.dictMethod;
      case 'path': return data.dictPath;
      case 'referer': return data.dictReferer;
      case 'ua': return data.dictUa;
      case 'country': return data.dictCountry;
      default: return null;
    }
  }

  function columnValue(data, field, row) {
    switch (field) {
      case 'ip': return data.ip[row];
      case 'method': return data.method[row];
      case 'status': return data.status[row];
      case 'bytes': return data.bytes[row];
      case 'path': return data.path[row];
      case 'referer': return data.referer[row];
      case 'ua': return data.ua[row];
      case 'country': return data.country[row];
      default: return data.timeMs[row];
    }
  }

  function internIds(dict, values) {
    const ids = new Set();
    if (!dict || !dict.map) return ids;
    for (const value of values) {
      const id = dict.map[value];
      if (id !== undefined) ids.add(id);
    }
    return ids;
  }

  function parseStatuses(values) {
    const codes = new Set();
    for (const value of values) {
      const text = String(value);
      if (!/^[+-]?\d+$/.test(text)) continue;
      const code = Number(text);
      if (Number.isSafeInteger(code)) codes.add(code);
    }
    return codes;
  }

  function optionalNumber(value) {
    return value == null || value === '' ? null : Number(value);
  }

  function compile(data, params) {
    const p = params || {};
    const selected = {
      ip: (p.ip || []).map(String),
      method: (p.method || []).map(String),
      status: (p.status || []).map(String),
      path: (p.path || []).map(String),
      referer: (p.referer || []).map(String),
      ua: (p.ua || []).map(String),
      country: (p.country || []).map(String),
    };
    const statusClasses = new Set();
    for (const value of (p.statusClass || [])) {
      const cls = Math.trunc(Number(value));
      if (Number.isFinite(cls) && cls !== 0) statusClasses.add(cls);
    }
    const facetLimits = {};
    for (const field of Object.keys(p.facetLimits || {})) {
      const value = Number(p.facetLimits[field]);
      if (Number.isFinite(value)) facetLimits[field] = Math.min(value, 1000);
    }
    let limit = p.limit == null || p.limit === 0 ? 50 : Number(p.limit);
    if (!Number.isFinite(limit)) limit = 50;
    limit = Math.max(1, Math.min(limit, 200));
    return {
      q: String(p.q || '').toLowerCase(),
      ip: internIds(data.dictIp, selected.ip),
      method: internIds(data.dictMethod, selected.method),
      status: parseStatuses(selected.status),
      path: internIds(data.dictPath, selected.path),
      referer: internIds(data.dictReferer, selected.referer),
      ua: internIds(data.dictUa, selected.ua),
      country: internIds(data.dictCountry, selected.country),
      statusClass: statusClasses,
      sort: p.sort ? String(p.sort) : 'time',
      asc: p.dir === 'asc',
      offset: Math.max(0, Number(p.offset) || 0),
      limit,
      dateFrom: optionalNumber(p.dateFrom),
      dateTo: optionalNumber(p.dateTo),
      bytesMin: optionalNumber(p.bytesMin),
      bytesMax: optionalNumber(p.bytesMax),
      facetFocus: p.facetFocus || '',
      facetQuery: String(p.facetQuery || '').toLowerCase(),
      facetLimits,
      selected,
    };
  }

  function matches(data, row, f, skip) {
    if (skip !== 'date') {
      if (f.dateFrom !== null && data.timeMs[row] < f.dateFrom) return false;
      if (f.dateTo !== null && data.timeMs[row] > f.dateTo) return false;
    }
    if (skip !== 'bytes') {
      if (f.bytesMin !== null && data.bytes[row] < f.bytesMin) return false;
      if (f.bytesMax !== null && data.bytes[row] > f.bytesMax) return false;
    }
    if (f.q !== '' && skip !== 'q') {
      const found = lowerValue(data.dictIp, data.ip[row]).indexOf(f.q) !== -1
        || lowerValue(data.dictMethod, data.method[row]).indexOf(f.q) !== -1
        || lowerValue(data.dictPath, data.path[row]).indexOf(f.q) !== -1
        || lowerValue(data.dictReferer, data.referer[row]).indexOf(f.q) !== -1
        || lowerValue(data.dictUa, data.ua[row]).indexOf(f.q) !== -1
        || lowerValue(data.dictCountry, data.country[row]).indexOf(f.q) !== -1
        || String(data.status[row]).indexOf(f.q) !== -1;
      if (!found) return false;
    }
    if (skip !== 'ip' && f.ip.size && !f.ip.has(data.ip[row])) return false;
    if (skip !== 'method' && f.method.size && !f.method.has(data.method[row])) return false;
    if (skip !== 'status' && f.status.size && !f.status.has(data.status[row])) return false;
    if (skip !== 'path' && f.path.size && !f.path.has(data.path[row])) return false;
    if (skip !== 'referer' && f.referer.size && !f.referer.has(data.referer[row])) return false;
    if (skip !== 'ua' && f.ua.size && !f.ua.has(data.ua[row])) return false;
    if (skip !== 'country' && f.country.size && !f.country.has(data.country[row])) return false;
    if (skip !== 'statusClass' && f.statusClass.size) {
      const cls = Math.trunc(data.status[row] / 100);
      if (!f.statusClass.has(cls)) return false;
    }
    return true;
  }

  function makeAgg() {
    return { bytes: 0, requests: 0, uas: new Map(), ips: new Map() };
  }

  function addBytes(map, id, bytes) {
    map.set(id, (map.get(id) || 0) + bytes);
  }

  function scanRows(data, f) {
    const n = data.timeMs.length;
    const matched = [];
    const byIp = Array.from({ length: data.dictIp.values.length }, makeAgg);
    const byCountry = Array.from({ length: data.dictCountry.values.length }, makeAgg);
    let bytesSum = 0;
    let bytesCount = 0;
    const statusTotals = [0, 0, 0, 0, 0, 0];

    for (let k = 0; k < n; k++) {
      const row = f.sort === 'time'
        ? data.order[f.asc ? k : n - 1 - k]
        : k;
      if (!matches(data, row, f, null)) continue;
      matched.push(row);
      const rowBytes = Math.max(data.bytes[row], 0);
      if (data.bytes[row] >= 0) {
        bytesSum += data.bytes[row];
        bytesCount++;
      }
      const ipStat = byIp[data.ip[row]];
      ipStat.bytes += rowBytes;
      ipStat.requests++;
      addBytes(ipStat.uas, data.ua[row], rowBytes);
      const countryStat = byCountry[data.country[row]];
      countryStat.bytes += rowBytes;
      countryStat.requests++;
      addBytes(countryStat.ips, data.ip[row], rowBytes);
      const cls = Math.trunc(data.status[row] / 100);
      if (cls >= 1 && cls <= 5) statusTotals[cls]++;
    }
    return { matched, byIp, byCountry, bytesSum, bytesCount, statusTotals };
  }

  function countField(data, field, f, shardIndex, shardCount) {
    const start = shardIndex || 0;
    const step = shardCount || 1;
    const n = data.timeMs.length;
    const dict = dictFor(data, field);
    if (dict) {
      const dense = new Array(dict.values.length).fill(0);
      for (let row = start; row < n; row += step) {
        if (matches(data, row, f, field)) dense[columnValue(data, field, row)]++;
      }
      const counts = [];
      let distinct = 0;
      for (let key = 0; key < dense.length; key++) {
        if (dense[key] > 0) {
          distinct++;
          counts.push([key, dense[key]]);
        }
      }
      return { counts, distinct };
    }
    const counts = new Map();
    for (let row = start; row < n; row += step) {
      if (!matches(data, row, f, field)) continue;
      const key = field === 'statusClass'
        ? Math.trunc(data.status[row] / 100)
        : columnValue(data, field, row);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return { counts: Array.from(counts.entries()), distinct: counts.size };
  }

  function selectedValues(field, f) {
    if (field === 'statusClass') {
      return Array.from(f.statusClass).sort((a, b) => a - b).map(String);
    }
    return f.selected[field] || [];
  }

  function selectFacetFromCounts(data, field, f, counted) {
    const focused = f.facetFocus === field && f.facetQuery !== '';
    const base = focused ? 60 : 12;
    const requested = f.facetLimits[field];
    const limit = Math.max(requested == null ? base : requested, base);
    const dict = dictFor(data, field);
    const entries = [];
    for (const [key, count] of counted.counts) {
      const value = dict ? (dict.values[key] == null ? String(key) : dict.values[key]) : String(key);
      if (focused && value.toLowerCase().indexOf(f.facetQuery) === -1) continue;
      entries.push({ value, count, key: String(key), numKey: key });
    }
    entries.sort((a, b) => b.count - a.count
      || compareText(a.value, b.value)
      || (a.numKey < b.numKey ? -1 : a.numKey > b.numKey ? 1 : 0));
    const values = entries.slice(0, limit).map(({ value, count, key }) => ({ value, count, key }));
    const seen = new Set(values.map((entry) => entry.value));
    for (const value of selectedValues(field, f)) {
      if (seen.has(value)) continue;
      seen.add(value);
      values.push({ key: value, value, count: 0 });
    }
    values.sort((a, b) => b.count - a.count || compareText(a.value, b.value));
    return { values: values.slice(0, limit), distinct: counted.distinct };
  }

  function facetValues(data, field, f) {
    return selectFacetFromCounts(data, field, f, countField(data, field, f));
  }

  function sortedUas(data, uas) {
    const result = [];
    for (const [id, bytes] of uas) result.push({ ua: dictValue(data.dictUa, id), bytes });
    result.sort((a, b) => b.bytes - a.bytes || compareText(a.ua, b.ua));
    return result;
  }

  function sortedIps(data, ips) {
    const result = [];
    for (const [id, bytes] of ips) result.push({ ip: dictValue(data.dictIp, id), bytes });
    result.sort((a, b) => b.bytes - a.bytes || compareText(a.ip, b.ip));
    return result;
  }

  function share(bytes, total) {
    return total === 0 ? 0 : bytes / total;
  }

  function bandwidthOf(data, byIp) {
    let totalBytes = 0;
    for (const stat of byIp) totalBytes += stat.bytes;
    const candidates = [];
    for (let id = 0; id < byIp.length; id++) {
      if (byIp[id].requests > 0) candidates.push([id, byIp[id].bytes]);
    }
    candidates.sort((a, b) => b[1] - a[1]
      || compareText(dictValue(data.dictIp, a[0]), dictValue(data.dictIp, b[0])));
    const leaders = candidates.slice(0, 5).map(([id, bytes]) => {
      const stat = byIp[id];
      const countryId = data.countryByIp && data.countryByIp[id] != null ? data.countryByIp[id] : 0;
      return {
        ip: dictValue(data.dictIp, id),
        country: data.countryCodes && data.countryCodes[countryId] != null ? data.countryCodes[countryId] : '',
        countryName: dictValue(data.dictCountry, countryId),
        bytes,
        requests: stat.requests,
        share: share(bytes, totalBytes),
        uas: sortedUas(data, stat.uas),
        ips: [],
      };
    });
    return { totalBytes, leaders };
  }

  function countryBandwidthOf(data, byCountry) {
    let totalBytes = 0;
    const leaders = [];
    for (let id = 0; id < byCountry.length; id++) {
      const stat = byCountry[id];
      if (stat.requests === 0) continue;
      const name = dictValue(data.dictCountry, id);
      if (name === 'Unknown') continue;
      totalBytes += stat.bytes;
      leaders.push({
        ip: '',
        country: data.countryCodes && data.countryCodes[id] != null ? data.countryCodes[id] : '',
        countryName: name,
        bytes: stat.bytes,
        requests: stat.requests,
        share: 0,
        uas: [],
        ips: sortedIps(data, stat.ips),
      });
    }
    for (const leader of leaders) leader.share = share(leader.bytes, totalBytes);
    leaders.sort((a, b) => b.bytes - a.bytes || compareText(a.countryName, b.countryName));
    return { totalBytes, leaders: leaders.slice(0, 5) };
  }

  function average(bytesSum, bytesCount) {
    if (bytesCount === 0) return 0;
    const quotient = Math.trunc(bytesSum / bytesCount);
    const remainder = bytesSum % bytesCount;
    return remainder * 2 >= bytesCount ? quotient + 1 : quotient;
  }

  function buildRow(data, row, lib) {
    const context = lib || globalRoot.AL;
    const formatTime = context && typeof context.formatTime === 'function' ? context.formatTime : null;
    const rawLine = context && typeof context.rawLine === 'function' ? context.rawLine : null;
    const countryId = data.country[row];
    return {
      index: row,
      time: formatTime ? formatTime(data, row) : '-',
      ip: dictValue(data.dictIp, data.ip[row]),
      country: data.countryCodes && data.countryCodes[countryId] != null ? data.countryCodes[countryId] : '',
      countryName: dictValue(data.dictCountry, countryId),
      method: dictValue(data.dictMethod, data.method[row]),
      status: data.status[row] === 0 ? '-' : String(data.status[row]),
      bytes: data.bytes[row] < 0 ? '-' : String(data.bytes[row]),
      path: dictValue(data.dictPath, data.path[row]),
      referer: dictValue(data.dictReferer, data.referer[row]),
      ua: dictValue(data.dictUa, data.ua[row]),
      raw: rawLine ? rawLine(data, row) : '',
    };
  }

  function runQuery(data, params) {
    const started = now();
    const f = compile(data, params);
    const scan = scanRows(data, f);
    const facets = {};
    for (const field of FACET_FIELDS) facets[field] = facetValues(data, field, f);

    if (f.sort !== 'time') {
      const field = f.sort;
      scan.matched.sort((a, b) => {
        const av = columnValue(data, field, a);
        const bv = columnValue(data, field, b);
        const cmp = av === bv ? a - b : av < bv ? -1 : 1;
        return f.asc ? cmp : -cmp;
      });
    }

    const lib = globalRoot.AL;
    const rows = scan.matched.slice(f.offset, f.offset + f.limit).map((row) => buildRow(data, row, lib));

    return {
      total: scan.matched.length,
      facets,
      rows,
      bandwidth: bandwidthOf(data, scan.byIp),
      countryBandwidth: countryBandwidthOf(data, scan.byCountry),
      stats: {
        bytesSum: scan.bytesSum,
        bytesAvg: average(scan.bytesSum, scan.bytesCount),
        bytes_count: scan.bytesCount,
        statusTotals: scan.statusTotals,
      },
      elapsedMs: Math.floor(now() - started),
    };
  }

  return { runQuery, _internals: {
    FACET_FIELDS, compile, matches, columnValue, countField,
    selectFacetFromCounts, buildRow, bandwidthOf, countryBandwidthOf,
    average, makeAgg, addBytes, dictValue, compareText,
  } };
});
