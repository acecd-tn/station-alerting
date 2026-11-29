// Self-hosted Node.js runtime for the relay core (also used for local
// testing). Production deployments normally use Cloudflare (src/worker.js).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { Relay } from './relay.js';

// All relay state in one JSON file, written atomically.
class FileStorage {
  constructor(dataDir) {
    this.file = dataDir ? path.join(dataDir, 'relay-state.json') : null;
    this.map = new Map();
    this.timer = null;
    if (this.file) {
      fs.mkdirSync(dataDir, { recursive: true });
      try {
        this.map = new Map(Object.entries(JSON.parse(fs.readFileSync(this.file, 'utf8'))));
      } catch (err) {
        if (err.code !== 'ENOENT') console.error('[relay] state file unreadable, starting empty:', err.message);
      }
    }
  }
  put(k, v) {
    this.map.set(k, structuredClone(v));
    this._schedule();
  }
  delete(k) {
    this.map.delete(k);
    this._schedule();
  }
  clearRaw() {
    const keys = [...this.map.keys()].filter((k) => k.startsWith('raw:'));
    keys.forEach((k) => this.map.delete(k));
    this._schedule();
    return keys.length;
  }
  listRaw() {
    return [...this.map.entries()].filter(([k]) => k.startsWith('raw:')).sort().map(([, v]) => v);
  }
  _schedule() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => this.flush(), 200);
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.map)));
    fs.renameSync(tmp, this.file);
  }
}

async function toRequest(req, base) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1024 * 1024) throw Object.assign(new Error('payload too large'), { status: 413 });
    chunks.push(c);
  }
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  return new Request(new URL(req.url, base), { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined });
}

export function createNodeRelay({ iarKey, adminKey, dataDir, replayWindowMinutes, publicUrl, stations = [], logger = console, pingIntervalMs = 15000 }) {
  const storage = new FileStorage(dataDir);
  const conns = new Map(); // stationId -> Set<ws>
  const seen = new Map();

  const sockets = {
    send: (id, text) => conns.get(id)?.forEach((ws) => ws.send(text)),
    count: (id) => conns.get(id)?.size || 0,
    lastSeen: (id) => seen.get(id) || null,
    close: (id) => conns.get(id)?.forEach((ws) => ws.close(4001, 'station token changed or removed')),
  };

  const relay = new Relay({ entries: storage.map, storage, sockets, iarKey, adminKey, replayWindowMinutes, logger });
  // Optional: seed stations from config.json on first start.
  for (const s of stations) {
    if (![...relay.stations.values()].some((x) => x.name === s.name)) {
      const st = relay.addStation(s);
      if (s.token) {
        st.token = s.token;
        storage.put(`st:${st.id}`, st);
      }
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const base = publicUrl || `http://${req.headers.host || 'localhost'}`;
      const response = await relay.fetch(await toRequest(req, base));
      const headers = Object.fromEntries(response.headers);
      res.writeHead(response.status, headers);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch (err) {
      res.writeHead(err.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token') || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const station = url.pathname === '/ws' ? relay.stationByToken(token) : null;
    if (!station) {
      logger.warn(`[relay] rejected station connection from ${req.socket.remoteAddress}`);
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const id = station.id;
      if (!conns.has(id)) conns.set(id, new Set());
      conns.get(id).add(ws);
      seen.set(id, new Date().toISOString());
      ws.isAlive = true;
      logger.info(`[relay] ${id} connected`);
      ws.on('pong', () => (ws.isAlive = true));
      ws.on('message', (d) => {
        seen.set(id, new Date().toISOString());
        ws.isAlive = true;
        relay.onSocketMessage(id, (t) => ws.send(t), d.toString());
      });
      ws.on('close', () => {
        conns.get(id)?.delete(ws);
        logger.info(`[relay] ${id} disconnected`);
      });
      ws.on('error', () => {});
    });
  });

  const pinger = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) ws.terminate();
      else (ws.isAlive = false), ws.ping();
    }
  }, pingIntervalMs);
  pinger.unref();

  const origClose = server.close.bind(server);
  server.close = (cb) => {
    clearInterval(pinger);
    for (const ws of wss.clients) ws.terminate();
    storage.flush();
    origClose(cb);
    server.closeAllConnections();
    return server;
  };

  return { server, relay, storage };
}
