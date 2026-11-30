// Piper engine: rendering, stdin, and fallback to the Windows voice.
// Uses test/fixtures/fake-piper.mjs in place of piper.exe (POSIX shebang,
// so these tests run on Linux/macOS CI; they are skipped on Windows).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AudioPlayer } from '../src/audio.js';
import { DEFAULTS, resolveConfig } from '../src/config.js';
import { RATE, decodeWav } from '../src/wav.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-piper.mjs');
const skip = process.platform === 'win32' ? 'fake Piper uses a POSIX shebang' : false;
const TEXT = 'M22. FIRE, STRUCTURE. 4 4 1 7 MAPLE RIDGE Road, CORRYTON.\nCross streets EMORY Road and TAZEWELL PIKE. 2.';

// A voice model file + its .json config, named to pick the fake's behaviour.
function setup(kind, ttsExtra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'piper-'));
  const model = path.join(dir, `voice-${kind}.onnx`);
  fs.writeFileSync(model, 'x');
  fs.writeFileSync(`${model}.json`, '{}');
  const logs = [];
  const windowsCalls = [];
  const played = [];
  const player = new AudioPlayer(
    { ...DEFAULTS.audio, tts: { ...DEFAULTS.audio.tts, engine: 'piper', piper: FAKE, model, ...ttsExtra } },
    {
      workDir: path.join(dir, 'work'),
      logger: { info: (m) => logs.push(m), warn: (m) => logs.push('WARN ' + m), error: (m) => logs.push('ERROR ' + m) },
      renderWindows: async (text) => {
        windowsCalls.push(text);
        return new Float32Array(RATE).fill(0.25); // 1 s of "Windows speech"
      },
      playFile: async (f) => played.push(f),
    },
  );
  const call = () => JSON.parse(fs.readFileSync(path.join(dir, 'work', 'piper-speech.wav.call.json'), 'utf8'));
  return { dir, model, player, logs, windowsCalls, played, call };
}

test('Piper renders the speech; the WAV goes through the normal tone/ramp/repeat mix', { skip }, async () => {
  const t = setup('ok', { lengthScale: 1.2, speaker: 3 });
  const file = await t.player.alert({ text: TEXT, tone: 'beeps' });
  assert.equal(t.windowsCalls.length, 0, 'Windows voice not used');
  assert.equal(t.played.length, 1);
  const s = decodeWav(fs.readFileSync(file)).samples;
  // beeps (3.2 s) + 0.4 s + speech 0.5 s, twice, with a 3 s gap
  assert.equal(s.length, Math.round(RATE * (3.2 + 0.4 + 0.5) * 2 + RATE * 3));
  const args = t.call().args;
  assert.deepEqual(args.slice(0, 2), ['--model', t.model]);
  assert.equal(args[args.indexOf('--length_scale') + 1], '1.2');
  assert.equal(args[args.indexOf('--speaker') + 1], '3');
  assert.match(t.logs.join('\n'), /Piper rendered speech in \d+ ms/);
});

test('dispatch text goes to Piper on standard input, never on the command line', { skip }, async () => {
  const t = setup('ok');
  await t.player.alert({ text: TEXT, tone: 'hilo' });
  const { args, stdin } = t.call();
  assert.equal(stdin, TEXT.replace('\n', ' ') + '\n', 'one line on stdin');
  assert.ok(!args.some((a) => a.includes('MAPLE') || a.includes('M22')), 'text not in argv');
  assert.ok(!args.includes('--speaker'), 'no --speaker when speaker is null');
  assert.equal(args[args.indexOf('--length_scale') + 1], '1');
});

test('falls back to the Windows voice when Piper or the voice is missing', { skip }, async () => {
  for (const [extra, why] of [
    [{ piper: '/no/such/piper.exe' }, /Piper not found/],
    [{ model: '/no/such/voice.onnx' }, /voice model not found/],
  ]) {
    const t = setup('ok', extra);
    const file = await t.player.alert({ text: TEXT, tone: 'hilo' });
    assert.deepEqual(t.windowsCalls, [TEXT]);
    assert.ok(file && t.played.length === 1, 'alert still played');
    assert.match(t.logs.join('\n'), why);
    assert.match(t.logs.join('\n'), /using the Windows voice/);
  }
  const t = setup('ok');
  fs.rmSync(`${t.model}.json`);
  await t.player.alert({ text: TEXT, tone: 'hilo' });
  assert.equal(t.windowsCalls.length, 1);
  assert.match(t.logs.join('\n'), /voice config not found/);
});

test('falls back to the Windows voice when Piper fails or writes nothing', { skip }, async () => {
  const f = setup('fail');
  await f.player.alert({ text: TEXT, tone: 'hilo' });
  assert.equal(f.windowsCalls.length, 1);
  assert.match(f.logs.join('\n'), /exited with code 1: Failed to load voice model/);
  assert.equal(f.played.length, 1);

  const e = setup('empty');
  await e.player.alert({ text: TEXT, tone: 'hilo' });
  assert.equal(e.windowsCalls.length, 1);
  assert.match(e.logs.join('\n'), /Piper output unusable/);
});

test('falls back to the Windows voice when Piper times out', { skip }, async () => {
  const t = setup('hang', { timeoutSeconds: 1 });
  const started = Date.now();
  await t.player.alert({ text: TEXT, tone: 'hilo' });
  const took = Date.now() - started;
  assert.ok(took >= 900 && took < 4000, `took ${took} ms`);
  assert.equal(t.windowsCalls.length, 1);
  assert.match(t.logs.join('\n'), /timed out after 1s/);
  assert.equal(t.played.length, 1);
});

test('clearing an alert while Piper runs does not fall back or play', { skip }, async () => {
  const t = setup('hang', { timeoutSeconds: 5 });
  const p = t.player.alert({ text: TEXT, tone: 'hilo' });
  await new Promise((r) => setTimeout(r, 300));
  t.player.stop();
  assert.equal(await p, null);
  assert.equal(t.windowsCalls.length, 0);
  assert.equal(t.played.length, 0);
});

test('config: Windows by default; Piper paths resolve against the station folder', () => {
  const code = 'SA1.' + Buffer.from(JSON.stringify({ u: 'wss://r/ws', t: 't' })).toString('base64url');
  const def = resolveConfig({ setupCode: code }, '/stations/one');
  assert.equal(def.audio.tts.engine, 'windows');
  const c = resolveConfig({ setupCode: code, audio: { tts: { engine: 'piper', model: 'voices/en_US-lessac-medium.onnx' } } }, '/stations/one');
  assert.equal(c.audio.tts.piper, path.resolve('/stations/one', 'tools/piper/piper.exe'));
  assert.equal(c.audio.tts.model, path.resolve('/stations/one', 'voices/en_US-lessac-medium.onnx'));
  assert.equal(c.audio.tts.lengthScale, 1);
  assert.equal(c.audio.rate, 0, 'other audio settings kept');
  const odd = resolveConfig({ setupCode: code, audio: { tts: { engine: 'espeak' } } }, '/x');
  assert.equal(odd.audio.tts.engine, 'windows', 'unknown engine never blocks alerting');
});
