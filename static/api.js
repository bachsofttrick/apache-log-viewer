'use strict';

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
    facetLimits: { ...state.facetLimits },
  };
}

function query() {
  if (state.datasetId == null) return;
  const id = ++requestId;
  $('loadingOverlay').classList.add('active');
  queryInWorker(queryParams()).then((result) => {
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
  const id = ++requestId;
  state.datasetId = null;
  state.meta = null;
  state.result = null;
  state.filters = emptyFilters();
  state.facetQueries = {};
  state.facetLimits = {};
  state.facetFocus = '';
  state.sort = 'time';
  state.dir = 'desc';
  state.offset = 0;
  state.expanded = null;
  for (const inputId of ['globalSearch', 'dateFrom', 'dateTo', 'bytesMin', 'bytesMax']) $(inputId).value = '';
  $('viewer').hidden = true;
  $('topbarStats').innerHTML = '';
  $('fileInfo').textContent = `Parsing ${label}...`;
  $('dropTitle').textContent = `${label} · ${prettyBytes(totalBytes)}`;
  $('dropHint').textContent = 'Files are parsed in your browser. Nothing is uploaded.';

  showProgress('Reading files', null, label);
  parseFilesInWorker(files, (phase, pct, detail) => {
    if (id !== requestId) return;
    showProgress(phase, pct, detail);
  }).then(({ meta }) => {
    if (id !== requestId) return;
    const datasetId = Date.now().toString(16) + Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
    state.datasetId = datasetId;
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
    setTimeout(() => { if (state.datasetId === datasetId) hideProgress(); }, 500);
    $('viewer').hidden = false;
    query();
  }).catch((error) => {
    if (id !== requestId) return;
    hideProgress();
    $('fileInfo').textContent = `Could not parse files: ${error.message}`;
  });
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
