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
  meta: null,
  result: null,
  expanded: null,
};

const countryAvailable = () => Boolean(state.meta && state.meta.countryAvailable);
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

let worker = null;
let requestId = 0;
let uploadId = 0;
let debounceTimer = null;
let focusRestore = null;

function dateToEpoch(dateStr, endOfDay) {
  if (!dateStr) return '';
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0, endOfDay ? 999 : 0);
  return utc - (state.meta ? state.meta.tzOffset : -480) * 60000;
}

function queryParams() {
  const f = state.filters;
  return {
    q: f.q,
    ip: [...f.ip], method: [...f.method], status: [...f.status],
    path: [...f.path], referer: [...f.referer], ua: [...f.ua], country: [...f.country],
    statusClass: [...f.statusClass],
    dateFrom: dateToEpoch(f.dateFrom, false),
    dateTo: dateToEpoch(f.dateTo, true),
    bytesMin: f.bytesMin,
    bytesMax: f.bytesMax,
    sort: state.sort,
    dir: state.dir,
    offset: state.offset,
    limit: state.limit,
    facetFocus: state.facetFocus,
    facetQuery: state.facetQueries[state.facetFocus] || '',
  };
}

function query() {
  if (!state.meta) return;
  const id = ++requestId;
  $('loadingOverlay').classList.add('active');
  worker.postMessage({ type: 'query', id, params: queryParams() });
}

function scheduleQuery(delay = 220) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(query, delay);
}

function showProgress(phase, pct, detail) {
  $('progress').hidden = false;
  $('progressBar').style.width = `${pct}%`;
  $('progressLabel').textContent = `${phase}: ${detail}`;
}

function hideProgress() {
  $('progress').hidden = true;
}

async function loadFiles(fileList) {
  const files = [...fileList].filter((file) => file && file.size !== undefined);
  if (!files.length) return;
  files.sort((a, b) => a.name.localeCompare(b.name));
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const label = files.length === 1 ? files[0].name : `${files[0].name} + ${files.length - 1} more`;
  const id = ++uploadId;
  requestId++;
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
  $('fileInfo').textContent = `Reading ${label}...`;
  $('dropTitle').textContent = `${label} · ${prettyBytes(totalBytes)}`;
  $('dropHint').textContent = 'The files stay in your browser. Nothing is uploaded to a server.';
  try {
    const payload = [];
    for (let i = 0; i < files.length; i++) {
      if (id !== uploadId) return;
      showProgress('Reading files', Math.round(i / files.length * 100), `${i + 1} of ${files.length}: ${files[i].name}`);
      const buffer = await files[i].arrayBuffer();
      if (id !== uploadId) return;
      payload.push({ buffer, name: files[i].name, size: files[i].size });
    }
    showProgress('Transferring to worker', 1, label);
    worker.postMessage({ type: 'init', files: payload, name: label, job: id }, payload.map((file) => file.buffer));
  } catch (error) {
    if (id === uploadId) {
      hideProgress();
      $('fileInfo').textContent = `Could not read files: ${error.message}`;
    }
  }
}

function initWorker() {
  worker = new Worker('worker.js');
  worker.onmessage = ({ data }) => {
    if (data.job !== undefined && data.job !== uploadId) return;
    if (data.type === 'progress') {
      if (data.phase === 'country') {
        showProgress('Loading country database', 1, 'GeoLite2-Country.mmdb');
        return;
      }
      showProgress(data.phase === 'sort' ? 'Sorting by time' : 'Parsing log',
        data.phase === 'sort' ? data.pct : 2 + Math.round(data.pct * 0.88),
        `${nf.format(data.processed)} / ${nf.format(data.total)} lines`);
      return;
    }
    if (data.type === 'error') {
      hideProgress();
      $('fileInfo').textContent = `Error: ${data.message}`;
      return;
    }
    if (data.type === 'ready') {
      state.meta = data.meta;
      renderMeta();
      const [from, to] = [new Date(data.meta.minTime), new Date(data.meta.maxTime)];
      const logDate = (date) => new Date(date.getTime() + data.meta.tzOffset * 60000).toISOString().slice(0, 10);
      state.filters.dateFrom = logDate(from);
      state.filters.dateTo = logDate(to);
      $('dateFrom').value = state.filters.dateFrom;
      $('dateTo').value = state.filters.dateTo;
      $('dropTitle').textContent = `${data.meta.name} is loaded`;
      $('dropHint').textContent = 'Choose files to replace this set.';
      showProgress('Ready', 100, `${nf.format(data.meta.totalLines)} lines in ${data.meta.elapsedMs} ms`);
      setTimeout(hideProgress, 500);
      $('viewer').hidden = false;
      query();
      return;
    }
    if (data.type === 'queryResult') {
      if (data.id !== requestId) return;
      $('loadingOverlay').classList.remove('active');
      if (data.error) {
        $('resultSummary').textContent = `Query failed: ${data.error}`;
        return;
      }
      state.result = data.result;
      render();
    }
  };
  worker.onerror = (event) => {
    $('loadingOverlay').classList.remove('active');
    $('fileInfo').textContent = `Worker error: ${event.message}`;
  };
}

function renderMeta() {
  const m = state.meta;
  const fileLabel = m.fileCount > 1 ? ` · ${m.fileCount} files` : '';
  const countryNote = m.countryAvailable ? '' : ` · country data unavailable${m.countryError ? `: ${short(m.countryError, 60)}` : ''}`;
  $('fileInfo').textContent = `${m.name}${fileLabel} · ${nf.format(m.totalLines)} lines · ${prettyBytes(m.size)} · ${m.parseErrors ? `${nf.format(m.parseErrors)} unparsed lines` : 'all lines parsed'}${countryNote}`;
  const stats = [
    ['Distinct IPs', nf.format(m.distinct.ip)],
    ['Distinct paths', nf.format(m.distinct.path)],
    ['User agents', nf.format(m.distinct.ua)],
  ];
  if (m.countryAvailable) stats.splice(1, 0, ['Countries', nf.format(m.distinct.country)]);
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

initWorker();
