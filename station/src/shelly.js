// Control Shelly Plus RGBW PM devices in 4-channel "Light" mode over their
// local Gen2 RPC HTTP API (Light.Set, ids 0-3, one red strip per channel).
//
// - Ramp: the device's own transition_duration fades the lights up/down.
// - Auto-off: every "on" includes toggle_after, so the device turns itself
//   off on time even if this computer crashes or the network drops.
// - Auth: if device authentication is enabled, set "password" (the user is
//   always "admin"); HTTP Digest with SHA-256 is used.

import crypto from 'node:crypto';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseDigest(header) {
  const out = {};
  const re = /(\w+)=(?:"([^"]*)"|([^,\s]+))/g;
  let m;
  while ((m = re.exec(header))) out[m[1]] = m[2] ?? m[3];
  return out;
}

export class ShellyDevice {
  constructor({ host, name, password, channels = [0, 1, 2, 3], timeoutMs = 3000 }, { fetchImpl = fetch } = {}) {
    if (!host) throw new Error('Shelly device needs a host');
    this.host = host;
    this.name = name || host;
    this.password = password || '';
    this.channels = channels;
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl;
    this.nc = 0;
    this.challenge = null;
  }

  _authHeader(uri) {
    if (!this.challenge || !this.password) return {};
    const { realm, nonce, algorithm = 'SHA-256' } = this.challenge;
    const nc = (++this.nc).toString(16).padStart(8, '0');
    const cnonce = crypto.randomBytes(8).toString('hex');
    const ha1 = sha256(`admin:${realm}:${this.password}`);
    const ha2 = sha256(`GET:${uri}`);
    const response = sha256(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
    return {
      Authorization: `Digest username="admin", realm="${realm}", nonce="${nonce}", uri="${uri}", algorithm=${algorithm}, response="${response}", qop=auth, nc=${nc}, cnonce="${cnonce}"`,
    };
  }

  async rpc(method, params = {}) {
    const uri = `/rpc/${method}?${new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))}`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.fetch(`http://${this.host}${uri}`, { headers: this._authHeader(uri), signal: AbortSignal.timeout(this.timeoutMs) });
      if (res.status === 401 && attempt === 0 && this.password) {
        this.challenge = parseDigest((res.headers.get('www-authenticate') || '').replace(/^Digest\s+/i, ''));
        this.nc = 0;
        continue;
      }
      if (res.status === 401) {
        throw new Error(this.password ? `${this.name}: wrong password` : `${this.name}: device requires a password (set "password" for it in config.json)`);
      }
      if (!res.ok) throw new Error(`${this.name}: ${method} HTTP ${res.status}`);
      return res.json().catch(() => ({}));
    }
    throw new Error(`${this.name}: authentication failed`);
  }

  async set(on, { brightness = 100, rampSeconds = 0, autoOffSeconds = 0 } = {}) {
    const results = await Promise.allSettled(
      this.channels.map((id) => {
        const p = { id, on };
        if (rampSeconds > 0) p.transition_duration = rampSeconds;
        if (on) {
          p.brightness = brightness;
          if (autoOffSeconds > 0) p.toggle_after = autoOffSeconds;
        }
        return this.rpc('Light.Set', p);
      }),
    );
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) throw new Error(`${failed.length}/${results.length} channel(s) failed: ${failed[0].reason.message}`);
  }
}

export class StationLights {
  constructor(cfg = {}, { logger = console, fetchImpl } = {}) {
    this.cfg = { durationSeconds: 300, rampSeconds: 3, brightness: 100, nightBrightness: 50, nightRampSeconds: 6, retries: 3, ...cfg };
    this.log = logger;
    this.devices = (this.cfg.devices || []).map((d) => new ShellyDevice(d, { fetchImpl }));
    this.offTimer = null;
  }

  get enabled() {
    return this.devices.length > 0;
  }

  async _each(what, fn) {
    const results = await Promise.allSettled(
      this.devices.map(async (d) => {
        let last;
        for (let i = 0; i < this.cfg.retries; i++) {
          try {
            return await fn(d);
          } catch (err) {
            last = err;
            await new Promise((r) => setTimeout(r, 250 * (i + 1)));
          }
        }
        this.log.error(`[lights] ${d.name} ${what} failed: ${last.message}`);
        throw last;
      }),
    );
    return results.filter((r) => r.status === 'fulfilled').length;
  }

  async alert({ night = false } = {}) {
    if (!this.enabled) return 0;
    clearTimeout(this.offTimer);
    const opts = {
      brightness: night ? this.cfg.nightBrightness : this.cfg.brightness,
      rampSeconds: night ? this.cfg.nightRampSeconds : this.cfg.rampSeconds,
      autoOffSeconds: this.cfg.durationSeconds,
    };
    const ok = await this._each('on', (d) => d.set(true, opts));
    this.log.info(`[lights] ON ${ok}/${this.devices.length} device(s), ${opts.brightness}% , ramp ${opts.rampSeconds}s, auto-off ${opts.autoOffSeconds}s`);
    return ok;
  }

  async off() {
    clearTimeout(this.offTimer);
    if (!this.enabled) return 0;
    const ok = await this._each('off', (d) => d.set(false, { rampSeconds: this.cfg.rampSeconds }));
    this.log.info(`[lights] OFF ${ok}/${this.devices.length} device(s)`);
    return ok;
  }

  // Used by the "Test lights" check: one device by index.
  async testDevice(i) {
    const d = this.devices[i];
    if (!d) throw new Error('no such device');
    await d.set(true, { brightness: this.cfg.brightness, rampSeconds: this.cfg.rampSeconds, autoOffSeconds: 10 });
  }
}
