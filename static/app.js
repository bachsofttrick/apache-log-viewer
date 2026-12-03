'use strict';

const FACETS = [
  { key: 'ip', label: 'Client IP' },
  { key: 'country', label: 'Country' },
  { key: 'method', label: 'Method' },
  { key: 'status', label: 'Status code' },
  { key: 'path', label: 'Request path' },
  { key: 'referer', label: 'Referrer' },
  { key: 'ua', label: 'User agent' },
];

const COLUMNS = [
  { key: 'time', label: 'Time' },
  { key: 'ip', label: 'Client IP' },
  { key: 'country', label: 'Country' },
  { key: 'method', label: 'Method' },
  { key: 'status', label: 'Status' },
  { key: 'bytes', label: 'Bytes' },
  { key: 'path', label: 'Path' },
  { key: 'referer', label: 'Referrer' },
  { key: 'ua', label: 'User agent' },
];

const nf = new Intl.NumberFormat('en-US');
const emptyFilters = () => ({
  q: '', ip: [], method: [], status: [], path: [], referer: [], ua: [], country: [],
  statusClass: [], dateFrom: '', dateTo: '', bytesMin: '', bytesMax: '',
});
const state = {
  filters: emptyFilters(),
  sort: 'time',
  dir: 'desc',
  offset: 0,
  limit: 50,
  facetFocus: '',
  facetQueries: {},
  datasetId: null,
  meta: null,
  result: null,
  expanded: null,
};

const countryAvailable = () => Boolean(state.meta && state.meta.country_available);
const visibleFacets = () => countryAvailable() ? FACETS : FACETS.filter((facet) => facet.key !== 'country');
const visibleColumns = () => countryAvailable() ? COLUMNS : COLUMNS.filter((column) => column.key !== 'country');

const $ = (id) => document.getElementById(id);
const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (value, max = 90) => {
  const text = String(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
};
const prettyBytes = (n) => {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`;
  return `${n} B`;
};

let requestId = 0;
let activeUpload = null;
let debounceTimer = null;
let focusRestore = null;

function dateToEpoch(dateStr, endOfDay) {
  if (!dateStr || !state.meta) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  const epoch = utc - state.meta.tz_offset_min * 60000;
  return Number.isFinite(epoch) ? epoch : null;
}

function numberOrNull(value) {
  if (value === '' || value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function queryParams() {
  const f = state.filters;
  return {
    q: f.q,
    ip: [...f.ip], method: [...f.method], status: [...f.status],
    path: [...f.path], referer: [...f.referer], ua: [...f.ua], country: [...f.country],
    statusClass: f.statusClass.map(Number),
    dateFrom: dateToEpoch(f.dateFrom, false),
    dateTo: dateToEpoch(f.dateTo, true),
    bytesMin: numberOrNull(f.bytesMin),
    bytesMax: numberOrNull(f.bytesMax),
    sort: state.sort,
    dir: state.dir,
    offset: state.offset,
    limit: state.limit,
    facetFocus: state.facetFocus,
    facetQuery: state.facetQueries[state.facetFocus] || '',
  };
}

function query() {
  if (state.datasetId == null) return;
  const id = ++requestId;
  $('loadingOverlay').classList.add('active');
  fetch(`/api/datasets/${encodeURIComponent(state.datasetId)}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(queryParams()),
  }).then((response) => {
    if (!response.ok) {
      return response.json().catch(() => ({})).then((body) => {
        throw new Error(body.error || `HTTP ${response.status}`);
      });
    }
    return response.json();
  }).then((result) => {
    if (id !== requestId) return;
    $('loadingOverlay').classList.remove('active');
    state.result = result;
    render();
  }).catch((error) => {
    if (id !== requestId) return;
    $('loadingOverlay').classList.remove('active');
    $('resultSummary').textContent = `Query failed: ${error.message}`;
  });
}

function scheduleQuery(delay = 220) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(query, delay);
}

function showProgress(phase, pct, detail) {
  $('progress').hidden = false;
  const bar = $('progressBar');
  bar.classList.toggle('indeterminate', pct == null);
  bar.style.width = pct == null ? '' : `${pct}%`;
  $('progressLabel').textContent = `${phase}: ${detail}`;
}

function hideProgress() {
  $('progress').hidden = true;
  $('progressBar').classList.remove('indeterminate');
}

function errorText(text) {
  try {
    const body = JSON.parse(text);
    if (body && body.error) return body.error;
  } catch (error) {
    return text || 'Unknown error';
  }
  return text || 'Unknown error';
}

