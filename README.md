# Apache Log Viewer

A browser-based viewer for Apache **combined** format access logs. You upload one or more log files in the browser; they are merged, parsed, and queried entirely on your machine. No log data is sent to a server.

## Run

Serve the six static files with any static file server:

```bash
node server.js
```

Or without Node:

```bash
python3 -m http.server 3000
```

Open <http://localhost:3000>, then drop one or more logs onto the upload area or click it to choose files. Files are merged into a single view in filename order, which is useful for rotated logs such as `access_log` and `access_log.1`. Choosing files again replaces the current set. `server.js` only serves `index.html`, `styles.css`, `app.js`, `worker.js`, `mmdb.js`, and `GeoLite2-Country.mmdb`. It never reads the log files.

Use `PORT=4000 node server.js` to change the port. Run the parsing tests with `node worker.test.js`.

## Log format

```
104.22.182.85 - - [29/Nov/2026:00:00:47 -0800] "GET /imglib/... HTTP/1.1" 200 71128 "https://..." "Mozilla/5.0 ..."
```

Parsed fields: remote host, timestamp, request method, request target, status code, response bytes, referrer, and user agent. Lines that do not match this format are counted as unparsed and excluded from filters and results.

## Cross filtering

All active filters combine with AND. Each facet's counts are computed against **all other active filters**, so selecting a value in one facet immediately shows which values are still reachable in every other facet. For example, selecting status `403` and then the `POST` method shows how many 403 responses came from POST requests, while the IP facet still lists the IPs responsible for those requests.

Facet lists show the top values. Type in a facet's search box to expand its list to values matching that text. The raw log line is available by expanding a result row.

## Top bandwidth users

The "Top bandwidth users" panel ranks the top five client IPs by total response bytes under the current filters and lists the user agents behind each IP's traffic. It uses the same matched rows as the results, so all filters apply.

## Top countries by bandwidth

The "Top countries by bandwidth" panel ranks the top five countries by total response bytes under the current filters and lists the client IPs behind each country's traffic. Unresolved IPs are excluded from this panel. It uses the same matched rows as the results, so all filters apply. The panel is hidden when the country database is unavailable.

## Country lookup

`GeoLite2-Country.mmdb` is read locally in the browser. The worker resolves each distinct client IP to a country once, then stores the country id on every row. Country is a cross filter, a column in the results, and a column in the top bandwidth panel. Names and ISO codes come from `country` or, when absent, `registered_country`. If the database cannot be loaded, country filtering and its columns are hidden and the viewer continues to work.

## Files

- `index.html` - viewer layout and upload area
- `styles.css` - styles
- `app.js` - upload handling, filter state, cross-filter rendering, sorting, and pagination
- `worker.js` - Web Worker that parses the uploaded file into typed arrays and answers queries
- `mmdb.js` - minimal MaxMind DB reader used by the worker
- `GeoLite2-Country.mmdb` - offline IP-to-country database
- `server.js` - optional static file host; no access to log files

## Data flow

1. The browser reads each chosen file with `File.arrayBuffer()`.
2. Every buffer is transferred to `worker.js` with zero copy.
3. The worker loads `GeoLite2-Country.mmdb`, counts lines across all files, builds one set of columnar typed arrays and value dictionaries, resolves each distinct IP to a country, sorts timestamps, then reports combined metadata.
4. Each filter change sends a query to the worker. It returns matching rows, cross-filtered facet values, aggregate statistics, both top-five bandwidth rankings, and query time.
