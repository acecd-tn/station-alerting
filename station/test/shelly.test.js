import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { StationLights } from '../src/shelly.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

const servers = [];
after(() => servers.forEach((s) => (s.closeAllConnections(), s.close())));

// Minimal fake Shelly Gen2 device, optionally requiring digest auth.
function fakeShelly(password) {
  const calls = [];
  const nonce = 'abc123';
  const realm = 'shellyplusrgbwpm-test';
  const server = http.createServer((req, res) => {
    if (password) {
      const h = req.headers.authorization || '';
      const p = Object.fromEntries([...h.matchAll(/(\w+)="?([^",]+)"?/g)].map((m) => [m[1], m[2]]));
      const expect = sha(`${sha(`admin:${realm}:${password}`)}:${nonce}:${p.nc}:${p.cnonce}:auth:${sha(`GET:${p.uri}`)}`);
      if (p.response !== expect) {
        res.writeHead(401, { 'WWW-Authenticate': `Digest qop="auth", realm="${realm}", nonce="${nonce}", algorithm=SHA-256` });
        return res.end();
      }
    }
    const u = new URL(req.url, 'http://x');
    calls.push({ method: u.pathname, ...Object.fromEntries(u.searchParams) });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"was_on":false}');
  });
  servers.push(server);
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, calls, host: `127.0.0.1:${server.address().port}` })));
}

const quiet = { info() {}, error() {} };

test('turns on all 4 channels with ramp + device auto-off, dimmer at night', async () => {
  const dev = await fakeShelly();
  const lights = new StationLights({ durationSeconds: 300, rampSeconds: 3, devices: [{ host: dev.host }] }, { logger: quiet });
  assert.equal(await lights.alert(), 1);
  assert.equal(dev.calls.length, 4);
  assert.deepEqual(dev.calls.map((c) => c.id).sort(), ['0', '1', '2', '3']);
  assert.deepEqual(dev.calls[0], { method: '/rpc/Light.Set', id: dev.calls[0].id, on: 'true', transition_duration: '3', brightness: '100', toggle_after: '300' });

  dev.calls.length = 0;
  await lights.alert({ night: true });
  assert.equal(dev.calls[0].brightness, '50');
  assert.equal(dev.calls[0].transition_duration, '6');

  dev.calls.length = 0;
  await lights.off();
  assert.equal(dev.calls.length, 4);
  assert.equal(dev.calls[0].on, 'false');
  assert.equal(dev.calls[0].toggle_after, undefined);
});

test('authenticates with digest; reports wrong password and unreachable devices', async () => {
  const dev = await fakeShelly('s3cret');
  assert.equal(await new StationLights({ devices: [{ host: dev.host, password: 's3cret' }] }, { logger: quiet }).alert(), 1);
  assert.equal(dev.calls.length, 4);
  const errors = [];
  const log = { info() {}, error: (m) => errors.push(m) };
  assert.equal(await new StationLights({ retries: 1, devices: [{ host: dev.host, password: 'wrong' }] }, { logger: log }).alert(), 0);
  assert.equal(await new StationLights({ retries: 1, devices: [{ host: dev.host }] }, { logger: log }).alert(), 0);
  assert.match(errors.join('\n'), /wrong password/);
  assert.match(errors.join('\n'), /requires a password/);
  assert.equal(await new StationLights({ retries: 1, devices: [{ host: '127.0.0.1:1', timeoutMs: 500 }] }, { logger: log }).alert(), 0);
});
