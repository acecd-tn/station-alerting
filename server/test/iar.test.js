import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeIncident, normalizeTime, pickTime, cleanPriority, extractTonedOut } from '../src/iar.js';

const sample = JSON.parse(fs.readFileSync(new URL('../../samples/iar-test.json', import.meta.url)));
const real = JSON.parse(fs.readFileSync(new URL('../../samples/iar-real.json', import.meta.url)));

test('parses the IamResponding sample payload', () => {
  const inc = normalizeIncident(sample);
  assert.equal(inc.id, '1772038306');
  assert.equal(inc.type, 'Test');
  assert.equal(inc.priority, '1');
  assert.equal(inc.address, '4523 NY-30 12983 SARANAC LAKE NY');
  assert.equal(inc.lat, 44.3039);
  assert.equal(inc.lon, -74.359);
  assert.equal(inc.agency, 'Integration Test Agency');
  assert.equal(inc.closed, false);
  assert.deepEqual(inc.units.map((u) => u.id), ['Utility 1']);
  assert.equal(inc.units[0].status, 'dispatched');
  assert.match(inc.comments[0].message, /TEST EVENT/);
  assert.deepEqual(inc.callers, [{ name: 'Test Caller', phone: '555-555-5555' }]);
  assert.equal(inc.hash, 'NIMEPIioxUcV7mwkEaOHxsLfdakE/IKYFhm0/Twe6mY=');
  // ISO field preferred over the plain one; no zone -> UTC; fraction trimmed.
  assert.equal(inc.createdAt, '2026-02-25T16:51:46.944Z');
  // No dispatchedAtISO in this sample: the plain value (with its offset) is used, fraction trimmed.
  assert.equal(inc.dispatchedAt, '2026-02-25T11:52:02.135-05:00');
  assert.equal(inc.updatedAt, '2026-02-25T16:52:17.321Z');
  assert.equal(Date.parse(inc.dispatchedAt), Date.parse('2026-02-25T11:52:02.135-05:00'));
  assert.equal(inc.units[0].at, '2026-02-25T16:52:02.135Z');
  assert.equal(inc.comments[0].at, '2026-02-25T16:52:17.321Z');
  assert.deepEqual(inc.tonedOut, []);
});

test('falls back to plainText when structured fields are missing', () => {
  const inc = normalizeIncident({ plainText: sample.plainText });
  assert.equal(inc.id, '1772038306');
  assert.equal(inc.type, 'test');
  assert.equal(inc.address, '4523 NY-30 12983 SARANAC LAKE NY');
  assert.equal(inc.priority, '1');
  assert.deepEqual(inc.units.map((u) => u.id), ['Utility 1']);
});

test('uses the coordinates string when lat/lon are absent; ignores 0,0', () => {
  assert.deepEqual(
    (({ lat, lon }) => ({ lat, lon }))(normalizeIncident({ headers: { coordinates: '36.1, -84.2' } })),
    { lat: 36.1, lon: -84.2 },
  );
  const z = normalizeIncident({ headers: { latitude: 0, longitude: 0 } });
  assert.equal(z.lat, null);
});

test('tolerates missing and odd fields', () => {
  const inc = normalizeIncident({ units: [null, { id: '' }, { id: 'E1' }], comments: 'x', details: null });
  assert.deepEqual(inc.units.map((u) => u.id), ['E1']);
  assert.equal(inc.type, 'Unknown');
  assert.equal(inc.id, null);
  assert.throws(() => normalizeIncident(null));
  assert.throws(() => normalizeIncident([1]));
});

test('detects closed incidents', () => {
  assert.equal(normalizeIncident({ details: { closed: true } }).closed, true);
  assert.equal(normalizeIncident({ details: { status: 'Closed' } }).closed, true);
});

test('parses the real CAD payload', () => {
  const inc = normalizeIncident(real);
  assert.equal(inc.id, '2026055872');
  assert.equal(inc.type, 'FIRE -- STRUCTURE');
  assert.equal(inc.subtype, 'STRUCTURE FIRE -- RESIDENTIAL');
  assert.equal(inc.priority, 'PRIORITY 2');
  assert.equal(inc.address, '4417 MAPLE RIDGE RD, CORRYTON, TN 37721');
  assert.equal(inc.locationName, 'MAPLE RIDGE BAPTIST CHURCH');
  assert.equal(inc.crossStreet, 'EMORY RD / TAZEWELL PIKE');
  assert.equal(inc.lat, 36.147823);
  assert.equal(inc.agency, '');
  assert.deepEqual(inc.units, [
    { id: 'E14', agency: 'KNOX COUNTY FIRE', status: 'ENROUTE', at: '2026-11-29T19:13:18.662Z' },
    { id: 'M22', agency: 'ACRS', status: 'DISPATCHED', at: '2026-11-29T19:13:18.662Z' },
  ]);
  assert.deepEqual(inc.groupedUnits, { 'KNOX COUNTY FIRE': ['E14'], ACRS: ['M22'] });
  assert.deepEqual(inc.tonedOut, ['ACRS', 'KCFD']);
  assert.equal(inc.createdAt, '2026-11-29T19:12:05.204Z');
  assert.equal(inc.dispatchedAt, '2026-11-29T19:13:18.662Z');
  assert.equal(inc.updatedAt, '2026-11-29T19:13:26.139Z');
  assert.equal(inc.comments[0].at, '2026-11-29T19:13:26.139Z');
  assert.equal(inc.comments[3].at, '2026-11-29T19:13:18.784Z');
  for (const t of [inc.createdAt, inc.dispatchedAt, inc.updatedAt, ...inc.comments.map((c) => c.at)]) assert.ok(Number.isFinite(Date.parse(t)), t);
});

