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

const FACET_LIMIT_STEP = 50;
const FACET_LIMIT_MAX = 1000;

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
  facetLimits: {},
  datasetId: null,
  meta: null,
  result: null,
  expanded: null,
};

const countryAvailable = () => Boolean(state.meta && state.meta.country_available);
const visibleFacets = () => countryAvailable() ? FACETS : FACETS.filter((facet) => facet.key !== 'country');
const visibleColumns = () => countryAvailable() ? COLUMNS : COLUMNS.filter((column) => column.key !== 'country');
const currentFacetLimit = (key) => state.facetLimits[key] || (state.facetFocus === key && state.facetQueries[key] ? 60 : 12);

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
