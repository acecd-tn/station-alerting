import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RATE, decodeWav, encodeWav, buildSequence, resample } from '../src/wav.js';
import { PRESETS, loadTone, chooseTone } from '../src/tone.js';
import { AudioPlayer } from '../src/audio.js';
import { DEFAULTS } from '../src/config.js';

const peak = (a, from, to) => {
  let m = 0;
  for (let i = from; i < to; i++) m = Math.max(m, Math.abs(a[i]));
  return m;
};

test('WAV encode/decode round trip, stereo and resampling', () => {
  const s = new Float32Array(RATE).map((_, i) => Math.sin(i / 10) * 0.5);
  const back = decodeWav(encodeWav(s));
  assert.equal(back.rate, RATE);
  assert.equal(back.samples.length, RATE);
  assert.ok(Math.abs(back.samples[100] - s[100]) < 0.001);
  assert.equal(resample(s, RATE, 44100).length, 44100);
  assert.throws(() => decodeWav(Buffer.from('nope')));
});

test('every preset tone renders and stays in range', () => {
  for (const name of Object.keys(PRESETS)) {
    const t = loadTone(name);
    assert.ok(t.length > RATE, name);
    assert.ok(peak(t, 0, t.length) <= 1, name);
  }
});

test('sequence plays [tone, voice] twice with a gap and ramps volume up', () => {
  const tone = new Float32Array(RATE).fill(1);
  const speech = new Float32Array(RATE).fill(1);
  const out = buildSequence({ tone, speech, repeat: 2, gapSeconds: 2, rampSeconds: 4, startVolume: 0.2, maxVolume: 0.8 });
  // tone(1) + 0.4 + speech(1) + gap(2) + tone(1) + 0.4 + speech(1)
  assert.equal(out.length, Math.round(RATE * 6.8));
  assert.ok(Math.abs(out[0] - 0.2) < 0.01, 'starts quiet');
  assert.ok(out[Math.round(RATE * 0.5)] < out[RATE * 2], 'gets louder');
  assert.equal(peak(out, RATE * 2.5, RATE * 4.3), 0, 'silent gap');
  assert.ok(Math.abs(out[out.length - 1] - 0.8) < 0.01, 'ends at max volume');
});

test('tone chosen by call type rules', () => {
  const t = (type, kind) => chooseTone({ kind, incident: { type } }, DEFAULTS.tones);
  assert.equal(t('Structure Fire'), 'rising');
  assert.equal(t('MEDICAL - CHEST PAIN'), 'beeps');
  assert.equal(t('MVA w/ injuries'), 'beeps'); // first match wins
  assert.equal(t('MVC'), 'warble');
  assert.equal(t('Alarm'), 'hilo');
  assert.equal(t('x', 'test'), 'chime');
  assert.equal(chooseTone({ incident: { type: 'x' } }, { rules: [{ match: '(', tone: 'beeps' }] }), 'hilo');
  // Real CAD types, with subtype as a fallback only.
  const r = (type, subtype) => chooseTone({ incident: { type, subtype, priority: '2' } }, DEFAULTS.tones);
  assert.equal(r('FIRE -- STRUCTURE', 'STRUCTURE FIRE -- RESIDENTIAL'), 'rising');
  assert.equal(r('FIRE -- STRUCTURE', 'STRUCTURE FIRE -- WITH INJURIES'), 'rising');
  assert.equal(r('FIRE', 'STRUCTURE FIRE -- RESIDENTIAL'), 'rising');
  assert.equal(r('EMS -- MEDICAL CALL', ''), 'beeps');
  assert.equal(r('FIRE -- VEHICLE', ''), 'warble');
  assert.equal(r('FIRE -- ALARM', 'COMMERCIAL'), 'hilo');
  assert.equal(r('(EMS) SICK/UNKNOWN MEDICAL', ''), 'beeps');
  // "PRIORITY 1" is offered to rules as "P1"
  assert.equal(chooseTone({ incident: { type: 'ALARM', priority: 'PRIORITY 1' } }, { rules: [{ match: '\\bP1\\b', tone: 'rising' }] }), 'rising');
});

test('player builds a ramped day/night WAV with speech', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-'));
  const played = [];
  const p = new AudioPlayer(DEFAULTS.audio, {
    workDir: dir,
    logger: { info() {}, error() {} },
    renderSpeech: async () => new Float32Array(RATE).fill(0.5),
    playFile: async (f) => played.push(f),
  });
  const day = decodeWav(fs.readFileSync(await p.alert({ text: 'x', tone: 'beeps' }))).samples;
  const night = decodeWav(fs.readFileSync(await p.alert({ text: 'x', tone: 'beeps', night: true }))).samples;
  assert.equal(played.length, 2);
  assert.ok(peak(night, 0, night.length) < peak(day, 0, day.length) * 0.75, 'night is quieter');
  assert.ok(peak(night, 0, RATE / 2) < 0.15, 'night starts very quiet');
});
