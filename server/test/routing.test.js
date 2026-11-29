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
