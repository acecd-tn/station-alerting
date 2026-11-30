// Runtime-agnostic relay core. Used by both the Cloudflare Durable Object
// (src/worker.js) and the self-hosted Node server (src/node.js).
//
// It speaks standard Web Request/Response for HTTP, and is handed two
// small adapters by the runtime:
//   storage: { put(key, value), delete(key) }  (initial entries passed in)
//   sockets: { send(stationId, text), count(stationId), lastSeen(stationId), close(stationId) }
//
// Storage keys: meta, st:<stationId>, ev:<seq>, inc:<incidentId>, raw:<n>

import { normalizeIncident } from './iar.js';
import { routeIncident, matchedUnits, stationToneOutAt } from './routing.js';
import { renderAdmin } from './admin.js';

export const PING = '{"type":"ping"}';
export const PONG = '{"type":"pong"}';

const MAX_EVENTS = 200;
const MAX_RAW = 100;
const INCIDENT_TTL_MS = 48 * 3600 * 1000;
const pad = (n) => String(n).padStart(10, '0');

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function randomToken(bytes = 24) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const b64url = (s) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// One-line code pasted into the station installer: server URL + token.
export function setupCode(wsUrl, station) {
  return 'SA1.' + b64url(JSON.stringify({ u: wsUrl, t: station.token, n: station.name }));
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

// Agency codes are compared case-insensitively; store them uppercased, no duplicates.
const cleanCodes = (v) => [...new Set(cleanList(v).map((c) => c.toUpperCase()))];

const cleanList = (v) =>
  (Array.isArray(v) ? v : String(v || '').split(','))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, 50);

function credential(request, url, header) {
  const auth = request.headers.get('authorization');
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return request.headers.get(header) || url.searchParams.get('key') || url.searchParams.get('token') || '';
}

async function parsePayload(request) {
  const text = (await request.text()).trim();
  if (text.length > 1024 * 1024) throw Object.assign(new Error('payload too large'), { status: 413 });
  try {
    return { body: JSON.parse(text), text };
  } catch {
    /* maybe a form post */
  }
  for (const [, v] of new URLSearchParams(text)) {
    try {
      const o = JSON.parse(v);
      if (o && typeof o === 'object') return { body: o, text };
    } catch {
      /* keep looking */
    }
  }
  throw Object.assign(new Error('body is not valid JSON'), { status: 400, text });
}

export class Relay {
  constructor({ entries = new Map(), storage, sockets, iarKey, adminKey, replayWindowMinutes = 15, logger = console }) {
    this.storage = storage;
    this.sockets = sockets;
    this.iarKey = iarKey;
    this.adminKey = adminKey;
    this.replayWindowMs = replayWindowMinutes * 60 * 1000;
    this.log = logger;

    const meta = entries.get('meta') || {};
    this.seq = meta.seq || 0;
    this.rawSeq = meta.rawSeq || 0;
    this.stations = new Map();
    this.events = [];
    this.incidents = new Map();
    for (const [k, v] of entries) {
      if (k.startsWith('st:')) this.stations.set(v.id, v);
      else if (k.startsWith('ev:')) this.events.push(v);
      else if (k.startsWith('inc:')) this.incidents.set(v.incident.id, v);
    }
    this.events.sort((a, b) => a.seq - b.seq);
  }

  _meta() {
    this.storage.put('meta', { seq: this.seq, rawSeq: this.rawSeq });
  }

  // ---------- stations ----------

  stationByToken(token) {
    for (const s of this.stations.values()) if (safeEqual(s.token, token)) return s;
    return null;
  }

  addStation({ name, agencies, units, codes }) {
    name = String(name || '').trim().slice(0, 80);
    if (!name) throw Object.assign(new Error('station name is required'), { status: 400 });
    let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'station';
    for (let i = 2; this.stations.has(id); i++) id = `${id.replace(/-\d+$/, '')}-${i}`;
    const station = {
      id, name,
      codes: cleanCodes(codes), agencies: cleanList(agencies), units: cleanList(units),
      token: randomToken(), createdAt: new Date().toISOString(),
    };
    if (!station.codes.length && !station.agencies.length && !station.units.length) {
      throw Object.assign(new Error('enter at least one agency code, agency or unit (or * under agencies for all calls)'), { status: 400 });
    }
    this.stations.set(id, station);
    this.storage.put(`st:${id}`, station);
    return station;
  }

