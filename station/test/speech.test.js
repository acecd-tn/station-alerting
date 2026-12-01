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
  type: 'FIRE -- STRUCTURE', subtype: 'STRUCTURE FIRE -- RESIDENTIAL', priority: 'PRIORITY 2',
  address: '4417 MAPLE RIDGE RD, CORRYTON, TN 37721', locationName: 'MAPLE RIDGE BAPTIST CHURCH',
  crossStreet: 'EMORY RD / TAZEWELL PIKE', units: [{ id: 'E14' }, { id: 'M22' }], comments: [],
};

test('real payload speech: location name and cross street on by default, priority value only, no "dash dash"', () => {
  assert.equal(
    buildSpeech({ incident: realIncident, matchedUnits: ['M22'] }),
    'M22. FIRE, STRUCTURE. MAPLE RIDGE BAPTIST CHURCH. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. Cross streets EMORY Road and TAZEWELL PIKE. Priority 2.',
  );
  // either can be turned off
  assert.equal(
    buildSpeech({ incident: realIncident, matchedUnits: ['M22'] }, { includeCrossStreet: false, includeLocationName: false }),
    'M22. FIRE, STRUCTURE. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. Priority 2.',
  );
  // nothing is said when the call has no cross street or location name
  assert.equal(
    buildSpeech({ incident: { ...realIncident, crossStreet: '', locationName: '' }, matchedUnits: ['M22'] }),
    'M22. FIRE, STRUCTURE. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. Priority 2.',
  );
});

test('speech options: cross street and subtype on, location name off', () => {
  assert.equal(
    buildSpeech({ incident: realIncident, matchedUnits: ['M22'] }, { includeCrossStreet: true, includeSubtype: true, includeLocationName: false }),
    'M22. FIRE, STRUCTURE. STRUCTURE FIRE, RESIDENTIAL. 4 4 1 7 MAPLE RIDGE Road, CORRYTON. Cross streets EMORY Road and TAZEWELL PIKE. Priority 2.',
  );
});

test('priority spoken as the CAD sends it', () => {
  const say = (priority) => buildSpeech({ incident: { ...realIncident, priority }, matchedUnits: ['M22'] }, { includeCrossStreet: false, includeLocationName: false });
  assert.match(say('PRIORITY 1'), / Priority 1\.$/);
  assert.match(say('1'), / 1\.$/);
  assert.doesNotMatch(say('PRIORITY 1'), /Priority Priority|PRIORITY/);
});

