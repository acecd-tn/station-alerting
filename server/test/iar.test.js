import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeIncident } from '../src/iar.js';

const sample = JSON.parse(fs.readFileSync(new URL('../../samples/iar-test.json', import.meta.url)));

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
  assert.equal(inc.dispatchedAt, '2026-02-25T11:52:02.135074-05:00');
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