  updateStation(id, patch) {
    const s = this.stations.get(id);
    if (!s) return null;
    if (patch.name !== undefined) s.name = String(patch.name).trim().slice(0, 80) || s.name;
    if (patch.agencies !== undefined) s.agencies = cleanList(patch.agencies);
    if (patch.codes !== undefined) s.codes = cleanCodes(patch.codes);
    if (patch.units !== undefined) s.units = cleanList(patch.units);
    if (patch.newToken) {
      s.token = randomToken();
      this.sockets.close(id);
    }
    this.storage.put(`st:${id}`, s);
    return s;
  }

  removeStation(id) {
    if (!this.stations.delete(id)) return false;
    this.storage.delete(`st:${id}`);
    this.sockets.close(id);
    return true;
  }

  // ---------- incidents ----------

  _addEvent(kind, incident, deliveries, { at = new Date().toISOString(), toneOut = {} } = {}) {
    const ev = { seq: ++this.seq, at, kind, incidentId: incident.id, incident, deliveries, toneOut, acks: {} };
    this.events.push(ev);
    this.storage.put(`ev:${pad(ev.seq)}`, ev);
    while (this.events.length > MAX_EVENTS) this.storage.delete(`ev:${pad(this.events.shift().seq)}`);
    this._meta();
    return ev;
  }

  _logRaw(entry) {
    this.rawSeq++;
    this.storage.put(`raw:${pad(this.rawSeq)}`, { receivedAt: new Date().toISOString(), ...entry });
    if (this.rawSeq > MAX_RAW) this.storage.delete(`raw:${pad(this.rawSeq - MAX_RAW)}`);
    this._meta();
  }

  _message(ev, stationId, replay = false) {
    const station = this.stations.get(stationId);
    const tooOld = Date.now() - Date.parse(ev.at) > this.replayWindowMs;
    return JSON.stringify({
      type: 'incident',
      seq: ev.seq,
      kind: ev.kind,
      alert: ev.deliveries[stationId] === 'alert' && !(replay && tooOld),
      replay,
      receivedAt: ev.at,
      // When this station was toned out: the display's elapsed timer starts here.
      toneOutAt: (ev.toneOut && ev.toneOut[stationId]) || ev.at,
      matchedUnits: station && ev.kind !== 'test' ? matchedUnits(station, ev.incident) : [],
      incident: ev.incident,
    });
  }

  _deliver(ev) {
    for (const id of Object.keys(ev.deliveries)) {
      if (this.sockets.count(id) === 0) this.log.warn(`[relay] ${id} offline; event ${ev.seq} will be replayed on reconnect`);
      else this.sockets.send(id, this._message(ev, id));
    }
  }

  handleIncident(body) {
    const incident = normalizeIncident(body);
    if (!incident.id) incident.id = `noid-${randomToken(8)}`;
    const prev = this.incidents.get(incident.id);
    if (prev && incident.hash && prev.hash === incident.hash) return { duplicate: true, incidentId: incident.id };

    const deliveries = routeIncident([...this.stations.values()], incident, prev);
    const alerted = new Set(prev ? prev.alerted : []);
    for (const [id, d] of Object.entries(deliveries)) if (d === 'alert') alerted.add(id);
    // Remember when each station was first alerted for this call: the
    // fallback start time when CAD gives no tone-out time for it.
    const now = new Date().toISOString();
    const alertedAt = { ...((prev && prev.alertedAt) || {}) };
    for (const [id, d] of Object.entries(deliveries)) if (d === 'alert' && !alertedAt[id]) alertedAt[id] = now;
    const rec = { incident, hash: incident.hash, alerted: [...alerted], alertedAt, lastSeen: Date.now() };
    this.incidents.set(incident.id, rec);
    this.storage.put(`inc:${incident.id}`, rec);
    this._pruneIncidents();

    if (Object.keys(deliveries).length === 0) {
      this.log.info(`[relay] incident ${incident.id} agency="${incident.agency}" matched no stations`);
      return { incidentId: incident.id, stations: {} };
    }
    const toneOut = {};
    for (const id of Object.keys(deliveries)) {
      const station = this.stations.get(id);
      toneOut[id] = (station && stationToneOutAt(station, incident)) || alertedAt[id] || now;
    }
    const ev = this._addEvent(prev ? 'update' : 'new', incident, deliveries, { at: now, toneOut });
    this.log.info(`[relay] event ${ev.seq} ${incident.id} "${incident.type}" ${JSON.stringify(deliveries)}`);
    this._deliver(ev);
    return { incidentId: incident.id, seq: ev.seq, stations: deliveries };
  }

