// Built-in alert tones, generated as mono float samples (no audio files
// needed). Each preset is ~3-4 seconds. Custom .wav files can also be used.

import fs from 'node:fs';
import { RATE, decodeWav, resample } from './wav.js';

function synth(seconds, fn) {
  const n = Math.round(seconds * RATE);
  const out = new Float32Array(n);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const { freq, amp } = fn(t);
    phase += (2 * Math.PI * freq) / RATE;
    // gentle edges on every on/off transition avoid clicks
    out[i] = Math.sin(phase) * amp;
  }
  // fade the very start and end
  const f = Math.min(400, n / 4);
  for (let i = 0; i < f; i++) {
    out[i] *= i / f;
    out[n - 1 - i] *= i / f;
  }
  return out;
}

const gate = (t, period, duty) => {
  const p = (t % period) / period;
  if (p > duty) return 0;
  const edge = 0.01 / period;
  return Math.min(1, p / edge, (duty - p) / edge);
};

export const PRESETS = {
  // Classic two-tone hi-lo (fire)
  hilo: () => synth(3.6, (t) => ({ freq: Math.floor(t / 0.45) % 2 ? 650 : 960, amp: 0.8 })),
  // Fast warble (rescue / MVA)
  warble: () => synth(3.6, (t) => ({ freq: 800 + 250 * Math.sin(2 * Math.PI * 8 * t), amp: 0.8 })),
  // Rising sweep, repeated (high priority)
  rising: () => synth(3.6, (t) => ({ freq: 500 + 900 * ((t % 1.2) / 1.2), amp: 0.8 * gate(t, 1.2, 0.92) })),
  // Repeating beeps (medical)
  beeps: () => synth(3.2, (t) => ({ freq: 1050, amp: 0.75 * gate(t, 0.4, 0.55) })),
  // Soft three-note chime (tests / informational)
  chime: () =>
    synth(2.4, (t) => {
      const notes = [784, 988, 1175];
      const k = Math.min(2, Math.floor(t / 0.6));
      const local = t - k * 0.6;
      return { freq: notes[k], amp: 0.7 * Math.exp(-local * 2.2) * (t < 1.8 ? 1 : Math.exp(-(t - 1.8) * 6)) };
    }),
};

const cache = new Map();

// name: a preset name above, or a path to a .wav file
export function loadTone(name) {
  if (!name) name = 'hilo';
  if (cache.has(name)) return cache.get(name);
  let samples;
  if (PRESETS[name]) samples = PRESETS[name]();
  else {
    const { rate, samples: s } = decodeWav(fs.readFileSync(name));
    samples = resample(s, rate);
  }
  cache.set(name, samples);
  return samples;
}

// Pick a tone for an incident from ordered rules: [{ match: "regex", tone }]
export function chooseTone(msg, tones = {}) {
  if (msg.kind === 'test') return tones.test || 'chime';
  const inc = msg.incident;
  // The call type (plus "P<priority>") decides first; the subtype is only
  // consulted when no rule matches the type, so e.g. "FIRE -- STRUCTURE"
  // with subtype "... WITH INJURIES" stays a fire tone.
  // Priority "PRIORITY 1" (or "1") is also offered as "P1" for rules.
  const pnum = (String(inc.priority || '').match(/\d+/) || [])[0];
  const candidates = [`${inc.type || ''} ${inc.priority || ''} ${pnum ? 'P' + pnum : ''}`, inc.subtype || ''];
  for (const text of candidates) {
    if (!text.trim()) continue;
    for (const rule of tones.rules || []) {
      try {
        if (new RegExp(rule.match, 'i').test(text)) return rule.tone;
      } catch {
        /* bad regex in config: skip it */
      }
    }
  }
  return tones.default || 'hilo';
}
