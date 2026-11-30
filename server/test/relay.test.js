import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNodeRelay } from '../src/node.js';

const sample = JSON.parse(fs.readFileSync(new URL('../../samples/iar-test.json', import.meta.url)));
const real = JSON.parse(fs.readFileSync(new URL('../../samples/iar-real.json', import.meta.url)));
const quiet = { info() {}, warn() {}, error: console.error };
const IAR = 'iar-key-0123456789abcdefghijkl';
const ADMIN = 'admin-key-0123456789abcdefghij';

let ctx, base, dataDir, s1, s2;

const admin = (method, p, body) =>
  fetch(`http://${base}${p}`, { method, headers: { 'X-Admin-Key': ADMIN, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });

const decode = (code) => JSON.parse(Buffer.from(code.slice(4), 'base64url').toString());

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-test-'));
  ctx = createNodeRelay({ iarKey: IAR, adminKey: ADMIN, dataDir, logger: quiet });
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  base = `127.0.0.1:${ctx.server.address().port}`;
});
after(() => new Promise((r) => ctx.server.close(r)));

// Uses Node's built-in WebSocket, exactly like the station client.
function connect(token, lastSeq) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://${base}/ws?token=${encodeURIComponent(token)}`);
    const inbox = [];
    const waiters = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.type === 'welcome') return resolve(client);
      if (waiters.length) waiters.shift()(m);
      else inbox.push(m);
    };
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', lastSeq }));
    ws.onerror = () => reject(new Error('connect failed'));
    const client = {
      next: (ms = 2000) =>
        inbox.length
          ? Promise.resolve(inbox.shift())
          : new Promise((res, rej) => {
              const w = (m) => (clearTimeout(t), res(m));
              const t = setTimeout(() => (waiters.splice(waiters.indexOf(w), 1), rej(new Error('timeout'))), ms);
              waiters.push(w);
            }),
      send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
      close: () => new Promise((r) => { ws.onclose = r; ws.close(); }),
    };
  });
}

const postIaR = (body, key = IAR) =>
  fetch(`http://${base}/webhook/iar?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

test('admin creates stations and gets setup codes', async () => {
  assert.equal((await fetch(`http://${base}/admin/status`)).status, 401);
  assert.equal((await fetch(`http://${base}/admin`)).status, 200); // static shell
  let r = await admin('POST', '/admin/stations', { name: 'Station 1', agencies: 'Integration Test Agency' });
  assert.equal(r.status, 200);
  s1 = decode((await r.json()).setupCode);
  assert.equal(s1.u, `ws://${base}/ws`);
  assert.equal(s1.n, 'Station 1');
  r = await admin('POST', '/admin/stations', { name: 'Station 2', agencies: 'Other Agency', units: 'Engine 2' });
  s2 = decode((await r.json()).setupCode);
  assert.equal((await admin('POST', '/admin/stations', { name: 'No routing' })).status, 400);
});

test('rejects bad webhook key and bad station token', async () => {
  assert.equal((await postIaR(sample, 'nope')).status, 401);
  await assert.rejects(connect('bad-token'));
});

test('routes by agency, records acks, ignores IaR retries, sends updates', async () => {
  const c1 = await connect(s1.t);
  const c2 = await connect(s2.t);
  const body = await (await postIaR(sample)).json();
  assert.deepEqual(body.stations, { 'station-1': 'alert' });

  const msg = await c1.next();
  assert.equal(msg.alert, true);
  assert.equal(msg.kind, 'new');
  assert.equal(msg.incident.agency, 'Integration Test Agency');
  assert.deepEqual(msg.matchedUnits, ['Utility 1']);
  await assert.rejects(c2.next(300));

  c1.send({ type: 'ack', seq: msg.seq });
  c1.send('{"type":"ping"}');
  assert.equal((await c1.next()).type, 'pong');
  const st = await (await admin('GET', '/admin/status')).json();
  assert.ok(st.events[0].acks['station-1']);
  assert.deepEqual(st.agenciesSeen, ['Integration Test Agency']);
  assert.equal(st.stations.find((s) => s.id === 'station-1').connections, 1);

  assert.equal((await (await postIaR(sample)).json()).duplicate, true);
  await assert.rejects(c1.next(300));

  const upd = structuredClone(sample);
  upd.hash = 'changed';
  upd.units.push({ id: 'Engine 2', status: 'dispatched' });
  await postIaR(upd);
  const u1 = await c1.next();
  assert.equal(u1.kind, 'update');
  assert.equal(u1.alert, false);
  const u2 = await c2.next();
  assert.equal(u2.alert, true);
  assert.deepEqual(u2.matchedUnits, ['Engine 2']);
  await c1.close();
  await c2.close();
});

