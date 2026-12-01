// Build the text that is read aloud for a dispatch.

// Street abbreviations, applied to the address only.
const ADDRESS_WORDS = {
  RD: 'Road',
  ST: 'Street',
  AVE: 'Avenue',
  AV: 'Avenue',
  DR: 'Drive',
  LN: 'Lane',
  CT: 'Court',
  CIR: 'Circle',
  BLVD: 'Boulevard',
  HWY: 'Highway',
  PKWY: 'Parkway',
  PK: 'Pike',
  PL: 'Place',
  TRL: 'Trail',
  TER: 'Terrace',
  N: 'North',
  S: 'South',
  E: 'East',
  W: 'West',
  NE: 'Northeast',
  NW: 'Northwest',
  SE: 'Southeast',
  SW: 'Southwest',
  APT: 'Apartment',
  STE: 'Suite',
  BLDG: 'Building',
  RM: 'Room',
  FL: 'Floor',
  CO: 'County',
};

// Abbreviations in the call type / nature.
const TYPE_WORDS = {
  MVA: 'Motor vehicle accident',
  MVC: 'Motor vehicle crash',
  EMS: 'E M S',
  CO: 'C O',
  FACP: 'Fire alarm',
  AFA: 'Automatic fire alarm',
  SOB: 'Shortness of breath',
  LZ: 'Landing zone',
};

const STATE_CODES = new Set(
  'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC'.split(' '),
);

function expandWords(text, words) {
  return text.replace(/\b[A-Za-z]+\b/g, (w) => {
    const hit = words[w.toUpperCase()];
    return hit !== undefined ? hit : w;
  });
}

const isZip = (t) => /^\d{5}(-\d{4})?$/.test(t);
const isState = (t) => STATE_CODES.has(t.toUpperCase());

// "4417 MAPLE RIDGE RD, CORRYTON, TN 37721" -> "4417 MAPLE RIDGE RD, CORRYTON"
function dropStateZipCommas(a) {
  const parts = a.split(',').map((p) => p.trim()).filter(Boolean);
  while (parts.length > 1) {
    const words = parts[parts.length - 1].split(/\s+/);
    while (words.length && (isZip(words[words.length - 1]) || isState(words[words.length - 1]))) words.pop();
    if (words.length) {
      parts[parts.length - 1] = words.join(' ');
      break;
    }
    parts.pop();
  }
  return parts.join(', ');
}

// "4523 NY-30 12983 SARANAC LAKE NY"         -> "4 5 2 3 N Y 30, SARANAC LAKE"
// "4417 MAPLE RIDGE RD, CORRYTON, TN 37721"  -> "4 4 1 7 MAPLE RIDGE Road, CORRYTON"
export function speakableAddress(address, opts = {}, words = ADDRESS_WORDS) {
  let a = String(address || '').trim();
  if (!a) return '';
  if (a.includes(',')) return finishAddress(dropStateZipCommas(a), opts, words);
  const parts = a.split(/\s+/);
  // Drop a trailing state code and any 5-digit ZIP code.
  if (parts.length > 2 && STATE_CODES.has(parts[parts.length - 1].toUpperCase())) parts.pop();
  const zipIdx = parts.findIndex((p, i) => i > 0 && /^\d{5}(-\d{4})?$/.test(p));
  if (zipIdx > 0) {
    const street = parts.slice(0, zipIdx).join(' ');
    const city = parts.slice(zipIdx + 1).join(' ');
    a = city ? `${street}, ${city}` : street;
  } else {
    a = parts.join(' ');
  }
  return finishAddress(a, opts, words);
}