function loadFiles(fileList) {
  const files = [...fileList].filter((file) => file && file.size !== undefined);
  if (!files.length) return;
  files.sort((a, b) => a.name.localeCompare(b.name));
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const label = files.length === 1 ? files[0].name : `${files[0].name} + ${files.length - 1} more`;
  requestId++;
  if (activeUpload) activeUpload.abort();
  state.datasetId = null;
  state.meta = null;
  state.result = null;
  state.filters = emptyFilters();
  state.facetQueries = {};
  state.facetFocus = '';
  state.sort = 'time';
  state.dir = 'desc';
  state.offset = 0;
  state.expanded = null;
  for (const inputId of ['globalSearch', 'dateFrom', 'dateTo', 'bytesMin', 'bytesMax']) $(inputId).value = '';
  $('viewer').hidden = true;
  $('topbarStats').innerHTML = '';
  $('fileInfo').textContent = `Uploading ${label}...`;
  $('dropTitle').textContent = `${label} · ${prettyBytes(totalBytes)}`;
  $('dropHint').textContent = 'Files are parsed on the server and kept in memory for this session.';

  const form = new FormData();
  for (const file of files) form.append('files', file, file.name);

  const xhr = new XMLHttpRequest();
  activeUpload = xhr;
  xhr.open('POST', '/api/datasets');
  xhr.upload.onprogress = (event) => {
    if (xhr !== activeUpload) return;
    if (!event.lengthComputable) {
      showProgress('Uploading files', null, label);
      return;
    }
    const pct = event.total ? Math.round(event.loaded / event.total * 100) : 0;
    showProgress('Uploading files', pct, `${prettyBytes(event.loaded)} / ${prettyBytes(event.total)}`);
  };
  xhr.onload = () => {
    if (xhr !== activeUpload) return;
    activeUpload = null;
    if (xhr.status < 200 || xhr.status >= 300) {
      hideProgress();
      $('fileInfo').textContent = `Upload failed: ${errorText(xhr.responseText)}`;
      return;
    }
    let meta;
    try {
      meta = JSON.parse(xhr.responseText);
    } catch (error) {
      hideProgress();
      $('fileInfo').textContent = `Upload failed: ${error.message}`;
      return;
    }
    state.datasetId = meta.id;
    state.meta = meta;
    renderMeta();
    const logDate = (ms) => new Date(ms + meta.tz_offset_min * 60000).toISOString().slice(0, 10);
    if (meta.min_time && meta.max_time) {
      state.filters.dateFrom = logDate(meta.min_time);
      state.filters.dateTo = logDate(meta.max_time);
      $('dateFrom').value = state.filters.dateFrom;
      $('dateTo').value = state.filters.dateTo;
    }
    $('dropTitle').textContent = `${meta.name} is loaded`;
    $('dropHint').textContent = 'Choose files to replace this set.';
    showProgress('Ready', 100, `${nf.format(meta.total_lines)} lines in ${meta.elapsed_ms} ms`);
    setTimeout(() => { if (state.datasetId === meta.id) hideProgress(); }, 500);
    $('viewer').hidden = false;
    query();
  };
  xhr.onerror = () => {
    if (xhr !== activeUpload) return;
    activeUpload = null;
    hideProgress();
    $('fileInfo').textContent = 'Could not upload files: network error';
  };
  xhr.onabort = () => {
    if (xhr === activeUpload) activeUpload = null;
  };
  showProgress('Uploading files', null, label);
  xhr.send(form);
}

function renderMeta() {
  const m = state.meta;
  const fileLabel = m.file_count > 1 ? ` · ${m.file_count} files` : '';
  const countryNote = m.country_available ? '' : ` · country data unavailable${m.countryError ? `: ${short(m.countryError, 60)}` : ''}`;
  $('fileInfo').textContent = `${m.name}${fileLabel} · ${nf.format(m.total_lines)} lines · ${prettyBytes(m.size)} · ${m.parse_errors ? `${nf.format(m.parse_errors)} unparsed lines` : 'all lines parsed'}${countryNote}`;
  const stats = [
    ['Distinct IPs', nf.format(m.distinct.ip)],
    ['Distinct paths', nf.format(m.distinct.path)],
    ['User agents', nf.format(m.distinct.ua)],
  ];
  if (m.country_available) stats.splice(1, 0, ['Countries', nf.format(m.distinct.country)]);
  $('topbarStats').innerHTML = stats.map(([label, value]) => `<span class="stat-pill">${label} <strong>${value}</strong></span>`).join('');
}

