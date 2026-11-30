// Alert audio: [tone, voice] gap [tone, voice], mixed in Node with a volume
// ramp (gentler and quieter at night), then played as one WAV file.
//
// Text-to-speech engines (config audio.tts.engine):
//   "windows" (default) - scripts/speak-to-wav.ps1, System.Speech
//   "piper"             - Piper neural voice (tools/piper/piper.exe + a voice
//                         model). If Piper is missing, slow or fails, the
//                         Windows voice is used for that alert instead.
// Playback: scripts/play-wav.ps1, System.Media.SoundPlayer.
// On other platforms (development/testing) Windows speech and playback are
// logged; Piper runs on any platform if its executable is present.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RATE, decodeWav, resample, encodeWav, buildSequence } from './wav.js';
import { loadTone } from './tone.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(here, '..', 'scripts');

export class AudioPlayer {
  constructor(cfg, { logger = console, platform = process.platform, workDir, renderSpeech, renderWindows, playFile } = {}) {
    this.cfg = cfg;
    this.log = logger;
    this.platform = platform;
    this.workDir = workDir;
    this.generation = 0;
    this.child = null;
    this.lastFile = null;
    if (renderSpeech) this._renderSpeech = renderSpeech;
    if (renderWindows) this._renderWindows = renderWindows;
    if (playFile) this._playFile = playFile;
    fs.mkdirSync(workDir, { recursive: true });
  }

