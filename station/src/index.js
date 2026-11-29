#!/usr/bin/env node
// Station alerting client entry point.
//   node src/index.js [path/to/config.json]

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig } from './config.js';
import { RelayConnection } from './connection.js';
import { StationLights } from './shelly.js';
import { AudioPlayer } from './audio.js';
import { Alerter } from './alerter.js';
import { createUiServer } from './ui.js';

const configPath = process.argv[2] || process.env.CONFIG || 'config.json';
let config;
try {
  config = loadConfig(configPath);
} catch (err) {
  console.error(err.code === 'ENOENT' ? `Cannot find ${path.resolve(configPath)}. Copy config.example.json to config.json and edit it.` : err.message);
  process.exit(1);
}

fs.mkdirSync(config.dataDir, { recursive: true });

const lights = new StationLights(config.lights);
const audio = new AudioPlayer(config.audio, { workDir: path.join(config.dataDir, 'audio') });
const alerter = new Alerter({ config, lights, audio });

const ui = createUiServer(alerter);
ui.listen(config.display.port, '127.0.0.1', () => {
  const url = `http://127.0.0.1:${config.display.port}/`;
  console.log(`[station] ${config.stationName}: display at ${url}`);
  if (config.display.launchKiosk) launchKiosk(url);
});

const relay = new RelayConnection({ serverUrl: config.serverUrl, token: config.token, getLastSeq: () => alerter.lastSeq });
relay.on('status', (s) => alerter.setConnection(s));
relay.on('incident', (msg) => alerter.handleMessage(msg));
relay.start();

// Make sure lights are off at startup (e.g. after a crash mid-alert).
lights.off().catch(() => {});

function findEdge() {
  const candidates = [
    config.display.browser,
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p));
}

function launchKiosk(url) {
  if (process.platform !== 'win32') return console.log('[station] (not Windows) open the display URL in a browser');
  const exe = findEdge();
  if (!exe) return console.error('[station] Microsoft Edge not found; set display.browser in config.json');
  const profile = path.join(config.dataDir, 'browser-profile');
  const child = spawn(exe, [`--kiosk`, url, '--edge-kiosk-type=fullscreen', '--no-first-run', `--user-data-dir=${profile}`, '--disable-features=Translate'], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
  console.log('[station] launched kiosk display');
}

process.on('unhandledRejection', (err) => console.error('[station] unhandled:', err));
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    relay.stop();
    await lights.off().catch(() => {});
    process.exit(0);
  });
}