function renderStatusClasses() {
  const values = state.result.facets.statusClass.values;
  const selected = new Set(state.filters.statusClass);
  $('statusClasses').innerHTML = [2, 3, 4, 5].map((cls) => {
    const found = values.find((v) => v.key === String(cls));
    const count = found ? found.count : 0;
    return `<button class="class-toggle" type="button" data-class="${cls}" aria-pressed="${selected.has(String(cls))}">${cls}xx <span class="count">${nf.format(count)}</span></button>`;
  }).join('');
}

function renderFacets() {
  const container = $('facets');
  const active = document.activeElement;
  if (active && active.matches('.facet-search')) {
    focusRestore = { facet: active.dataset.facet, caret: active.selectionStart };
  }
  const scrollPositions = new Map();
  for (const list of container.querySelectorAll('.facet-values')) {
    scrollPositions.set(list.dataset.facet, list.scrollTop);
  }

  container.innerHTML = visibleFacets().map(({ key, label }) => {
    const info = state.result.facets[key];
    const selected = new Set(state.filters[key]);
    const searchValue = state.facetQueries[key] || '';
    const values = info.values.map((v) => {
      const isSelected = selected.has(v.value);
      return `<button class="facet-value" type="button" data-facet="${key}" data-value="${esc(v.value)}" aria-pressed="${isSelected}" title="${esc(v.value)}">` +
        `<span class="box">${isSelected ? '✓' : ''}</span><span class="label">${esc(v.value === '' ? '(empty)' : v.value)}</span><span class="count">${nf.format(v.count)}</span></button>`;
    }).join('');
    return `<div class="facet">
      <div class="facet-head"><span class="facet-title">${label}</span><span class="facet-meta">${nf.format(info.distinct)} distinct${selected.size ? ` · ${selected.size} selected` : ''}</span></div>
      <input class="facet-search" type="search" data-facet="${key}" value="${esc(searchValue)}" placeholder="Find a value to filter..." autocomplete="off">
      <div class="facet-values" data-facet="${key}">${values || '<span class="facet-empty">No values in current selection</span>'}</div>
    </div>`;
  }).join('');

  for (const [facet, scrollTop] of scrollPositions) {
    const list = container.querySelector(`.facet-values[data-facet="${facet}"]`);
    if (list) list.scrollTop = scrollTop;
  }
  if (focusRestore) {
    const input = container.querySelector(`.facet-search[data-facet="${focusRestore.facet}"]`);
    if (input) {
      input.focus();
      input.setSelectionRange(focusRestore.caret, focusRestore.caret);
    }
    focusRestore = null;
  }
}

function collectActiveFilters() {
  const f = state.filters;
  const chips = [];
  if (f.q) chips.push({ label: `Search: ${short(f.q, 40)}`, remove: () => { f.q = ''; $('globalSearch').value = ''; } });
  for (const facet of visibleFacets()) {
    for (const value of f[facet.key]) {
      const captured = value;
      chips.push({ label: `${facet.label}: ${short(value, 40)}`, remove: () => {
        f[facet.key] = f[facet.key].filter((v) => v !== captured);
      } });
    }
  }
  for (const cls of f.statusClass) {
    const captured = cls;
    chips.push({ label: `${cls}xx responses`, remove: () => { f.statusClass = f.statusClass.filter((v) => v !== captured); } });
  }
  if (f.dateFrom || f.dateTo) {
    chips.push({ label: `Date: ${f.dateFrom || 'any'} → ${f.dateTo || 'any'}`, remove: () => {
      f.dateFrom = f.dateTo = '';
      $('dateFrom').value = $('dateTo').value = '';
    } });
  }
  if (f.bytesMin || f.bytesMax) {
    chips.push({ label: `Bytes: ${f.bytesMin || '0'} → ${f.bytesMax || 'any'}`, remove: () => {
      f.bytesMin = f.bytesMax = '';
      $('bytesMin').value = $('bytesMax').value = '';
    } });
  }
  return chips;
}

function renderActiveFilters() {
  const chips = collectActiveFilters();
  const el = $('activeFilters');
  el.hidden = chips.length === 0;
  el.innerHTML = chips.length
    ? `<span class="active-label">Active</span>` + chips.map((chip, i) => `<span class="chip"><span title="${esc(chip.label)}">${esc(chip.label)}</span><button type="button" data-chip="${i}" aria-label="Remove filter">×</button></span>`).join('')
    : '';
  el.onclick = (event) => {
    const btn = event.target.closest('[data-chip]');
    if (!btn) return;
    chips[Number(btn.dataset.chip)].remove();
    state.offset = 0;
    query();
  };
}

