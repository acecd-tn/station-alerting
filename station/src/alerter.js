// Ties everything together for one station: takes incident messages from
// the relay, decides what to do, drives lights + audio, keeps the display
// state, and persists enough to survive a restart without double-alerting.

import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { buildSpeech } from './speech.js';
import { chooseTone } from './tone.js';
import { isNight } from './config.js';

const MAX_RECENT = 25;

export class Alerter extends EventEmitter {
  constructor({ config, lights, audio, logger = console }) {
    super();
    this.cfg = config;
    this.lights = lights;
    this.audio = audio;
    this.log = logger;
    this.statePath = config.dataDir ? path.join(config.dataDir, 'state.json') : null;
    this.lastSeq = null;
    this.recent = []; // [{ incident, receivedAt, kind, matchedUnits }]
    this.active = null; // { incident, receivedAt, kind, matchedUnits, alertedAt }
    this.connection = { connected: false };
    this.clearTimer = null;
    this._load();
  }

  _load() {
    if (!this.statePath) return;
    try {
      const s = JSON.parse(fs.readFileSync(this.statePath, 'utf8'));
      this.lastSeq = Number.isInteger(s.lastSeq) ? s.lastSeq : null;
      this.recent = Array.isArray(s.recent) ? s.recent.slice(0, MAX_RECENT) : [];
    } catch (err) {
      if (err.code !== 'ENOENT') this.log.warn(`[station] could not read state: ${err.message}`);
    }
  }

  _save() {
    if (!this.statePath) return;
    try {
      fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
      const tmp = this.statePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ lastSeq: this.lastSeq, recent: this.recent }));
      fs.renameSync(tmp, this.statePath);
    } catch (err) {
      this.log.error(`[station] could not save state: ${err.message}`);
    }
  }

  snapshot() {
    return {
      station: this.cfg.stationName,
      connection: this.connection,
      active: this.active,
      recent: this.recent,
      display: this.cfg.display,
    };
  }

  setConnection(status) {
    this.connection = { ...status, since: new Date().toISOString() };
    this.emit('state', this.snapshot());
  }

  _remember(entry) {
    this.recent = [entry, ...this.recent.filter((r) => r.incident.id !== entry.incident.id)].slice(0, MAX_RECENT);
  }

  handleMessage(msg) {
    if (Number.isInteger(msg.seq) && this.lastSeq !== null && msg.seq <= this.lastSeq) {
      return; // already handled (e.g. replay after a restart)
    }
    if (Number.isInteger(msg.seq)) this.lastSeq = msg.seq;

    const entry = {
      incident: msg.incident,
      kind: msg.kind,
      receivedAt: msg.receivedAt || new Date().toISOString(),
      matchedUnits: msg.matchedUnits || [],
      toneOutAt: msg.toneOutAt || null, // when this station was toned out (from the relay)
    };
    if (msg.kind !== 'test') this._remember(entry);
    this._save();

    if (msg.alert) {
      this._alert(entry, msg);
    } else if (this.active && this.active.incident.id === entry.incident.id) {
      this.active = { ...this.active, ...entry, kind: this.active.kind, updatedAt: new Date().toISOString() };
      this.log.info(`[station] update for active incident ${entry.incident.id}`);
      this.emit('state', this.snapshot());
    } else {
      this.emit('state', this.snapshot());
    }
  }

  _alert(entry, msg) {
    const inc = entry.incident;
    this.log.info(`[station] ALERT seq=${msg.seq} ${inc.type} @ ${inc.address} units=${entry.matchedUnits.join(',')}${msg.replay ? ' (replayed)' : ''}`);
    this.active = { ...entry, alertedAt: new Date().toISOString(), replay: Boolean(msg.replay) };
    this.emit('state', this.snapshot());
    this.emit('alert', this.active);

    const night = isNight(this.cfg.night);
    this.lights.alert({ night }).catch((err) => this.log.error(`[station] lights: ${err.message}`));
    this.audio
      .alert({ text: buildSpeech(msg, this.cfg.speech), tone: chooseTone(msg, this.cfg.tones), night })
      .catch((err) => this.log.error(`[station] audio: ${err.message}`));

    clearTimeout(this.clearTimer);
    const mins = this.cfg.display.alertTimeoutMinutes;
    if (mins > 0) this.clearTimer = setTimeout(() => this.clear('timeout'), mins * 60 * 1000);
  }

  clear(reason = 'manual') {
    clearTimeout(this.clearTimer);
    this.audio.stop();
    this.lights.off().catch(() => {});
    if (this.active) this.log.info(`[station] alert cleared (${reason})`);
    this.active = null;
    this.emit('state', this.snapshot());
  }

  silence() {
    this.audio.stop();
  }

  replayLast() {
    if (!this.active) return false;
    this.audio.speak({ text: buildSpeech(this.active, this.cfg.speech), night: isNight(this.cfg.night) }).catch(() => {});
    return true;
  }

  localTest() {
    this.handleMessage({
      type: 'incident',
      seq: null,
      kind: 'test',
      alert: true,
      receivedAt: new Date().toISOString(),
      matchedUnits: [],
      incident: {
        id: `local-test-${Date.now()}`,
        agency: '',
        type: 'LOCAL TEST',
        priority: '',
        address: 'Test started from this station computer',
        lat: null,
        lon: null,
        units: [],
        comments: [{ message: 'Local test: tone, voice, lights and display.', at: new Date().toISOString() }],
        callers: [],
        closed: false,
      },
    });
  }
}
