// Local display server (bound to 127.0.0.1). The full-screen browser
// window loads this page and receives live state over Server-Sent Events.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(here, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

export function createUiServer(alerter, { logger = console } = {}) {
  const clients = new Set();

  const push = () => {
    const data = `data: ${JSON.stringify(alerter.snapshot())}\n\n`;
    for (const res of clients) res.write(data);
  };
  alerter.on('state', push);
  const keepalive = setInterval(() => {
    for (const res of clients) res.write(': keepalive\n\n');
  }, 15000);
  keepalive.unref?.();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`retry: 2000\ndata: ${JSON.stringify(alerter.snapshot())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }

    if (url.pathname === '/api/state') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(alerter.snapshot()));
    }

    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      // Requiring a custom header forces a CORS preflight, so other web
      // pages opened on this computer cannot trigger these actions.
      if (req.headers['x-station-ui'] !== '1') {
        res.writeHead(403);
        return res.end();
      }
      const action = url.pathname.slice(5);
      const actions = {
        clear: () => alerter.clear('manual'),
        silence: () => alerter.silence(),
        repeat: () => alerter.replayLast(),
        test: () => alerter.localTest(),
      };
      if (!actions[action]) {
        res.writeHead(404);
        return res.end();
      }
      logger.info(`[ui] ${action} pressed`);
      actions[action]();
      res.writeHead(204);
      return res.end();
    }

    if (req.method !== 'GET') {
      res.writeHead(405);
      return res.end();
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const full = path.join(PUBLIC, path.normalize(file));
    if (!full.startsWith(PUBLIC + path.sep)) {
      res.writeHead(404);
      return res.end();
    }
    fs.readFile(full, (err, buf) => {
      if (err) {
        res.writeHead(404);
        return res.end('not found');
      }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  });

  server.on('close', () => {
    clearInterval(keepalive);
    for (const res of clients) res.end();
  });
  return server;
}