  _ps(script, args, stdin) {
    return new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(SCRIPTS, script), ...args], {
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'pipe'],
      });
      this.child = child;
      let err = '';
      child.stderr.on('data', (d) => (err += d));
      child.on('error', reject);
      child.on('exit', (code, signal) => {
        if (this.child === child) this.child = null;
        if (code === 0) resolve();
        else reject(new Error(signal ? 'stopped' : `${script} exited ${code}: ${err.trim()}`));
      });
      child.stdin.end(stdin || '', 'utf8');
    });
  }

  _warn(msg) {
    (this.log.warn || this.log.error).call(this.log, msg);
  }

  // Pick the engine. Piper problems never silence an alert: fall back to
  // the Windows voice and say why in the log.
  async _renderSpeech(text) {
    const tts = this.cfg.tts || {};
    if (tts.engine === 'piper') {
      const gen = this.generation;
      try {
        return await this._renderPiper(text, tts);
      } catch (err) {
        if (gen !== this.generation) return null; // alert was replaced/cleared meanwhile
        this._warn(`[audio] Piper voice unavailable (${err.message}); using the Windows voice for this alert`);
      }
    }
    return this._renderWindows(text);
  }

  // Runs piper.exe once per alert. The dispatch text goes in on standard
  // input, never on the command line. Measured: ~0.8 s for a full dispatch
  // (~0.4 s of it loading the model) on a 4-core PC.
  _renderPiper(text, tts) {
    const exe = tts.piper;
    const model = tts.model;
    const timeoutMs = Math.max(1, Number(tts.timeoutSeconds) || 10) * 1000;
    if (!exe || !fs.existsSync(exe)) return Promise.reject(new Error(`Piper not found at ${exe || '(no path set)'}`));
    if (!model || !fs.existsSync(model)) return Promise.reject(new Error(`voice model not found at ${model || '(no path set)'}`));
    if (!fs.existsSync(`${model}.json`)) return Promise.reject(new Error(`voice config not found at ${model}.json`));

    const out = path.join(this.workDir, 'piper-speech.wav');
    fs.rmSync(out, { force: true });
    const lengthScale = Number(tts.lengthScale);
    const args = ['--model', model, '--output_file', out, '--length_scale', String(lengthScale > 0 ? lengthScale : 1), '--quiet'];
    if (tts.speaker !== null && tts.speaker !== undefined && tts.speaker !== '') args.push('--speaker', String(tts.speaker));

    const started = Date.now();
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.child === child) this.child = null;
        if (err) reject(err);
        else resolve(value);
      };
      const child = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
      this.child = child;
      const timer = setTimeout(() => {
        child.kill();
        done(new Error(`timed out after ${timeoutMs / 1000}s`));
      }, timeoutMs);
      let err = '';
      child.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
      child.on('error', (e) => done(new Error(`could not start Piper: ${e.message}`)));
      child.on('exit', (code, signal) => {
        if (code !== 0) return done(new Error(signal ? `Piper stopped (${signal})` : `Piper exited with code ${code}${err.trim() ? ': ' + err.trim() : ''}`));
        try {
          const { rate, samples } = decodeWav(fs.readFileSync(out));
          if (!samples.length) throw new Error('empty audio');
          this.log.info(`[audio] Piper rendered speech in ${Date.now() - started} ms`);
          done(null, resample(samples, rate, RATE));
        } catch (e) {
          done(new Error(`Piper output unusable: ${e.message}`));
        }
      });
      child.stdin.on('error', () => {}); // Piper may exit before reading (bad model); handled above
      // One line: Piper reads standard input line by line.
      child.stdin.end(String(text).replace(/\s*[\r\n]+\s*/g, ' ') + '\n', 'utf8');
    });
  }

  async _renderWindows(text) {
    if (this.platform !== 'win32') {
      this.log.info(`[audio] (not Windows) would say: ${text}`);
      return null;
    }
    const out = path.join(this.workDir, 'speech.wav');
    const args = ['-Out', out, '-Rate', String(this.cfg.rate || 0)];
    if (this.cfg.voice) args.push('-Voice', this.cfg.voice);
    await this._ps('speak-to-wav.ps1', args, text);
    const { rate, samples } = decodeWav(fs.readFileSync(out));
    return resample(samples, rate, RATE);
  }

  async _playFile(file, seconds) {
    if (this.platform !== 'win32') {
      this.log.info(`[audio] (not Windows) would play ${path.basename(file)} (${seconds.toFixed(1)}s)`);
      return;
    }
    await this._ps('play-wav.ps1', ['-File', file]);
  }

  _levels(night) {
    const day = { startVolume: 0.35, maxVolume: 1, rampSeconds: 4, ...this.cfg.day };
    return night ? { startVolume: 0.08, maxVolume: 0.6, rampSeconds: 10, ...this.cfg.night } : day;
  }

  // Full alert: tone + voice, repeated with a gap, ramped.
  async alert({ text, tone, night = false }) {
    this.stop();
    const gen = ++this.generation;
    let speech = null;
    try {
      speech = await this._renderSpeech(text);
    } catch (err) {
      this.log.error(`[audio] text-to-speech failed, playing tone only: ${err.message}`);
    }
    if (gen !== this.generation) return null;
    let toneSamples = null;
    try {
      toneSamples = loadTone(tone);
    } catch (err) {
      this.log.error(`[audio] tone "${tone}" unusable (${err.message}); using built-in hilo`);
      toneSamples = loadTone('hilo');
    }
    const samples = buildSequence({
      tone: toneSamples,
      speech,
      repeat: this.cfg.repeat ?? 2,
      gapSeconds: this.cfg.gapSeconds ?? 3,
      toneEveryRepeat: this.cfg.toneEveryRepeat !== false,
      ...this._levels(night),
    });
    return this._play(samples, gen);
  }

  // Voice only, once (the "Repeat voice" button).
  async speak({ text, night = false }) {
    this.stop();
    const gen = ++this.generation;
    const speech = await this._renderSpeech(text).catch(() => null);
    if (!speech || gen !== this.generation) return null;
    const { maxVolume } = this._levels(night);
    return this._play(buildSequence({ speech, repeat: 1, rampSeconds: 0.01, startVolume: maxVolume, maxVolume }), gen);
  }

  async _play(samples, gen) {
    const file = path.join(this.workDir, `alert-${gen}.wav`);
    fs.writeFileSync(file, encodeWav(samples));
    if (this.lastFile && this.lastFile !== file) fs.rm(this.lastFile, { force: true }, () => {});
    this.lastFile = file;
    try {
      await this._playFile(file, samples.length / RATE);
    } catch (err) {
      if (err.message !== 'stopped') this.log.error(`[audio] playback failed: ${err.message}`);
    }
    return file;
  }

  stop() {
    this.generation++;
    if (this.child) {
      this.child.kill();
      this.child = null;
    }
  }
}
