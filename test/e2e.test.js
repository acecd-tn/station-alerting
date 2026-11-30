// End to end: relay server + real station process + fake Shelly device.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createNodeRelay } from '../server/src/node.js';

const sample = JSON.parse(fs.readFileSync(new URL('../samples/iar-test.json', import.meta.url)));
const real = JSON.parse(fs.readFileSync(new URL('../samples/iar-real.json', import.meta.url)));
const IAR = 'iar-key-0123456789abcdefghijkl';
const ADMIN = 'admin-key-0123456789abcdefghij';
const quiet = { info() {}, warn() {}, error() {} };

let relay, relayBase, shelly, shellyCalls = [], station, uiPort, dir;
const until = async (fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 100));
  }
};
const ui = (p, opts) => fetch(`http://127.0.0.1:${uiPort}${p}`, opts);
const uiState = async () => (await ui('/api/state')).json();

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-'));
  relay = createNodeRelay({ iarKey: IAR, adminKey: ADMIN, dataDir: path.join(dir, 'relay'), logger: quiet });
  await new Promise((r) => relay.server.listen(0, '127.0.0.1', r));
  relayBase = `127.0.0.1:${relay.server.address().port}`;

  shelly = http.createServer((req, res) => {
    shellyCalls.push(Object.fromEntries(new URL(req.url, 'http://x').searchParams));
    res.end('{}');
  });
  await new Promise((r) => shelly.listen(0, '127.0.0.1', r));

  const r = await fetch(`http://${relayBase}/admin/stations`, {
    method: 'POST',
    headers: { 'X-Admin-Key': ADMIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Station 1', agencies: 'Integration Test Agency', codes: 'ACRS' }),
  });
  const { setupCode } = await r.json();

  uiPort = 20000 + Math.floor(Math.random() * 20000);
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
    setupCode,
    lights: { devices: [{ name: 'Bay', host: `127.0.0.1:${shelly.address().port}` }] },
    display: { port: uiPort, launchKiosk: false },
  }));
  station = spawn(process.execPath, [path.resolve('station/src/index.js'), path.join(dir, 'config.json')], { stdio: ['ignore', 'pipe', 'pipe'] });
  station.output = '';
  station.stdout.on('data', (d) => (station.output += d));
  station.stderr.on('data', (d) => (station.output += d));
  await until(async () => (await uiState()).connection.connected);
});

after(() => {
  station?.kill();
  relay.server.close();
  shelly.closeAllConnections();
  shelly.close();
});

test('IaR post -> station alerts: lights on, voice text, display shows the call', async () => {
  shellyCalls = [];
  const res = await fetch(`http://${relayBase}/webhook/iar?key=${IAR}`, { method: 'POST', body: JSON.stringify(sample) });
  assert.deepEqual((await res.json()).stations, { 'station-1': 'alert' });

  const s = await until(async () => {
    const st = await uiState();
    return st.active ? st : null;
  });
  assert.equal(s.active.incident.address, '4523 NY-30 12983 SARANAC LAKE NY');
  assert.deepEqual(s.active.matchedUnits, ['Utility 1']);
  assert.equal(s.recent[0].incident.id, '1772038306');

  await until(async () => shellyCalls.length >= 4);
  assert.ok(shellyCalls.every((c) => c.on === 'true' && c.toggle_after === '300'));
  await until(async () => station.output.includes('would say: Utility 1. Test. 4 5 2 3 N Y 30, SARANAC LAKE. 1.'));

  // The relay saw the station's ack.
  const status = await (await fetch(`http://${relayBase}/admin/status`, { headers: { 'X-Admin-Key': ADMIN } })).json();
  assert.ok(status.events[0].acks['station-1']);
});

test('display buttons: clear turns lights off; UI actions need the custom header', async () => {
  assert.equal((await ui('/api/clear', { method: 'POST' })).status, 403);
  shellyCalls = [];
  assert.equal((await ui('/api/clear', { method: 'POST', headers: { 'X-Station-UI': '1' } })).status, 204);
  await until(async () => shellyCalls.length >= 4 && shellyCalls.every((c) => c.on === 'false'));
  assert.equal((await uiState()).active, null);
});

test('station restart does not re-alert, but gets calls missed while down', async () => {
  station.kill();
  await new Promise((r) => station.once('exit', r));
  const missed = structuredClone(sample);
  missed.details.id = 'missed-1';
  missed.hash = 'missed-1';
  missed.headers.type = 'Structure Fire';
  await fetch(`http://${relayBase}/webhook/iar?key=${IAR}`, { method: 'POST', body: JSON.stringify(missed) });

  station = spawn(process.execPath, [path.resolve('station/src/index.js'), path.join(dir, 'config.json')], { stdio: ['ignore', 'pipe', 'pipe'] });
  station.output = '';
  station.stdout.on('data', (d) => (station.output += d));
  const s = await until(async () => {
    const st = await uiState();
    return st.active ? st : null;
  });
  assert.equal(s.active.incident.id, 'missed-1');
  assert.equal(s.active.replay, true);
  assert.ok(!station.output.includes('1772038306'), 'old call not re-alerted');
});

test('real CAD payload: toned-out code routes it; display gets new fields; speech uses them', async () => {
  await ui('/api/clear', { method: 'POST', headers: { 'X-Station-UI': '1' } });
  shellyCalls = [];
  const res = await fetch(`http://${relayBase}/webhook/iar?key=${IAR}`, { method: 'POST', body: JSON.stringify(real) });
  assert.deepEqual((await res.json()).stations, { 'station-1': 'alert' });

  const s = await until(async () => {
    const st = await uiState();
    return st.active && st.active.incident.id === '2026055872' ? st : null;
  });
  const inc = s.active.incident;
  assert.deepEqual(s.active.matchedUnits, ['M22']);
  assert.equal(inc.priority, 'PRIORITY 2');
  assert.equal(inc.locationName, 'MAPLE RIDGE BAPTIST CHURCH');
  assert.equal(inc.crossStreet, 'EMORY RD / TAZEWELL PIKE');
  assert.equal(inc.subtype, 'STRUCTURE FIRE -- RESIDENTIAL');
  assert.equal(inc.dispatchedAt, '2026-11-29T19:13:18.662Z');
  assert.deepEqual(inc.tonedOut, ['ACRS', 'KCFD']);
  // Timer starts at this station's own tone-out (ACRS), not dispatchedAt (19:13:18.662Z).
  assert.equal(s.active.toneOutAt, '2026-11-29T19:13:26.139Z');
  await until(async () => station.output.includes('would say: M22. FIRE, STRUCTURE. MAPLE RIDGE BAPTIST CHURCH. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. Cross streets EMORY Road and TAZEWELL PIKE. Priority 2.'));
  await until(async () => shellyCalls.length >= 4);
});