test('slashes in the call type are a pause, not "slash"', () => {
  const say = (type, subtype = '') => buildSpeech({ incident: { ...realIncident, type, subtype, priority: '' }, matchedUnits: ['M22'] }, { includeCrossStreet: false, includeLocationName: false, includeSubtype: true });
  assert.equal(say('(EMS) SICK/UNKNOWN MEDICAL'), 'M22. (E M S) SICK, UNKNOWN MEDICAL. 4 4 1 7 MAPLE RIDGE Road, CORRYTON.');
  assert.equal(say('FALL / INJURY', 'LIFT ASSIST\\NON-INJURY'), 'M22. FALL, INJURY. LIFT ASSIST, NON-INJURY. 4 4 1 7 MAPLE RIDGE Road, CORRYTON.');
  assert.doesNotMatch(say('(EMS) SICK/UNKNOWN MEDICAL'), /\//);
});

test('unit IDs read as names: unitWords prefixes, unitNames exact IDs', async () => {
  const { speakableUnit } = await import('../src/speech.js');
  const cfg = {
    unitWords: { E: 'Engine', m: 'Medic', B: 'Battalion', BR: 'Brush', R: 'Rescue' },
    unitNames: { r1: 'Rescue One', M22: 'Medic twenty-two' },
  };
  assert.equal(speakableUnit('E14', cfg), 'Engine 14');
  assert.equal(speakableUnit('e14', cfg), 'Engine 14', 'case-insensitive ID');
  assert.equal(speakableUnit('M7', cfg), 'Medic 7', 'case-insensitive prefix key');
  assert.equal(speakableUnit('BR3', cfg), 'Brush 3', 'longest prefix first');
  assert.equal(speakableUnit('B2', cfg), 'Battalion 2');
  assert.equal(speakableUnit('E-14', cfg), 'Engine 14');
  assert.equal(speakableUnit('M22', cfg), 'Medic twenty-two', 'unitNames wins over unitWords');
  assert.equal(speakableUnit('R1', cfg), 'Rescue One', 'unitNames is case-insensitive');
  assert.equal(speakableUnit('R2', cfg), 'Rescue 2');
  // unchanged when nothing matches or the ID is not letters+number
  assert.equal(speakableUnit('BX3', cfg), 'BX3', 'B + "X3" is not a number');
  assert.equal(speakableUnit('Q5', cfg), 'Q5');
  assert.equal(speakableUnit('E14A', cfg), 'E14A');
  assert.equal(speakableUnit('Utility 1', cfg), 'Utility 1');
  assert.equal(speakableUnit('14', cfg), '14');
  assert.equal(speakableUnit('E14', {}), 'E14', 'off by default');
});

test('unit names are used in the spoken alert only; the incident is not changed', () => {
  const msg = { incident: { ...realIncident, units: [{ id: 'E14' }, { id: 'M22' }, { id: 'BR3' }] }, matchedUnits: ['M22', 'BR3'] };
  const cfg = { unitWords: { E: 'Engine', M: 'Medic', BR: 'Brush', B: 'Battalion' }, includeLocationName: false, includeCrossStreet: false };
  assert.match(buildSpeech(msg, cfg), /^Medic 22, Brush 3\. FIRE, STRUCTURE\./);
  assert.deepEqual(msg.matchedUnits, ['M22', 'BR3']);
  assert.deepEqual(msg.incident.units.map((u) => u.id), ['E14', 'M22', 'BR3']);
  // all units when the station has no matched units
  assert.match(buildSpeech({ incident: msg.incident }, cfg), /^Engine 14, Medic 22, Brush 3\./);
  assert.match(buildSpeech({ incident: msg.incident }, { includeLocationName: false }), /^E14, M22, BR3\./);
});

test('address unit box after "#": read after a pause, never "hash"', () => {
  const a = (x) => speakableAddress(x);
  assert.equal(a('2340 CLINTON HWY #PUMP 16, POWELL, TN 37849'), '2 3 4 0 CLINTON Highway, PUMP 16, POWELL');
  assert.equal(a('120 MAIN ST #4B, CLINTON, TN 37716'), '1 2 0 MAIN Street, number 4B, CLINTON');
  assert.equal(a('120 MAIN ST # 4, CLINTON, TN'), '1 2 0 MAIN Street, number 4, CLINTON');
  assert.equal(a('120 MAIN ST #APT 4, CLINTON, TN'), '1 2 0 MAIN Street, Apartment 4, CLINTON');
  assert.equal(a('500 OAK RIDGE PIKE #STE 200, OAK RIDGE, TN 37830'), '5 0 0 OAK RIDGE PIKE, Suite 200, OAK RIDGE');
  assert.equal(a('9 N MAIN ST #LOBBY, CLINTON, TN'), '9 North MAIN Street, LOBBY, CLINTON');
  assert.equal(a('77 ELM ST#BLDG C RM 12, NORRIS, TN'), '7 7 ELM Street, Building C Room 12, NORRIS');
  assert.equal(a('77 ELM ST #, NORRIS, TN'), '7 7 ELM Street, NORRIS', 'empty unit box');
  assert.equal(a('100 MAIN ST #4 37716 CLINTON TN'), '1 0 0 MAIN Street, number 4, CLINTON', 'no commas');
  for (const x of ['2340 CLINTON HWY #PUMP 16, POWELL, TN 37849', '1 MAIN ST ##3']) assert.doesNotMatch(a(x), /#|hash/i);
});

test('unit box in the location name and full spoken alert', () => {
  const msg = { incident: { ...realIncident, address: '2340 CLINTON HWY #PUMP 16, POWELL, TN 37849', locationName: 'PILOT TRAVEL CENTER #1234', crossStreet: '' }, matchedUnits: ['M22'] };
  assert.equal(buildSpeech(msg), 'M22. FIRE, STRUCTURE. PILOT TRAVEL CENTER, number 1234. 2 3 4 0 CLINTON Highway, PUMP 16, POWELL. Priority 2.');
});

test('unitNumberStyle "pairs": 3-4 digit unit numbers read in pairs', async () => {
  const { speakableUnit, pairUnitNumber } = await import('../src/speech.js');
  const words = { R: 'Rescue', M: 'Medic', E: 'Engine' };
  const pairs = { unitWords: words, unitNumberStyle: 'pairs' };
  assert.equal(speakableUnit('R780', pairs), 'Rescue 7 80');
  assert.equal(speakableUnit('M105', pairs), 'Medic 1 oh 5');
  assert.equal(speakableUnit('E1205', pairs), 'Engine 12 oh 5');
  assert.equal(speakableUnit('E700', pairs), 'Engine 7 hundred');
  assert.equal(speakableUnit('E1200', pairs), 'Engine 12 hundred');
  assert.equal(speakableUnit('e-780', pairs), 'Engine 7 80');
  // 1-2 digits unchanged
  assert.equal(speakableUnit('E14', pairs), 'Engine 14');
  assert.equal(speakableUnit('M7', pairs), 'Medic 7');
  // without a unitWords prefix the letters are kept, the number still paired
  assert.equal(speakableUnit('Q780', pairs), 'Q 7 80');
  assert.equal(speakableUnit('Q78', pairs), 'Q78');
  // unitNames still wins
  assert.equal(speakableUnit('M105', { ...pairs, unitNames: { m105: 'Medic one-oh-five' } }), 'Medic one-oh-five');
  // default "whole" unchanged
  assert.equal(speakableUnit('R780', { unitWords: words }), 'Rescue 780');
  assert.equal(speakableUnit('R780', { unitWords: words, unitNumberStyle: 'whole' }), 'Rescue 780');
  assert.equal(speakableUnit('M105', {}), 'M105');
  // the number rule itself
  assert.deepEqual(['780', '105', '700', '1205', '1200', '1234', '1000', '0780', '14', '12345'].map(pairUnitNumber),
    ['7 80', '1 oh 5', '7 hundred', '12 oh 5', '12 hundred', '12 34', '10 hundred', 'oh 7 80', '14', '12345']);
});

test('pairs applies to speech only; units and display IDs unchanged', () => {
  const msg = { incident: { ...realIncident, units: [{ id: 'R780' }, { id: 'M105' }] }, matchedUnits: ['R780', 'M105'] };
  const cfg = { unitWords: { R: 'Rescue', M: 'Medic' }, unitNumberStyle: 'pairs', includeLocationName: false, includeCrossStreet: false };
  assert.match(buildSpeech(msg, cfg), /^Rescue 7 80, Medic 1 oh 5\. FIRE, STRUCTURE\./);
  assert.deepEqual(msg.matchedUnits, ['R780', 'M105']);
  assert.deepEqual(msg.incident.units.map((u) => u.id), ['R780', 'M105']);
});
