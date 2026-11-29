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

// "4523 NY-30 12983 SARANAC LAKE NY" -> "4523 NY-30, SARANAC LAKE"
export function speakableAddress(address, opts = {}, words = ADDRESS_WORDS) {
  let a = String(address || '').trim();
  if (!a) return '';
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
  a = expandWords(a, words);
  // Read the house number digit by digit: "4523" -> "4 5 2 3".
  if (opts.spellHouseNumber !== false) {
    a = a.replace(/^(\d{2,6})\b/, (n) => n.split('').join(' '));
  }
  // Highway designators read better spelled out: "NY-30" -> "N Y 30".
  a = a.replace(/\b([A-Z]{2})-(\d+)\b/g, (_, st, n) => `${st.split('').join(' ')} ${n}`);
  return a;
}

export function buildSpeech(msg, cfg = {}) {
  const inc = msg.incident;
  const addressWords = { ...ADDRESS_WORDS, ...(cfg.addressWords || {}) };
  const typeWords = { ...TYPE_WORDS, ...(cfg.typeWords || {}) };
  const units = (msg.matchedUnits && msg.matchedUnits.length ? msg.matchedUnits : inc.units.map((u) => u.id)).join(', ');
  const pieces = [];
  if (msg.kind === 'test') {
    pieces.push('This is a test of the station alerting system. This is only a test.');
  } else {
    if (units) pieces.push(`${units}.`);
    pieces.push(`${expandWords(inc.type || 'Unknown call type', typeWords)}.`);
    const addr = speakableAddress(inc.address, cfg, addressWords);
    if (addr) pieces.push(`${addr}.`);
    if (cfg.includePriority !== false && inc.priority) pieces.push(`Priority ${inc.priority}.`);
    if (cfg.includeFirstComment && inc.comments[0]) pieces.push(inc.comments[0].message);
  }
  return pieces.join(' ');
}
