'use strict';

// Static file host only. It never reads or receives the access log: the browser uploads the file.

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/worker.js': ['worker.js', 'text/javascript; charset=utf-8'],
  '/mmdb.js': ['mmdb.js', 'text/javascript; charset=utf-8'],
  '/GeoLite2-Country.mmdb': ['GeoLite2-Country.mmdb', 'application/octet-stream'],
};

http.createServer((req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  const entry = FILES[pathname];
  if (!entry) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const [name, contentType] = entry;
  fs.readFile(path.join(__dirname, name), (err, content) => {
    if (err) {
      res.writeHead(500);
      res.end('Could not read static file');
      return;
    }
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
    res.end(content);
  });
}).listen(PORT, () => {
  process.stdout.write(`Log viewer running at http://localhost:${PORT}\n`);
});