function bwTags(items, labelOf, max) {
  const tags = items.slice(0, 3).map((item) =>
    `<span class="bw-tag">${esc(short(labelOf(item), max))} <span class="oc-num">${esc(prettyBytes(item.bytes))}</span></span>`).join('');
  const more = items.length > 3 ? `<span class="bw-more">+${items.length - 3} more</span>` : '';
  return tags + more;
}

function bwCells(leader, tags) {
  const share = (leader.share * 100).toFixed(1);
  return `<td class="oc-num">${esc(prettyBytes(leader.bytes))}</td><td class="oc-num">${nf.format(leader.requests)}</td>` +
    `<td><span class="share-cell">${share}%<span class="share-bar"><span style="width: ${(leader.share * 100).toFixed(2)}%"></span></span></span></td>` +
    `<td class="bw-tags">${tags}</td>`;
}

function renderBandwidth() {
  const leaders = state.result.bandwidth.leaders;
  const showCountry = countryAvailable();
  $('bwCountryHead').hidden = !showCountry;
  $('bandwidthEmpty').hidden = leaders.length > 0;
  $('bandwidthBody').innerHTML = leaders.map((leader, rank) => {
    const countryCell = showCountry
      ? `<td title="${esc(leader.countryName)}">${esc(leader.country || leader.countryName)}</td>` : '';
    return `<tr><td class="oc-num">${rank + 1}</td><td class="cell-ip">${esc(short(leader.ip, 24))}</td>${countryCell}` +
      bwCells(leader, bwTags(leader.uas, (ua) => ua.ua, 60)) + '</tr>';
  }).join('');
}

function renderCountryBandwidth() {
  const panel = $('countryBandwidthPanel');
  panel.hidden = !countryAvailable();
  if (panel.hidden) return;
  const leaders = state.result.countryBandwidth.leaders;
  $('countryBandwidthEmpty').hidden = leaders.length > 0;
  $('countryBandwidthBody').innerHTML = leaders.map((leader, rank) =>
    `<tr><td class="oc-num">${rank + 1}</td><td title="${esc(leader.countryName)}">${esc(leader.country || leader.countryName)}</td>` +
    bwCells(leader, bwTags(leader.ips, (ip) => ip.ip, 24)) + '</tr>').join('');
}

function renderHead() {
  $('tableHead').innerHTML = `<tr>${visibleColumns().map((col) => {
    const sorted = state.sort === col.key;
    const arrow = sorted ? (state.dir === 'asc' ? ' ↑' : ' ↓') : '';
    return `<th class="${sorted ? 'sorted' : ''}"><button type="button" data-sort="${col.key}">${col.label}${arrow}</button></th>`;
  }).join('')}</tr>`;
}

function renderRows() {
  const rows = state.result.rows;
  $('emptyState').hidden = rows.length > 0;
  $('tableBody').innerHTML = rows.map((row) => {
    const cls = Number(row.status) >= 100 ? `s${Math.floor(Number(row.status) / 100)}` : '';
    const countryCell = countryAvailable()
      ? `<td title="${esc(row.countryName)}">${esc(row.country || row.countryName)}</td>` : '';
    const cells = [
      `<td class="cell-ip">${esc(short(row.ip, 24))}</td>${countryCell}`,
      `<td>${esc(row.method)}</td>`,
      `<td><span class="status ${cls}">${esc(row.status)}</span></td>`,
      `<td class="oc-num">${esc(row.bytes)}</td>`,
      `<td class="cell-path" title="${esc(row.path)}">${esc(short(row.path))}</td>`,
      `<td title="${esc(row.referer)}">${esc(short(row.referer, 60))}</td>`,
      `<td title="${esc(row.ua)}">${esc(short(row.ua, 60))}</td>`,
    ];
    const expanded = state.expanded === row.index;
    const detail = expanded ? `<tr class="detail-row"><td colspan="${visibleColumns().length}"><pre class="raw-line">${esc(row.raw)}</pre></td></tr>` : '';
    return `<tr class="${expanded ? 'expanded' : ''}" data-index="${row.index}"><td class="cell-time"><button class="expand-btn" type="button" data-expand="${row.index}" aria-label="Show raw line">${expanded ? '▾' : '▸'}</button> ${esc(short(row.time, 19))}</td>${cells.join('')}</tr>${detail}`;
  }).join('');
}

