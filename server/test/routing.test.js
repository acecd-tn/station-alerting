import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeIncident, matchedUnits } from '../src/routing.js';

const stations = [
  { id: 's1', agencies: ['Anderson County Fire'], units: [] },
  { id: 's2', agencies: ['Clinton Fire'], units: ['Utility 1'] },
  { id: 'all', agencies: ['*'] },
];
const inc = (agency, units, extra = {}) => ({ agency, units: units.map((id) => ({ id })), closed: false, ...extra });

test('routes by agency, case and whitespace insensitive', () => {
  assert.deepEqual(routeIncident(stations, inc('anderson  county FIRE', ['E1']), null), { s1: 'alert', all: 'alert' });
});

test('a listed unit also routes the call to its station', () => {
  assert.deepEqual(routeIncident(stations, inc('Other Agency', ['utility 1']), null), { s2: 'alert', all: 'alert' });
});

test('already-alerted stations get updates; newly matched stations get alerts', () => {
  const prev = { alerted: ['s1', 'all'] };
  assert.deepEqual(routeIncident(stations, inc('Anderson County Fire', ['Utility 1']), prev), { s1: 'update', s2: 'alert', all: 'update' });
});

test('closed incidents never trigger a new alert', () => {
  assert.deepEqual(routeIncident(stations, inc('Clinton Fire', [], { closed: true }), null), {});
});

test('matched units: station units if listed, otherwise every unit on the call', () => {
  assert.deepEqual(matchedUnits(stations[1], inc('Clinton Fire', ['Engine 3', 'Utility 1'])), ['Utility 1']);
  assert.deepEqual(matchedUnits(stations[0], inc('Anderson County Fire', ['E1', 'R1'])), ['E1', 'R1']);
});

// Real-CAD style: no details.agency; agencies identified by toned-out codes.
const codeStations = [
  { id: 'acrs', codes: ['ACRS'] },
  { id: 'cvfd', codes: ['cvfd'] },
  { id: 'kcf', codes: ['KNOX COUNTY FIRE'] },
];
const real = (tonedOut, units = [], groupedUnits = {}) => ({ agency: '', units, groupedUnits, tonedOut, closed: false });

test('routes by toned-out agency code, case-insensitive', () => {
  assert.deepEqual(routeIncident(codeStations, real(['ACRS', 'KCFD']), null), { acrs: 'alert' });
  assert.deepEqual(routeIncident(codeStations, real(['CVFD']), null), { cvfd: 'alert' });
});

test('codes also match unit agency and groupedUnits keys', () => {
  assert.deepEqual(routeIncident(codeStations, real([], [{ id: 'E14', agency: 'Knox County Fire' }]), null), { kcf: 'alert' });
  assert.deepEqual(routeIncident(codeStations, real([], [{ id: 'X1', agency: '' }], { CVFD: ['X1'] }), null), { cvfd: 'alert' });
});

test('a later update adding a second "toned out" alerts that station; the first gets a silent update', () => {
  const first = routeIncident(codeStations, real(['ACRS']), null);
  assert.deepEqual(first, { acrs: 'alert' });
  const prev = { alerted: Object.keys(first) };
  assert.deepEqual(routeIncident(codeStations, real(['ACRS', 'CVFD']), prev), { acrs: 'update', cvfd: 'alert' });
});

test('matched units for a code station are the units of that agency', () => {
  const units = [{ id: 'E14', agency: 'KNOX COUNTY FIRE' }, { id: 'M22', agency: 'ACRS' }, { id: 'B7', agency: '' }];
  assert.deepEqual(matchedUnits(codeStations[0], real(['ACRS'], units)), ['M22']);
  assert.deepEqual(matchedUnits(codeStations[1], real(['CVFD'], units, { CVFD: ['B7'] })), ['B7']);
  // toned out but none of its units listed: every unit is shown
  assert.deepEqual(matchedUnits(codeStations[1], real(['CVFD'], units)), ['E14', 'M22', 'B7']);
  assert.deepEqual(matchedUnits(codeStations[1], real(['ACRS'], units)), []);
});

test('station tone-out time: own code first, else INITIAL TONEOUT, else null', async () => {
  const { stationToneOutAt } = await import('../src/routing.js');
  const inc = { tonedOutAt: { ACRS: '2026-11-29T19:13:26.139Z', AVFD: '2026-11-29T19:16:40Z', KCFD: '2026-11-29T19:13:18.784Z' }, initialToneoutAt: '2026-11-29T19:13:20Z' };
  assert.equal(stationToneOutAt({ codes: ['acrs'] }, inc), '2026-11-29T19:13:26.139Z');
  assert.equal(stationToneOutAt({ codes: ['AVFD'] }, inc), '2026-11-29T19:16:40Z');
  assert.equal(stationToneOutAt({ codes: ['AVFD', 'KCFD'] }, inc), '2026-11-29T19:13:18.784Z', 'earliest of its codes');
  assert.equal(stationToneOutAt({ codes: ['CVFD'] }, inc), '2026-11-29T19:13:20Z', 'not toned out: INITIAL TONEOUT');
  assert.equal(stationToneOutAt({ agencies: ['*'] }, inc), '2026-11-29T19:13:20Z');
  assert.equal(stationToneOutAt({ agencies: ['*'] }, { tonedOutAt: {}, initialToneoutAt: null }), null);
});
