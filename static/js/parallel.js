(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AL = Object.assign(root.AL || {}, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const globalRoot = typeof globalThis !== 'undefined' ? globalThis : this;

  function now() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  function internals() {
    const lib = globalRoot.AL;
    const api = lib && lib._internals;
    if (!api) throw new Error('AL query internals are unavailable');
    return api;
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

  function facetValue(data, field, key) {
    const dict = dictFor(data, field);
    return String(dict && dict.values[key] != null ? dict.values[key] : key);
  }

  function facetLimit(field, f) {
    const focused = f.facetFocus === field && f.facetQuery !== '';
    const base = focused ? 60 : 12;
    const requested = f.facetLimits[field];
    return Math.max(requested == null ? base : requested, base);
  }

  function compareRows(data, f, columnValue) {
    return (a, b) => {
      const av = columnValue(data, f.sort, a);
      const bv = columnValue(data, f.sort, b);
      const cmp = av === bv ? a - b : av < bv ? -1 : 1;
      return f.asc ? cmp : -cmp;
    };
  }

  function shardFacet(data, field, f, api, index, count) {
    const counted = api.countField(data, field, f, index, count);
    const allKeys = new Uint32Array(counted.counts.length);
    const allCounts = new Uint32Array(counted.counts.length);
    const focused = f.facetFocus === field && f.facetQuery !== '';
    const limit = facetLimit(field, f);
    const kept = [];
    for (let i = 0; i < counted.counts.length; i++) {
      const entry = counted.counts[i];
      allKeys[i] = entry[0];
      allCounts[i] = entry[1];
      const value = facetValue(data, field, entry[0]);
      if (focused && value.toLowerCase().indexOf(f.facetQuery) === -1) continue;
      kept.push(entry);
    }
    kept.sort((a, b) => b[1] - a[1]
      || api.compareText(facetValue(data, field, a[0]), facetValue(data, field, b[0]))
      || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const size = Math.min(limit, kept.length);
    const topKeys = new Uint32Array(size);
    const topCounts = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      topKeys[i] = kept[i][0];
      topCounts[i] = kept[i][1];
    }
    return {
      allKeys,
      allCounts,
      top: { keys: topKeys, counts: topCounts },
      floor: kept.length > limit ? kept[limit][1] : 0,
    };
  }

  function sparseAgg(bytes, requests) {
    const ids = [];
    for (let id = 0; id < requests.length; id++) if (requests[id] > 0) ids.push(id);
    const out = {
      ids: new Uint32Array(ids.length),
      bytes: new Float64Array(ids.length),
      requests: new Uint32Array(ids.length),
    };
    for (let i = 0; i < ids.length; i++) {
      out.ids[i] = ids[i];
      out.bytes[i] = bytes[ids[i]];
      out.requests[i] = requests[ids[i]];
    }
    return out;
  }

  function detailIds(bytes, requests, dict, api, limit, skipUnknown) {
    const candidates = [];
    for (let id = 0; id < requests.length; id++) {
      if (requests[id] === 0) continue;
      if (skipUnknown && api.dictValue(dict, id) === 'Unknown') continue;
      candidates.push(id);
    }
    candidates.sort((a, b) => bytes[b] - bytes[a]
      || api.compareText(api.dictValue(dict, a), api.dictValue(dict, b)));
    if (candidates.length <= limit) return candidates;
    const threshold = bytes[candidates[limit]];
    const result = [];
    for (const id of candidates) {
      if (bytes[id] < threshold) break;
      result.push(id);
    }
    return result;
  }

  function plainNumbers(map) {
    const out = {};
    for (const [key, value] of map) out[key] = value;
    return out;
  }

  function pairsOf(map, stride) {
    const ids = new Uint32Array(map.size);
    const detailIds = new Uint32Array(map.size);
    const bytes = new Float64Array(map.size);
    let i = 0;
    for (const [key, value] of map) {
      ids[i] = Math.floor(key / stride);
      detailIds[i] = key % stride;
      bytes[i] = value;
      i++;
    }
    return { ids, detailIds, bytes };
  }

  function detailOf(pairs, leaders, bytes, requests, detailKey) {
    const byId = new Map();
    for (let i = 0; i < pairs.ids.length; i++) {
      const id = pairs.ids[i];
      if (!leaders.includes(id)) continue;
      let target = byId.get(id);
      if (!target) {
        target = new Map();
        byId.set(id, target);
      }
      target.set(pairs.detailIds[i], (target.get(pairs.detailIds[i]) || 0) + pairs.bytes[i]);
    }
    return leaders.map((id) => ({
      id,
      bytes: bytes[id],
      requests: requests[id],
      [detailKey]: plainNumbers(byId.get(id) || new Map()),
    }));
  }

  function queryShard(data, params, shardIndex, shardCount) {
    const api = internals();
    const f = api.compile(data, params);
    const index = shardIndex || 0;
    const count = shardCount || 1;
    const n = data.timeMs.length;
    const matched = [];
    const ipBytes = new Float64Array(data.dictIp.values.length);
    const ipRequests = new Uint32Array(data.dictIp.values.length);
    const countryBytes = new Float64Array(data.dictCountry.values.length);
    const countryRequests = new Uint32Array(data.dictCountry.values.length);
    let bytesSum = 0;
    let bytesCount = 0;
    const statusTotals = [0, 0, 0, 0, 0, 0];

    for (let k = index; k < n; k += count) {
      const row = f.sort === 'time' ? data.order[f.asc ? k : n - 1 - k] : k;
      if (!api.matches(data, row, f, null)) continue;
      matched.push(row);
      const rawBytes = data.bytes[row];
      if (rawBytes >= 0) {
        bytesSum += rawBytes;
        bytesCount++;
      }
      const rowBytes = Math.max(rawBytes, 0);
      const ipId = data.ip[row];
      ipBytes[ipId] += rowBytes;
      ipRequests[ipId]++;
      const countryId = data.country[row];
      countryBytes[countryId] += rowBytes;
      countryRequests[countryId]++;
      const cls = Math.trunc(data.status[row] / 100);
      if (cls >= 1 && cls <= 5) statusTotals[cls]++;
    }
    if (f.sort !== 'time') matched.sort(compareRows(data, f, api.columnValue));

    const uaCount = data.dictUa.values.length;
    const ipCount = data.dictIp.values.length;
    const ipUa = new Map();
    const countryIp = new Map();
    for (const row of matched) {
      const ipId = data.ip[row];
      const countryId = data.country[row];
      const rowBytes = Math.max(data.bytes[row], 0);
      const ipUaKey = ipId * uaCount + data.ua[row];
      ipUa.set(ipUaKey, (ipUa.get(ipUaKey) || 0) + rowBytes);
      const countryIpKey = countryId * ipCount + ipId;
      countryIp.set(countryIpKey, (countryIp.get(countryIpKey) || 0) + rowBytes);
    }
    const ipPairs = pairsOf(ipUa, uaCount);
    const countryPairs = pairsOf(countryIp, ipCount);
    const ipLeaders = detailIds(ipBytes, ipRequests, data.dictIp, api, 5, false);
    const countryLeaders = detailIds(countryBytes, countryRequests, data.dictCountry, api, 5, true);
    const ipDetail = detailOf(ipPairs, ipLeaders, ipBytes, ipRequests, 'uas');
    const countryDetail = detailOf(countryPairs, countryLeaders, countryBytes, countryRequests, 'ips');

    const facetCounts = {};
    for (const field of api.FACET_FIELDS) {
      facetCounts[field] = shardFacet(data, field, f, api, index, count);
    }
    const byIp = sparseAgg(ipBytes, ipRequests);
    const byCountry = sparseAgg(countryBytes, countryRequests);
    return {
      total: matched.length,
      matchedTop: Uint32Array.from(matched.slice(0, f.offset + f.limit)),
      facetCounts,
      byIpIds: byIp.ids,
      byIpBytes: byIp.bytes,
      byIpRequests: byIp.requests,
      byCountryIds: byCountry.ids,
      byCountryBytes: byCountry.bytes,
      byCountryRequests: byCountry.requests,
      ipPairs,
      countryPairs,
      ipDetail,
      countryDetail,
      bytesSum,
      bytesCount,
      statusTotals,
    };
  }

  function mergeMatched(partials, compare, needed) {
    const heads = partials.map((part) => ({ rows: part.matchedTop, pos: 0 }));
    const heap = [];
    const before = (a, b) => compare(heads[a].rows[heads[a].pos], heads[b].rows[heads[b].pos]) < 0;
    const push = (value) => {
      heap.push(value);
      let i = heap.length - 1;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (!before(heap[i], heap[parent])) break;
        const temp = heap[i];
        heap[i] = heap[parent];
        heap[parent] = temp;
        i = parent;
      }
    };
    const pop = () => {
      const top = heap[0];
      const last = heap.pop();
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          const left = i * 2 + 1;
          const right = left + 1;
          let smallest = i;
          if (left < heap.length && before(heap[left], heap[smallest])) smallest = left;
          if (right < heap.length && before(heap[right], heap[smallest])) smallest = right;
          if (smallest === i) break;
          const temp = heap[i];
          heap[i] = heap[smallest];
          heap[smallest] = temp;
          i = smallest;
        }
      }
      return top;
    };

    for (let i = 0; i < heads.length; i++) {
      if (heads[i].pos < heads[i].rows.length) push(i);
    }
    const result = [];
    while (heap.length && result.length < needed) {
      const i = pop();
      result.push(heads[i].rows[heads[i].pos++]);
      if (heads[i].pos < heads[i].rows.length) push(i);
    }
    return result;
  }

  function topEntries(entries, data, field, f, api, limit) {
    const focused = f.facetFocus === field && f.facetQuery !== '';
    const compare = (a, b) => b[1] - a[1]
      || api.compareText(facetValue(data, field, a[0]), facetValue(data, field, b[0]))
      || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    const best = [];
    for (const entry of entries) {
      const value = facetValue(data, field, entry[0]);
      if (focused && value.toLowerCase().indexOf(f.facetQuery) === -1) continue;
      if (best.length === limit && compare(entry, best[best.length - 1]) >= 0) continue;
      let at = best.length;
      while (at > 0 && compare(entry, best[at - 1]) < 0) at--;
      if (best.length === limit) best.pop();
      best.splice(at, 0, entry);
    }
    return best;
  }

  function mergeFacet(data, field, f, api, partials) {
    const all = new Set();
    let truncated = false;
    for (const part of partials) {
      const payload = part.facetCounts[field];
      for (let i = 0; i < payload.allKeys.length; i++) all.add(payload.allKeys[i]);
      if (payload.floor !== 0) truncated = true;
    }
    const merged = new Map();
    for (const part of partials) {
      const payload = part.facetCounts[field];
      const keys = truncated ? payload.allKeys : payload.top.keys;
      const values = truncated ? payload.allCounts : payload.top.counts;
      for (let i = 0; i < keys.length; i++) {
        merged.set(keys[i], (merged.get(keys[i]) || 0) + values[i]);
      }
    }
    const entries = topEntries(merged, data, field, f, api, facetLimit(field, f));
    return api.selectFacetFromCounts(data, field, f, { counts: entries, distinct: all.size });
  }

  function mergeAggregates(partials, idKey, bytesKey, requestsKey, length) {
    const bytes = new Float64Array(length);
    const requests = new Uint32Array(length);
    for (const part of partials) {
      const ids = part[idKey];
      const partBytes = part[bytesKey];
      const partRequests = part[requestsKey];
      for (let i = 0; i < ids.length; i++) {
        bytes[ids[i]] += partBytes[i];
        requests[ids[i]] += partRequests[i];
      }
    }
    const stats = [];
    for (let id = 0; id < length; id++) {
      stats.push({ bytes: bytes[id], requests: requests[id], uas: new Map(), ips: new Map() });
    }
    return stats;
  }

  function leaderIds(bytes, requests, dict, api, limit, skipUnknown) {
    const candidates = [];
    for (let id = 0; id < requests.length; id++) {
      if (requests[id] === 0) continue;
      if (skipUnknown && api.dictValue(dict, id) === 'Unknown') continue;
      candidates.push(id);
    }
    candidates.sort((a, b) => bytes[b] - bytes[a]
      || api.compareText(api.dictValue(dict, a), api.dictValue(dict, b)));
    return candidates.slice(0, limit);
  }

  function mergeShards(partials, data, params, startedAt) {
    const api = internals();
    const f = api.compile(data, params);
    const needed = f.offset + f.limit;
    let total = 0;
    let bytesSum = 0;
    let bytesCount = 0;
    const statusTotals = [0, 0, 0, 0, 0, 0];
    for (const part of partials) {
      total += part.total;
      bytesSum += part.bytesSum;
      bytesCount += part.bytesCount;
      for (let cls = 1; cls <= 5; cls++) statusTotals[cls] += part.statusTotals[cls];
    }

    const matched = mergeMatched(partials, compareRows(data, f, api.columnValue), needed);
    const facets = {};
    for (const field of api.FACET_FIELDS) facets[field] = mergeFacet(data, field, f, api, partials);

    const byIp = mergeAggregates(partials, 'byIpIds', 'byIpBytes', 'byIpRequests', data.dictIp.values.length);
    const byCountry = mergeAggregates(partials, 'byCountryIds', 'byCountryBytes', 'byCountryRequests', data.dictCountry.values.length);
    const ipLeaders = leaderIds(byIp.map((s) => s.bytes), byIp.map((s) => s.requests), data.dictIp, api, 5, false);
    const countryLeaders = leaderIds(byCountry.map((s) => s.bytes), byCountry.map((s) => s.requests), data.dictCountry, api, 5, true);
    const leaderIps = new Set(ipLeaders);
    const leaderCountries = new Set(countryLeaders);
    for (const part of partials) {
      const ipPairs = part.ipPairs;
      for (let i = 0; i < ipPairs.ids.length; i++) {
        if (leaderIps.has(ipPairs.ids[i])) {
          api.addBytes(byIp[ipPairs.ids[i]].uas, ipPairs.detailIds[i], ipPairs.bytes[i]);
        }
      }
      const countryPairs = part.countryPairs;
      for (let i = 0; i < countryPairs.ids.length; i++) {
        if (leaderCountries.has(countryPairs.ids[i])) {
          api.addBytes(byCountry[countryPairs.ids[i]].ips, countryPairs.detailIds[i], countryPairs.bytes[i]);
        }
      }
    }

    const rows = matched.slice(f.offset, needed).map((row) => api.buildRow(data, row));
    return {
      total,
      facets,
      rows,
      bandwidth: api.bandwidthOf(data, byIp),
      countryBandwidth: api.countryBandwidthOf(data, byCountry),
      stats: {
        bytesSum,
        bytesAvg: api.average(bytesSum, bytesCount),
        bytes_count: bytesCount,
        statusTotals,
      },
      elapsedMs: Math.floor(now() - (startedAt == null ? 0 : startedAt)),
    };
  }

  return { queryShard, mergeShards };
});