test('timestamps: ISO without Z is UTC, 7-digit fractions trimmed, plain fallback stays local', () => {
  assert.equal(normalizeTime('2026-02-25T16:52:17.321383', true), '2026-02-25T16:52:17.321Z');
  assert.equal(normalizeTime('2026-11-29T19:13:26.1390472Z', true), '2026-11-29T19:13:26.139Z');
  assert.equal(normalizeTime('2026-11-29T19:13:24', true), '2026-11-29T19:13:24Z');
  assert.equal(normalizeTime('2026-11-29T14:13:24.5-05:00', true), '2026-11-29T14:13:24.5-05:00');
  assert.equal(normalizeTime('2026-11-29T14:13:24+0530', true), '2026-11-29T14:13:24+0530');
  assert.equal(normalizeTime('2026-11-29 14:12:05', false), '2026-11-29T14:12:05');
  assert.equal(normalizeTime('', true), null);
  assert.equal(pickTime({ createdAt: '2026-11-29 14:12:05', createdAtISO: '2026-11-29T19:12:05.2041Z' }, 'createdAt'), '2026-11-29T19:12:05.204Z');
  assert.equal(pickTime({ createdAt: '2026-11-29 14:12:05' }, 'createdAt'), '2026-11-29T14:12:05');
  assert.equal(pickTime({ createdAt: '2026-11-29 14:12:05', createdAtISO: '' }, 'createdAt'), '2026-11-29T14:12:05');
});

test('priority kept exactly as the CAD sends it', () => {
  assert.equal(cleanPriority('PRIORITY 2'), 'PRIORITY 2');
  assert.equal(cleanPriority(' PRIORITY   1 '), 'PRIORITY 1');
  assert.equal(cleanPriority('1'), '1');
  assert.equal(cleanPriority('HIGH'), 'HIGH');
  assert.equal(cleanPriority(undefined), '');
});

test('units accept unitId or id', () => {
  const inc = normalizeIncident({ units: [{ unitId: 'M22', agency: 'ACRS' }, { id: 'E1' }, { unitId: '', id: 'R3' }] });
  assert.deepEqual(inc.units.map((u) => [u.id, u.agency]), [['M22', 'ACRS'], ['E1', ''], ['R3', '']]);
});

test('toned-out agency codes from comments', () => {
  const c = (...m) => m.map((message) => ({ message }));
  assert.deepEqual(extractTonedOut(c('ACRS toned out.', 'KCFD toned out. [TLHARRIS]', 'CVFD Toned Out', 'acrs TONED OUT again')), ['ACRS', 'KCFD', 'CVFD']);
  assert.deepEqual(extractTonedOut(c('INITIAL TONEOUT 14:13:18', 'CALLER ADVISES SMOKE', 'TONED OUT', 'X toned out')), []);
  assert.deepEqual(extractTonedOut(c('E14 toned  out; M22 toned out')), ['E14', 'M22']);
});

test('tone-out times per agency code and the INITIAL TONEOUT comment (UTC)', () => {
  const inc = normalizeIncident(real);
  assert.deepEqual(inc.tonedOutAt, { ACRS: '2026-11-29T19:13:26.139Z', KCFD: '2026-11-29T19:13:18.784Z' });
  assert.equal(inc.initialToneoutAt, '2026-11-29T19:13:26.139Z');

  const c = (message, createdAtISO) => ({ message, createdAtISO });
  const t = normalizeIncident({
    comments: [
      c('AVFD toned out.', '2026-11-29T19:20:00.5Z'),
      c('AVFD TONED OUT [RETONE]', '2026-11-29T19:18:00Z'), // earliest wins
      c('Initial Tone-Out 14:13', '2026-11-29T19:13:00.1234567'), // no Z -> UTC, trimmed
      c('ACRS toned out.'), // no time: ignored for times, still a code
    ],
  });
  assert.deepEqual(t.tonedOutAt, { AVFD: '2026-11-29T19:18:00Z' });
  assert.deepEqual(t.tonedOut, ['AVFD', 'ACRS']);
  assert.equal(t.initialToneoutAt, '2026-11-29T19:13:00.123Z');
  assert.equal(normalizeIncident({ comments: [c('CALLER ADVISES', '2026-11-29T19:13:00Z')] }).initialToneoutAt, null);
});
