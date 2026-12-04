// Minimal static server for harness/dist (esbuild --serve exits when stdin closes).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, 'dist');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json' };
http
  .createServer((req, res) => {
    const name = new URL(req.url, 'http://x').pathname.replace(/^\/+/, '') || 'index.html';
    const file = path.join(root, path.normalize(name));
    if (!file.startsWith(root) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] ?? 'text/plain' });
    fs.createReadStream(file).pipe(res);
  })
  .listen(5177, '127.0.0.1', () => console.log('harness on http://localhost:5177'));
