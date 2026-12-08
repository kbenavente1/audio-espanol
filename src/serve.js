// Tiny static server with CORS for local testing or self-hosting (VPS, home server).
// Usage: npm run serve  → http://localhost:7000/manifest.json
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const root = path.resolve(config.outDir);
const port = Number(process.env.PORT || 7000);

http
  .createServer((req, res) => {
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
    if (req.method === 'OPTIONS') return res.writeHead(204, headers).end();
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html';
    const file = path.join(root, p);
    if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // Unknown catalog page → empty list (protocol-friendly end of pagination)
      if (p.startsWith('/catalog/')) {
        return res.writeHead(200, { ...headers, 'Content-Type': 'application/json' }).end('{"metas":[]}');
      }
      return res.writeHead(404, headers).end('Not found');
    }
    const type = file.endsWith('.json') ? 'application/json' : file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { ...headers, 'Content-Type': type, 'Cache-Control': 'public, max-age=3600' });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, () => console.log(`Addon: http://localhost:${port}/manifest.json`));