  _pruneIncidents() {
    const cutoff = Date.now() - INCIDENT_TTL_MS;
    for (const [id, v] of this.incidents) {
      if (v.lastSeen < cutoff) {
        this.incidents.delete(id);
        this.storage.delete(`inc:${id}`);
      }
    }
  }

  sendTest(target) {
    const ids = !target || target === 'all' ? [...this.stations.keys()] : [target].filter((id) => this.stations.has(id));
    if (!ids.length) return null;
    const now = new Date().toISOString();
    const incident = {
      id: `test-${Date.now()}`, agency: 'Station Alerting', type: 'TEST ALERT', priority: '',
      address: 'This is a test of the station alerting system', lat: null, lon: null, approximateLocation: false,
      status: 'Test', closed: false, createdAt: now, dispatchedAt: now, updatedAt: now, units: [],
      comments: [{ message: 'Test alert sent from the relay admin page.', at: now }], callers: [], plainText: '', hash: null, source: 'test',
    };
    const ev = this._addEvent('test', incident, Object.fromEntries(ids.map((id) => [id, 'alert'])));
    this._deliver(ev);
    return { seq: ev.seq, stations: ev.deliveries };
  }

  // ---------- station sockets ----------

  onSocketMessage(stationId, reply, text) {
    if (text === PING) return reply(PONG);
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    const station = this.stations.get(stationId);
    if (!station) return;
    if (msg.type === 'ping') return reply(PONG);
    if (msg.type === 'hello') {
      reply(JSON.stringify({ type: 'welcome', station: { id: station.id, name: station.name }, seq: this.seq, serverTime: new Date().toISOString() }));
      const since = Number.isInteger(msg.lastSeq) ? msg.lastSeq : this.seq;
      for (const ev of this.events) if (ev.seq > since && ev.deliveries[stationId]) reply(this._message(ev, stationId, true));
    } else if (msg.type === 'ack' && Number.isInteger(msg.seq)) {
      const ev = this.events.find((e) => e.seq === msg.seq);
      if (ev && ev.deliveries[stationId] && !ev.acks[stationId]) {
        ev.acks[stationId] = new Date().toISOString();
        this.storage.put(`ev:${pad(ev.seq)}`, ev);
      }
    }
  }

  // ---------- status ----------

  status(wsUrl) {
    const agenciesSeen = new Map();
    const codesSeen = new Map(); // code -> [lastSeen, tonedOut?]
    const seeCode = (code, t, toned) => {
      const prev = codesSeen.get(code) || [0, false];
      codesSeen.set(code, [Math.max(prev[0], t), prev[1] || toned]);
    };
    for (const { incident, lastSeen } of this.incidents.values()) {
      if (incident.agency) agenciesSeen.set(incident.agency, Math.max(agenciesSeen.get(incident.agency) || 0, lastSeen));
      for (const c of incident.tonedOut || []) seeCode(c, lastSeen, true);
      for (const u of incident.units || []) if (u.agency) seeCode(u.agency.toUpperCase(), lastSeen, false);
      for (const k of Object.keys(incident.groupedUnits || {})) seeCode(k.toUpperCase(), lastSeen, false);
    }
    return {
      serverTime: new Date().toISOString(),
      seq: this.seq,
      stations: [...this.stations.values()].map((s) => ({
        id: s.id, name: s.name, codes: s.codes || [], agencies: s.agencies, units: s.units,
        connections: this.sockets.count(s.id), lastSeen: this.sockets.lastSeen(s.id),
        setupCode: wsUrl ? setupCode(wsUrl, s) : undefined,
      })),
      agenciesSeen: [...agenciesSeen.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a),
      // Toned-out codes first (the primary signal), then unit agencies; newest first.
      codesSeen: [...codesSeen.entries()]
        .sort((a, b) => b[1][1] - a[1][1] || b[1][0] - a[1][0])
        .map(([code, [, tonedOut]]) => ({ code, tonedOut })),
      events: this.events.slice(-50).reverse().map((e) => ({
        seq: e.seq, at: e.at, kind: e.kind, incidentId: e.incidentId, type: e.incident.type, agency: e.incident.agency,
        address: e.incident.address, units: e.incident.units.map((u) => u.id), tonedOut: e.incident.tonedOut || [],
        deliveries: e.deliveries, acks: e.acks,
      })),
    };
  }

