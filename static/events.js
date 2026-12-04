'use strict';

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
  const more = event.target.closest('[data-more]');
  if (more) {
    const facet = more.dataset.more;
    state.facetLimits[facet] = Math.min(FACET_LIMIT_MAX, currentFacetLimit(facet) + FACET_LIMIT_STEP);
    query();
    return;
  }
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
  state.facetLimits = {};
  state.facetFocus = '';
  query();
});
