import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSpeech, speakableAddress } from '../src/speech.js';

const incident = { type: 'MVA', priority: '1', address: '4523 NY-30 12983 SARANAC LAKE NY', units: [{ id: 'Utility 1' }], comments: [] };

test('address: drops ZIP and state, spells house number and route', () => {
  assert.equal(speakableAddress('4523 NY-30 12983 SARANAC LAKE NY'), '4 5 2 3 N Y 30, SARANAC LAKE');
  assert.equal(speakableAddress('120 N MAIN ST'), '1 2 0 North MAIN Street');
  assert.equal(speakableAddress('120 MAIN ST', { spellHouseNumber: false }), '120 MAIN Street');
});

test('dispatch text: units, expanded type, address, priority', () => {
  assert.equal(
    buildSpeech({ incident, matchedUnits: ['Utility 1'] }),
    'Utility 1. Motor vehicle accident. 4 5 2 3 N Y 30, SARANAC LAKE. Priority 1.',
  );
  assert.match(buildSpeech({ kind: 'test', incident }), /test of the station alerting system/);
  assert.match(buildSpeech({ incident: { ...incident, type: 'STRUC' } }, { typeWords: { STRUC: 'Structure fire' } }), /Structure fire\./);
});