function renderPagination() {
  const total = state.result.total;
  const pages = Math.max(1, Math.ceil(total / state.limit));
  const current = Math.floor(state.offset / state.limit) + 1;
  const first = total ? state.offset + 1 : 0;
  const last = Math.min(state.offset + state.limit, total);
  $('pagination').innerHTML = `
    <span class="page-info">${nf.format(first)}–${nf.format(last)} of ${nf.format(total)} · page ${current}/${pages}</span>
    <select class="input" id="pageSize">
      ${[25, 50, 100, 200].map((n) => `<option value="${n}" ${n === state.limit ? 'selected' : ''}>${n} / page</option>`).join('')}
    </select>
    <button class="btn" type="button" data-page="first" ${current === 1 ? 'disabled' : ''}>«</button>
    <button class="btn" type="button" data-page="prev" ${current === 1 ? 'disabled' : ''}>‹ Prev</button>
    <button class="btn" type="button" data-page="next" ${current >= pages ? 'disabled' : ''}>Next ›</button>
    <button class="btn" type="button" data-page="last" ${current >= pages ? 'disabled' : ''}>»</button>`;
}

function render() {
  const result = state.result;
  $('resultSummary').textContent = `${nf.format(result.total)} matching requests · ${result.elapsedMs} ms`;
  $('stats').innerHTML = [
    ['Bytes served', prettyBytes(result.stats.bytesSum)],
    ['Avg response', prettyBytes(result.stats.bytesAvg)],
    ['2xx', nf.format(result.stats.statusTotals[2])],
    ['3xx', nf.format(result.stats.statusTotals[3])],
    ['4xx', nf.format(result.stats.statusTotals[4])],
    ['5xx', nf.format(result.stats.statusTotals[5])],
  ].map(([label, value]) => `<span class="stat-pill">${label} <strong>${value}</strong></span>`).join('');
  renderStatusClasses();
  renderFacets();
  renderActiveFilters();
  renderBandwidth();
  renderCountryBandwidth();
  renderHead();
  renderRows();
  renderPagination();
}

function resetAndQuery() {
  state.offset = 0;
  state.expanded = null;
  query();
}

$('fileInput').addEventListener('change', (event) => {
  loadFiles(event.target.files);
  event.target.value = '';
});

const dropZone = $('dropZone');
dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  dropZone.classList.add('dragging');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragging'));
dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropZone.classList.remove('dragging');
  loadFiles(event.dataTransfer.files);
});

$('globalSearch').addEventListener('input', (event) => {
  state.filters.q = event.target.value.trim();
  scheduleQuery();
});

for (const id of ['dateFrom', 'dateTo', 'bytesMin', 'bytesMax']) {
  $(id).addEventListener('change', (event) => {
    state.filters[id] = event.target.value;
    resetAndQuery();
  });
}

$('statusClasses').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-class]');
  if (!btn) return;
  const value = btn.dataset.class;
  const selected = state.filters.statusClass;
  state.filters.statusClass = selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value];
  resetAndQuery();
});

$('facets').addEventListener('click', (event) => {
  const btn = event.target.closest('.facet-value');
  if (!btn) return;
  const { facet, value } = btn.dataset;
  const selected = state.filters[facet];
  state.filters[facet] = selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value];
  resetAndQuery();
});

$('facets').addEventListener('input', (event) => {
  if (!event.target.matches('.facet-search')) return;
  const facet = event.target.dataset.facet;
  state.facetQueries[facet] = event.target.value.trim();
  state.facetFocus = facet;
  scheduleQuery(320);
});

$('tableHead').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-sort]');
  if (!btn) return;
  const key = btn.dataset.sort;
  if (state.sort === key) state.dir = state.dir === 'asc' ? 'desc' : 'asc';
  else { state.sort = key; state.dir = key === 'time' ? 'desc' : 'asc'; }
  state.offset = 0;
  query();
});

$('tableBody').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-expand]');
  if (!btn) return;
  const index = Number(btn.dataset.expand);
  state.expanded = state.expanded === index ? null : index;
  renderRows();
});

$('pagination').addEventListener('click', (event) => {
  const btn = event.target.closest('[data-page]');
  if (!btn) return;
  const pages = Math.max(1, Math.ceil(state.result.total / state.limit));
  const current = Math.floor(state.offset / state.limit) + 1;
  const target = { first: 1, prev: current - 1, next: current + 1, last: pages }[btn.dataset.page];
  state.offset = (Math.min(pages, Math.max(1, target)) - 1) * state.limit;
  state.expanded = null;
  query();
});

$('pagination').addEventListener('change', (event) => {
  if (event.target.id !== 'pageSize') return;
  state.limit = Number(event.target.value);
  state.offset = 0;
  query();
});

$('clearAll').addEventListener('click', () => {
  state.filters = emptyFilters();
  for (const id of ['globalSearch', 'dateFrom', 'dateTo', 'bytesMin', 'bytesMax']) $(id).value = '';
  state.facetQueries = {};
  state.facetFocus = '';
  query();
});