  // ---------- HTTP ----------

  async fetch(request) {
    const url = new URL(request.url);
    const wsUrl = `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}/ws`;
    try {
      if (request.method === 'GET' && url.pathname === '/health') return json({ ok: true, seq: this.seq });

      if (request.method === 'POST' && url.pathname === '/webhook/iar') {
        if (!safeEqual(credential(request, url, 'x-api-key'), this.iarKey)) {
          this.log.warn('[relay] rejected webhook: bad key');
          return json({ error: 'unauthorized' }, 401);
        }
        let parsed;
        try {
          parsed = await parsePayload(request);
        } catch (err) {
          if (err.text) this._logRaw({ error: err.message, text: err.text.slice(0, 20000) });
          throw err;
        }
        this._logRaw({ body: parsed.body });
        return json({ ok: true, ...this.handleIncident(parsed.body) });
      }

      // The admin page itself is a static shell; it asks for the admin key
      // and then calls the /admin/* JSON endpoints with it.
      if (request.method === 'GET' && url.pathname === '/admin') {
        return new Response(renderAdmin(), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
      }
      if (url.pathname.startsWith('/admin/')) {
        if (!safeEqual(credential(request, url, 'x-admin-key'), this.adminKey)) return json({ error: 'unauthorized' }, 401);
        return await this._admin(request, url, wsUrl);
      }

      if (url.pathname === '/') return Response.redirect(`${url.origin}/admin`, 302);
      return json({ error: 'not found' }, 404);
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) this.log.error('[relay] request failed:', err);
      return json({ error: err.message }, status);
    }
  }

  async _admin(request, url, wsUrl) {
    const p = url.pathname;
    const m = request.method;
    if (m === 'GET' && p === '/admin/status') return json(this.status(wsUrl));
    if (m === 'GET' && p === '/admin/raw') {
      const raw = await this.storage.listRaw?.();
      return json(raw || []);
    }
    if (m === 'DELETE' && p === '/admin/raw') {
      const removed = (await this.storage.clearRaw?.()) || 0;
      this.log.info(`[relay] raw post log cleared (${removed} entries)`);
      return json({ ok: true, removed });
    }
    if (m === 'POST' && p === '/admin/test') {
      const r = this.sendTest(url.searchParams.get('station') || 'all');
      return r ? json({ ok: true, ...r }) : json({ error: 'unknown station' }, 404);
    }
    if (m === 'POST' && p === '/admin/stations') {
      const s = this.addStation(await request.json());
      return json({ ok: true, id: s.id, setupCode: setupCode(wsUrl, s) });
    }
    const sm = p.match(/^\/admin\/stations\/([a-z0-9-]+)$/);
    if (sm) {
      if (m === 'DELETE') return this.removeStation(sm[1]) ? json({ ok: true }) : json({ error: 'unknown station' }, 404);
      if (m === 'POST') {
        const s = this.updateStation(sm[1], await request.json());
        return s ? json({ ok: true, setupCode: setupCode(wsUrl, s) }) : json({ error: 'unknown station' }, 404);
      }
    }
    return json({ error: 'not found' }, 404);
  }
}
