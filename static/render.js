'use strict';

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
    const hidden = info.distinct - info.values.length;
    const more = hidden > 0 && currentFacetLimit(key) < FACET_LIMIT_MAX
      ? `<button class="facet-more" type="button" data-more="${key}">Show more <span class="count">${nf.format(hidden)}</span></button>`
      : '';
    return `<div class="facet${state.facetLimits[key] ? ' expanded' : ''}">
      <div class="facet-head"><span class="facet-title">${label}</span><span class="facet-meta">${nf.format(info.distinct)} distinct${selected.size ? ` · ${selected.size} selected` : ''}</span></div>
      <input class="facet-search" type="search" data-facet="${key}" value="${esc(searchValue)}" placeholder="Find a value to filter..." autocomplete="off">
      <div class="facet-values" data-facet="${key}">${values || '<span class="facet-empty">No values in current selection</span>'}</div>
      ${more}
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
      `<td class="oc-num">${esc(prettyBytes(row.bytes))}</td>`,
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
