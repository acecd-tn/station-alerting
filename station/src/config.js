// Station configuration: config.json merged over these defaults.
// Most stations only need "setupCode" and the Shelly IP address(es).

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULTS = {
  setupCode: '', // from the relay admin page; contains server URL + token
  stationName: '',
  serverUrl: '',
  token: '',
  dataDir: 'data',

  // Quiet hours: lower volume, slower ramp, dimmer lights.
  night: { start: '22:00', end: '07:00' },

  lights: {
    durationSeconds: 300, // lights turn off automatically after this
    rampSeconds: 3, // Shelly fade-in/out time
    brightness: 100,
    nightBrightness: 50,
    nightRampSeconds: 6,
    devices: [
      // { "name": "Apparatus bay", "host": "192.168.1.50", "password": "", "channels": [0, 1, 2, 3] }
    ],
  },

  audio: {
    repeat: 2, // tone + voice, this many times
    gapSeconds: 3, // silence between repeats
    toneEveryRepeat: true,
    // Text-to-speech engine: "windows" (built in) or "piper" (natural voice,
    // installed by Install.cmd). Piper falls back to Windows if it fails.
    tts: {
      engine: 'windows',
      piper: 'tools/piper/piper.exe',
      model: 'voices/en_US-ljspeech-medium.onnx',
      lengthScale: 1.0, // Piper speaking speed: >1 slower, <1 faster
      speaker: null, // for multi-speaker Piper voices only
      timeoutSeconds: 10,
    },
    voice: '', // Windows voice; blank = default, e.g. "Microsoft Zira Desktop"
    rate: 0, // Windows voice speed, -10 (slow) .. 10 (fast)
    day: { startVolume: 0.35, maxVolume: 1.0, rampSeconds: 4 },
    night: { startVolume: 0.08, maxVolume: 0.6, rampSeconds: 10 },
  },

  // Tone by call type. "match" is checked against the IaR call type (and
  // "P<priority>"), first match wins; if nothing matches the type, the
  // subtype is checked the same way. Tones: hilo, warble, rising, beeps,
  // chime, or a path to your own .wav file.
  tones: {
    default: 'hilo',
    test: 'chime',
    rules: [
      { match: 'medical|ems|sick|injur|fall|breath|cardiac|chest|stroke|seizure|unconscious|overdose', tone: 'beeps' },
      { match: 'mva|mvc|accident|crash|vehicle|extrication|rescue', tone: 'warble' },
      { match: 'structure|working fire|entrapment', tone: 'rising' },
    ],
  },

  speech: {
    includePriority: true,
    includeFirstComment: false,
    includeLocationName: true, // e.g. "MAPLE RIDGE BAPTIST CHURCH", before the address
    includeCrossStreet: true, // e.g. "Cross streets EMORY Road and TAZEWELL PIKE", after the address
    includeSubtype: false, // e.g. "STRUCTURE FIRE, RESIDENTIAL", after the call type
    spellHouseNumber: true,
    addressWords: {}, // extra street abbreviations, e.g. { "TPKE": "Turnpike" }
    typeWords: {}, // extra call-type abbreviations, e.g. { "STRUC": "Structure fire" }
    unitWords: {}, // unit prefixes read as words, e.g. { "E": "Engine", "M": "Medic", "BR": "Brush" }: E14 -> "Engine 14"
    unitNames: {}, // exact unit IDs read as names (checked first), e.g. { "R1": "Rescue One" }
    unitNumberStyle: 'whole', // "whole": R780 -> "Rescue 780"; "pairs": R780 -> "Rescue 7 80", M105 -> "Medic 1 oh 5"
  },

  display: {
    port: 8090,
    launchKiosk: true,
    browser: '', // blank = Microsoft Edge
    alertTimeoutMinutes: 20,
    commentScroll: 'smooth', // long comment lists: "smooth" slide, or "step" (jump one comment every 8 s)
    showCallers: false,
    showMap: true,
    timeZone: '',
  },
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

export function decodeSetupCode(code) {
  const c = String(code || '').trim();
  if (!c.startsWith('SA1.')) throw new Error('setup code should start with "SA1."');
  const o = JSON.parse(Buffer.from(c.slice(4), 'base64url').toString('utf8'));
  if (!o.u || !o.t) throw new Error('setup code is incomplete');
  return { serverUrl: o.u, token: o.t, stationName: o.n || '' };
}

const toMinutes = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

export function isNight(night, now = new Date()) {
  const s = toMinutes(night && night.start);
  const e = toMinutes(night && night.end);
  if (s === null || e === null || s === e) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return s < e ? t >= s && t < e : t >= s || t < e;
}

export function resolveConfig(raw, dir = process.cwd()) {
  const cfg = merge(DEFAULTS, raw);
  const problems = [];
  if (cfg.setupCode) {
    try {
      const sc = decodeSetupCode(cfg.setupCode);
      cfg.serverUrl = cfg.serverUrl || sc.serverUrl;
      cfg.token = cfg.token || sc.token;
      cfg.stationName = cfg.stationName || sc.stationName;
    } catch (err) {
      problems.push(`setupCode: ${err.message}`);
    }
  }
  cfg.stationName = cfg.stationName || 'Station';
  cfg.dataDir = path.resolve(dir, cfg.dataDir);
  const resolveTone = (t) => (t && /\.wav$/i.test(t) ? path.resolve(dir, t) : t);
  cfg.tones.default = resolveTone(cfg.tones.default);
  cfg.tones.test = resolveTone(cfg.tones.test);
  cfg.tones.rules = (cfg.tones.rules || []).map((r) => ({ ...r, tone: resolveTone(r.tone) }));
  // Piper paths are relative to the station folder, like tone files.
  const tts = cfg.audio.tts;
  if (tts.piper) tts.piper = path.resolve(dir, tts.piper);
  if (tts.model) tts.model = path.resolve(dir, tts.model);
  if (!['windows', 'piper'].includes(tts.engine)) {
    // A voice setting must never stop the station from alerting.
    console.warn(`[config] unknown audio.tts.engine "${tts.engine}"; using the Windows voice`);
    tts.engine = 'windows';
  }

  if (!/^wss?:\/\//.test(cfg.serverUrl)) problems.push('setupCode is missing (paste the code from the relay admin page)');
  if (!cfg.token) problems.push('setupCode is missing (paste the code from the relay admin page)');
  for (const d of cfg.lights.devices) if (!d.host) problems.push('every lights.devices entry needs a "host" (the Shelly IP address)');
  if (problems.length) throw new Error('Configuration problems:\n  - ' + [...new Set(problems)].join('\n  - '));
  return cfg;
}

export function loadConfig(file) {
  const configPath = path.resolve(file);
  return resolveConfig(JSON.parse(fs.readFileSync(configPath, 'utf8')), path.dirname(configPath));
}