test('accepts JSON inside a form field; rejects garbage', async () => {
  const inc = structuredClone(sample);
  inc.details.id = 'form-1';
  const r = await fetch(`http://${base}/webhook/iar`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${IAR}` },
    body: new URLSearchParams({ data: JSON.stringify(inc) }).toString(),
  });
  assert.equal((await r.json()).incidentId, 'form-1');
  assert.equal((await postIaR('not json')).status, 400);
});

test('replays missed events on reconnect', async () => {
  const st = await (await admin('GET', '/admin/status')).json();
  const inc = structuredClone(sample);
  inc.details.id = 'missed-1';
  inc.hash = 'missed-1';
  await postIaR(inc);
  const c1 = await connect(s1.t, st.seq);
  const m = await c1.next();
  assert.equal(m.incident.id, 'missed-1');
  assert.equal(m.replay, true);
  assert.equal(m.alert, true);
  await c1.close();
});

test('test alerts, raw log, token rotation and removal', async () => {
  const c1 = await connect(s1.t);
  assert.equal((await admin('POST', '/admin/test?station=station-1')).status, 200);
  assert.equal((await c1.next()).kind, 'test');

  const raw = await (await admin('GET', '/admin/raw')).json();
  assert.ok(raw.length >= 3);
  assert.ok(raw.some((r) => r.error));
  assert.equal((await fetch(`http://${base}/admin/raw`, { method: 'DELETE' })).status, 401);
  const cleared = await (await admin('DELETE', '/admin/raw')).json();
  assert.equal(cleared.removed, raw.length);
  assert.deepEqual(await (await admin('GET', '/admin/raw')).json(), []);

  const r = await admin('POST', '/admin/stations/station-1', { newToken: true });
  const fresh = decode((await r.json()).setupCode);
  assert.notEqual(fresh.t, s1.t);
  await assert.rejects(connect(s1.t));
  const c1b = await connect(fresh.t);
  await c1b.close();

  assert.equal((await admin('DELETE', '/admin/stations/station-2')).status, 200);
  await assert.rejects(connect(s2.t));
});

test('real CAD payload: routes by toned-out code; later "toned out" adds a station', async () => {
  const add = async (body) => decode((await (await admin('POST', '/admin/stations', body)).json()).setupCode);
  const acrs = await add({ name: 'Rescue Squad', codes: 'acrs, ACRS' });
  const cvfd = await add({ name: 'Claxton VFD', codes: 'CVFD' });
  const st0 = await (await admin('GET', '/admin/status')).json();
  assert.deepEqual(st0.stations.find((x) => x.id === 'rescue-squad').codes, ['ACRS']);

  const ca = await connect(acrs.t);
  const cc = await connect(cvfd.t);
  assert.deepEqual((await (await postIaR(real)).json()).stations, { 'rescue-squad': 'alert' });
  const m = await ca.next();
  assert.equal(m.alert, true);
  assert.deepEqual(m.matchedUnits, ['M22']);
  assert.deepEqual(m.incident.tonedOut, ['ACRS', 'KCFD']);
  assert.equal(m.incident.priority, 'PRIORITY 2');
  await assert.rejects(cc.next(300));

  const upd = structuredClone(real);
  upd.hash = 'real-update-1';
  upd.comments.push({ message: 'CVFD Toned Out', createdAtISO: '2026-11-29T19:15:02.5Z' });
  assert.deepEqual((await (await postIaR(upd)).json()).stations, { 'rescue-squad': 'update', 'claxton-vfd': 'alert' });
  const u1 = await ca.next();
  assert.equal(u1.alert, false);
  assert.equal(u1.kind, 'update');
  const u2 = await cc.next();
  assert.equal(u2.alert, true);
  assert.equal(u2.kind, 'update');

  const st = await (await admin('GET', '/admin/status')).json();
  const codes = st.codesSeen.map((c) => c.code);
  assert.deepEqual(codes.slice(0, 3).sort(), ['ACRS', 'CVFD', 'KCFD']);
  assert.ok(st.codesSeen.find((c) => c.code === 'KNOX COUNTY FIRE' && !c.tonedOut));
  assert.deepEqual(st.events[0].tonedOut, ['ACRS', 'KCFD', 'CVFD']);
  await ca.close();
  await cc.close();
});

test('each station gets its own tone-out time; a later agency gets a later start', async () => {
  const add = async (body) => decode((await (await admin('POST', '/admin/stations', body)).json()).setupCode);
  const acrs = await add({ name: 'ACRS Bench', codes: 'ACRS' });
  const avfd = await add({ name: 'Andersonville VFD', codes: 'AVFD' });
  const all = await add({ name: 'All Calls', agencies: '*' });
  const [ca, cv, cx] = [await connect(acrs.t), await connect(avfd.t), await connect(all.t)];

  // Real payload: ACRS toned out 19:13:26.139Z; INITIAL TONEOUT moved to 19:13:20Z here.
  const first = structuredClone(real);
  first.details.id = 'tone-1';
  first.hash = 'tone-1a';
  first.comments[0].createdAtISO = '2026-11-29T19:13:20Z';
  await postIaR(first);
  const a1 = await ca.next();
  assert.equal(a1.alert, true);
  assert.equal(a1.toneOutAt, '2026-11-29T19:13:26.139Z', 'ACRS: its own tone-out');
  const x1 = await cx.next();
  assert.equal(x1.toneOutAt, '2026-11-29T19:13:20Z', 'no code of its own: INITIAL TONEOUT');
  await assert.rejects(cv.next(300), /timeout/, 'AVFD not toned out yet');

  // AVFD toned out about three minutes later: its own, later start time.
  const second = structuredClone(first);
  second.hash = 'tone-1b';
  second.comments.push({ message: 'AVFD toned out.', createdAtISO: '2026-11-29T19:16:40.5123456Z' });
  await postIaR(second);
  const v2 = await cv.next();
  assert.equal(v2.alert, true);
  assert.equal(v2.toneOutAt, '2026-11-29T19:16:40.512Z');
  const a2 = await ca.next();
  assert.equal(a2.alert, false);
  assert.equal(a2.toneOutAt, '2026-11-29T19:13:26.139Z', 'ACRS keeps its start on updates');
  assert.equal((await cx.next()).toneOutAt, '2026-11-29T19:13:20Z');

  // No tone-out comments at all: the time the relay alerted the station,
  // kept on later updates.
  const bare = structuredClone(real);
  bare.details.id = 'tone-2';
  bare.hash = 'tone-2a';
  bare.comments = [{ message: 'CALLER ADVISES', createdAtISO: '2026-11-29T19:30:00Z' }];
  await postIaR(bare);
  const b1 = await cx.next();
  assert.equal(b1.toneOutAt, b1.receivedAt);
  await new Promise((r) => setTimeout(r, 20));
  const bare2 = structuredClone(bare);
  bare2.hash = 'tone-2b';
  bare2.comments.push({ message: 'UNIT ON SCENE', createdAtISO: '2026-11-29T19:35:00Z' });
  await postIaR(bare2);
  const b2 = await cx.next();
  assert.notEqual(b2.receivedAt, b1.receivedAt);
  assert.equal(b2.toneOutAt, b1.receivedAt, 'update keeps the first alert time');
  await Promise.all([ca.close(), cv.close(), cx.close()]);
});

test('state persists to disk', () => {
  ctx.storage.flush();
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'relay-state.json'), 'utf8'));
  assert.ok(saved['st:station-1']);
  assert.ok(saved['inc:1772038306'].alerted.includes('station-1'));
  assert.ok(saved.meta.seq >= 4);
});
