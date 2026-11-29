// Persistent outbound WebSocket connection to the relay server (Node's
// built-in WebSocket, no extra packages), with automatic reconnect, a
// keep-alive ping, a dead-connection watchdog, and an ack for every event.

import { EventEmitter } from 'node:events';

export const PING = '{"type":"ping"}';

export class RelayConnection extends EventEmitter {
  constructor({ serverUrl, token, getLastSeq, logger = console, pingMs = 20000, watchdogMs = 50000, version = '1.0.0' }) {
    super();
    this.url = `${serverUrl}${serverUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
    this.getLastSeq = getLastSeq;
    this.log = logger;
    this.pingMs = pingMs;
    this.watchdogMs = watchdogMs;
    this.version = version;
    this.ws = null;
    this.connected = false;
    this.backoff = 1000;
    this.stopped = true;
  }

  start() {
    this.stopped = false;
    this._connect();
  }

  stop() {
    this.stopped = true;
    this._clearTimers();
    clearTimeout(this.retryTimer);
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }

  _clearTimers() {
    clearTimeout(this.watchdog);
    clearInterval(this.pinger);
  }

  _kick() {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      this.log.warn('[relay] no response from server, reconnecting');
      this._drop();
    }, this.watchdogMs);
  }

  _setConnected(v) {
    if (this.connected === v) return;
    this.connected = v;
    this.emit('status', { connected: v });
  }

  _drop() {
    const ws = this.ws;
    this.ws = null;
    this._clearTimers();
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    this._setConnected(false);
    if (this.stopped) return;
    const wait = this.backoff + Math.floor(Math.random() * 500);
    this.backoff = Math.min(this.backoff * 2, 30000);
    this.log.info(`[relay] reconnecting in ${Math.round(wait / 1000)}s`);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this._connect(), wait);
  }

  _connect() {
    if (this.stopped) return;
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch (err) {
      this.log.error(`[relay] bad server URL: ${err.message}`);
      return this._drop();
    }
    this.ws = ws;
    this._kick();

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', lastSeq: this.getLastSeq(), version: this.version }));
      this.pinger = setInterval(() => ws.readyState === 1 && ws.send(PING), this.pingMs);
    };

    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      this._kick();
      let msg;
      try {
        msg = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString());
      } catch {
        return;
      }
      if (msg.type === 'welcome') {
        this.backoff = 1000;
        this.station = msg.station;
        this.log.info(`[relay] connected as ${msg.station.name}`);
        this._setConnected(true);
      } else if (msg.type === 'incident') {
        ws.send(JSON.stringify({ type: 'ack', seq: msg.seq }));
        this.emit('incident', msg);
      }
    };

    ws.onerror = (e) => {
      if (ws === this.ws) this.log.warn(`[relay] connection error${e.message ? ': ' + e.message : ''} (check internet / server URL / setup code)`);
    };

    ws.onclose = (e) => {
      if (ws !== this.ws) return;
      if (e.code === 4001) this.log.error('[relay] server says this station was removed or its setup code changed; run Install.cmd again with the new code');
      this._drop();
    };
  }
}
