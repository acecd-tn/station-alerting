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
    'Utility 1. Motor vehicle accident. 4 5 2 3 N Y 30, SARANAC LAKE. 1.',
  );
  assert.match(buildSpeech({ kind: 'test', incident }), /test of the station alerting system/);
  assert.match(buildSpeech({ incident: { ...incident, type: 'STRUC' } }, { typeWords: { STRUC: 'Structure fire' } }), /Structure fire\./);
});

test('address with commas: state and ZIP dropped', () => {
  const a = (x) => speakableAddress(x).toLowerCase();
  assert.equal(a('4417 MAPLE RIDGE RD, CORRYTON, TN 37721'), '4 4 1 7 maple ridge road, corryton');
  assert.equal(a('4417 MAPLE RIDGE RD, CORRYTON TN 37721'), '4 4 1 7 maple ridge road, corryton');
  assert.equal(a('4417 MAPLE RIDGE RD, CORRYTON, TN'), '4 4 1 7 maple ridge road, corryton');
  assert.equal(a('4417 MAPLE RIDGE RD, TN 37721'), '4 4 1 7 maple ridge road');
  assert.equal(a('120 N MAIN ST, APT 4, CLINTON, TN 37716-1234'), '1 2 0 north main street, apartment 4, clinton');
  assert.doesNotMatch(a('4417 MAPLE RIDGE RD, CORRYTON, TN 37721'), /\bt n\b|tn|37721/);
});

const realIncident = {
  type: 'FIRE -- STRUCTURE', subtype: 'STRUCTURE FIRE -- RESIDENTIAL', priority: '2',
  address: '4417 MAPLE RIDGE RD, CORRYTON, TN 37721', locationName: 'MAPLE RIDGE BAPTIST CHURCH',
  crossStreet: 'EMORY RD / TAZEWELL PIKE', units: [{ id: 'E14' }, { id: 'M22' }], comments: [],
};

test('real payload speech: location name and cross street on by default, priority value only, no "dash dash"', () => {
  assert.equal(
    buildSpeech({ incident: realIncident, matchedUnits: ['M22'] }),
    'M22. FIRE, STRUCTURE. MAPLE RIDGE BAPTIST CHURCH. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. Cross streets EMORY Road and TAZEWELL PIKE. 2.',
  );
  // either can be turned off
  assert.equal(
    buildSpeech({ incident: realIncident, matchedUnits: ['M22'] }, { includeCrossStreet: false, includeLocationName: false }),
    'M22. FIRE, STRUCTURE. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. 2.',
  );
  // nothing is said when the call has no cross street or location name
  assert.equal(
    buildSpeech({ incident: { ...realIncident, crossStreet: '', locationName: '' }, matchedUnits: ['M22'] }),
    'M22. FIRE, STRUCTURE. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. 2.',
  );
});

test('speech options: cross street and subtype on, location name off', () => {
  assert.equal(
    buildSpeech({ incident: realIncident, matchedUnits: ['M22'] }, { includeCrossStreet: true, includeSubtype: true, includeLocationName: false }),
    'M22. FIRE, STRUCTURE. STRUCTURE FIRE, RESIDENTIAL. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. Cross streets EMORY Road and TAZEWELL PIKE. 2.',
  );
  assert.doesNotMatch(buildSpeech({ incident: { ...realIncident, priority: '2' } }), /priority/i);
});
