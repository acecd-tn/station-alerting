import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveConfig, decodeSetupCode, isNight } from '../src/config.js';

const code = 'SA1.' + Buffer.from(JSON.stringify({ u: 'wss://relay.example/ws', t: 'tok', n: 'Station 7' })).toString('base64url');

test('setup code fills server URL, token and name', () => {
  const c = resolveConfig({ setupCode: code });
  assert.equal(c.serverUrl, 'wss://relay.example/ws');
  assert.equal(c.token, 'tok');
  assert.equal(c.stationName, 'Station 7');
  assert.equal(c.lights.durationSeconds, 300); // defaults kept
  assert.throws(() => decodeSetupCode('garbage'), /SA1/);
  assert.throws(() => resolveConfig({}), /setupCode is missing/);
  assert.throws(() => resolveConfig({ setupCode: code, lights: { devices: [{}] } }), /host/);
});

test('night window, including across midnight', () => {
  const at = (h, m = 0) => new Date(2026, 0, 1, h, m);
  const n = { start: '22:00', end: '07:00' };
  assert.equal(isNight(n, at(23)), true);
  assert.equal(isNight(n, at(3)), true);
  assert.equal(isNight(n, at(7)), false);
  assert.equal(isNight(n, at(12)), false);
  assert.equal(isNight({ start: '01:00', end: '05:00' }, at(2)), true);
  assert.equal(isNight({}, at(2)), false);
});