// CAD's unit box is appended after "#": read it after a pause, never "hash".
//   "CLINTON HWY #PUMP 16" -> "CLINTON HWY, PUMP 16"
//   "MAIN ST #4B"          -> "MAIN ST, number 4B"
//   "MAIN ST #APT 4"       -> "MAIN ST, APT 4" (then APT -> Apartment)
export function speakableUnitBox(s) {
  return String(s || '')
    .replace(/\s*#+\s*(?=\d)/g, ', number ')
    .replace(/\s*#+\s*/g, ', ')
    .replace(/,\s*,/g, ',')
    .replace(/^,\s*/, '')
    .replace(/,\s*$/, '')
    .trim();
}

function finishAddress(a, opts, words) {
  a = expandWords(speakableUnitBox(a), words);
  // Read the house number digit by digit: "4523" -> "4 5 2 3".
  if (opts.spellHouseNumber !== false) {
    a = a.replace(/^(\d{2,6})\b/, (n) => n.split('').join(' '));
  }
  // Highway designators read better spelled out: "NY-30" -> "N Y 30".
  a = a.replace(/\b([A-Z]{2})-(\d+)\b/g, (_, st, n) => `${st.split('').join(' ')} ${n}`);
  return a;
}

// "FIRE -- STRUCTURE"            -> "FIRE, STRUCTURE"          (not "dash dash")
// "(EMS) SICK/UNKNOWN MEDICAL"   -> "(E M S) SICK, UNKNOWN MEDICAL" (not "slash")
const speakableType = (t, words) =>
  expandWords(
    String(t || '')
      .replace(/\s*-{2,}\s*/g, ', ')
      .replace(/\s*[\/\\]+\s*/g, ', '),
    words,
  );

// "EMORY RD / TAZEWELL PIKE" -> "EMORY Road and TAZEWELL PIKE"
const speakableCross = (x, words) =>
  expandWords(String(x || '').trim(), words).replace(/\s*(\/|&|\bAND\b)\s*/gi, ' and ').replace(/^ and | and $/g, '');

// Unit IDs read as names, for speech only (the display shows the real ID).
//   unitNames: exact ID -> spoken name, checked first   { "M22": "Medic twenty-two" }
//   unitWords: prefix -> word, for IDs shaped letters+number, longest prefix
//              first, and the rest must be the number  { "E": "Engine", "BR": "Brush" }
// Case-insensitive; IDs that match neither are spoken unchanged.
// speech.unitNumberStyle "pairs": 3-4 digit unit numbers read like radio
// call signs. 780 -> "7 80", 105 -> "1 oh 5", 700 -> "7 hundred",
// 1205 -> "12 oh 5", 1200 -> "12 hundred". Other lengths unchanged.
export function pairUnitNumber(n) {
  const s = String(n);
  if (!/^\d{3,4}$/.test(s)) return s;
  const head = s.slice(0, s.length - 2);
  const tail = s.slice(-2);
  const lead = head.length === 2 && head[0] === '0' ? `oh ${head[1]}` : String(Number(head));
  if (tail === '00') return `${lead} hundred`;
  if (tail[0] === '0') return `${lead} oh ${tail[1]}`;
  return `${lead} ${tail}`;
}

export function speakableUnit(id, cfg = {}) {
  const raw = String(id || '').trim();
  const key = raw.toUpperCase();
  for (const [name, spoken] of Object.entries(cfg.unitNames || {})) {
    if (String(name).trim().toUpperCase() === key && String(spoken).trim()) return String(spoken).trim();
  }
  if (!/^[A-Z]+[\s-]?\d+$/.test(key)) return raw;
  const pairs = cfg.unitNumberStyle === 'pairs';
  const num = (d) => (pairs ? pairUnitNumber(d) : d);
  const prefixes = Object.entries(cfg.unitWords || {})
    .map(([p, w]) => [String(p).trim().toUpperCase(), String(w).trim()])
    .filter(([p, w]) => /^[A-Z]+$/.test(p) && w)
    .sort((a, b) => b[0].length - a[0].length);
  for (const [prefix, word] of prefixes) {
    if (!key.startsWith(prefix)) continue;
    const m = /^[\s-]?(\d+)$/.exec(key.slice(prefix.length));
    if (m) return `${word} ${num(m[1])}`;
  }
  if (pairs) {
    const m = /^([A-Z]+)[\s-]?(\d+)$/.exec(key);
    if (m[2].length >= 3) return `${m[1]} ${pairUnitNumber(m[2])}`;
  }
  return raw;
}

export function buildSpeech(msg, cfg = {}) {
  const inc = msg.incident;
  const addressWords = { ...ADDRESS_WORDS, ...(cfg.addressWords || {}) };
  const typeWords = { ...TYPE_WORDS, ...(cfg.typeWords || {}) };
  const units = (msg.matchedUnits && msg.matchedUnits.length ? msg.matchedUnits : inc.units.map((u) => u.id))
    .map((id) => speakableUnit(id, cfg))
    .join(', ');
  const pieces = [];
  if (msg.kind === 'test') {
    pieces.push('This is a test of the station alerting system. This is only a test.');
  } else {
    if (units) pieces.push(`${units}.`);
    pieces.push(`${speakableType(inc.type || 'Unknown call type', typeWords)}.`);
    if (cfg.includeSubtype && inc.subtype) pieces.push(`${speakableType(inc.subtype, typeWords)}.`);
    if (cfg.includeLocationName !== false && inc.locationName) pieces.push(`${expandWords(speakableUnitBox(inc.locationName), addressWords)}.`);
    const addr = speakableAddress(inc.address, cfg, addressWords);
    if (addr) pieces.push(`${addr}.`);
    const cross = cfg.includeCrossStreet !== false ? speakableCross(inc.crossStreet, addressWords) : '';
    if (cross) pieces.push(`Cross streets ${cross}.`);
    // Spoken as sent: "PRIORITY 1" -> "Priority 1."; a bare "1" -> "1."
    if (cfg.includePriority !== false && inc.priority) pieces.push(`${String(inc.priority).replace(/^priority\b/i, 'Priority')}.`);
    if (cfg.includeFirstComment && inc.comments[0]) pieces.push(inc.comments[0].message);
  }
  return pieces.join(' ');
}
