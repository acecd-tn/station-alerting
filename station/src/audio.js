// Alert audio: [tone, voice] gap [tone, voice], mixed in Node with a volume
// ramp (gentler and quieter at night), then played as one WAV file.
//
// Windows does two things only, both with built-in components:
//   scripts/speak-to-wav.ps1  - System.Speech renders the dispatch text
//   scripts/play-wav.ps1      - System.Media.SoundPlayer plays the result
// On other platforms (development/testing) speech and playback are logged.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RATE, decodeWav, resample, encodeWav, buildSequence } from './wav.js';
import { loadTone } from './tone.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SCRIPTS = path.join(here, '..', 'scripts');

export class AudioPlayer {
  constructor(cfg, { logger = console, platform = process.platform, workDir, renderSpeech, playFile } = {}) {
    this.cfg = cfg;
    this.log = logger;
    this.platform = platform;
    this.workDir = workDir;
    this.generation = 0;
    this.child = null;
    this.lastFile = null;
    if (renderSpeech) this._renderSpeech = renderSpeech;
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

  async _renderSpeech(text) {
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
