// Parse an IamResponding incident webhook into the normalized incident
// model that is sent to station computers.
//
// Every field is treated as optional: IaR payloads vary by agency/CAD
// interface, and a missing field must never stop an alert from going out.

const str = (v) => (v === undefined || v === null ? '' : String(v).trim());

function num(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Normalize a timestamp so every browser parses it the same way:
//  - "2026-11-29 14:12:05" -> "2026-11-29T14:12:05"
//  - fractional seconds trimmed to 3 digits (".1390472" -> ".139")
//  - assumeUtc: a date-time with no zone gets "Z" (IaR's …ISO fields are UTC)
// Plain (non-ISO) values without a zone are CAD local time and are left
// zone-less, so browsers read them as local time.
export function normalizeTime(v, assumeUtc) {
  let s = str(v);
  if (!s) return null;
  s = s.replace(/^(\d{4}-\d{2}-\d{2})[ T]/, '$1T');
  s = s.replace(/(\.\d{3})\d+/, '$1');
  const hasTime = /T\d{2}:\d{2}/.test(s);
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s);
  if (hasTime && !hasZone && assumeUtc) s += 'Z';
  if (/z$/.test(s)) s = s.slice(0, -1) + 'Z';
  return s;
}

// Prefer obj[key + 'ISO'] (UTC); fall back to obj[key].
export function pickTime(obj, key) {
  if (!obj || typeof obj !== 'object') return null;
  return normalizeTime(obj[`${key}ISO`], true) || normalizeTime(obj[key], false);
}

// Priority is kept exactly as the CAD sends it ("PRIORITY 1", or just "1"),
// collapsing extra spaces only. It is shown and spoken as-is.
export function cleanPriority(v) {
  return str(v).replace(/\s+/g, ' ');
}

const TONED_OUT = /\b([A-Z][A-Z0-9]{1,9})\s+toned\s+out\b/gi;

// Agency codes from "ACRS toned out." / "KCFD toned out. [TLHARRIS]" comments.
export function extractTonedOut(comments) {
  const codes = [];
  for (const c of comments) {
    for (const m of String(c.message || '').matchAll(TONED_OUT)) {
      const code = m[1].toUpperCase();
      if (!codes.includes(code)) codes.push(code);
    }
  }
  return codes;
}

const earlier = (a, b) => (!a ? b : !b ? a : Date.parse(b) < Date.parse(a) ? b : a);

// When each agency was toned out (the earliest "XXXX toned out" comment for
// that code, UTC) and when the "INITIAL TONEOUT" comment was made.
export function toneOutTimes(comments) {
  const tonedOutAt = {};
  let initialToneoutAt = null;
  for (const c of comments) {
    if (!c.at) continue;
    const msg = String(c.message || '');
    for (const m of msg.matchAll(TONED_OUT)) {
      const code = m[1].toUpperCase();
      tonedOutAt[code] = earlier(tonedOutAt[code], c.at);
    }
    if (/\bINITIAL\s+TONE\s*-?\s*OUT\b/i.test(msg)) initialToneoutAt = earlier(initialToneoutAt, c.at);
  }
  return { tonedOutAt, initialToneoutAt };
}

function parseCoordinates(headers) {
  let lat = num(headers.latitude);
  let lon = num(headers.longitude);
  if ((lat === null || lon === null) && typeof headers.coordinates === 'string') {
    const [a, b] = headers.coordinates.split(',').map((s) => num(s.trim()));
    if (a !== null && b !== null) {
      lat = a;
      lon = b;
    }
  }
  // 0,0 is a common "no location" placeholder from CAD systems.
  if (lat === 0 && lon === 0) return { lat: null, lon: null };
  return { lat, lon };
}

// Fallback: some payloads may only carry the plainText block.
// Lines look like "\tNature: : test" or "Units: Utility 1".
function parsePlainText(text) {
  const out = {};
  if (typeof text !== 'string') return out;
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*([A-Za-z ]+?):\s*(?::\s*)?(.*)$/);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    const val = m[2].trim();
    if (val && !(key in out)) out[key] = val;
  }
  return out;
}

export function normalizeIncident(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('IaR payload must be a JSON object');
  }
  const details = body.details && typeof body.details === 'object' ? body.details : {};
  const headers = body.headers && typeof body.headers === 'object' ? body.headers : {};
  const pt = parsePlainText(body.plainText);

  const units = (Array.isArray(body.units) ? body.units : [])
    .filter((u) => u && typeof u === 'object')
    .map((u) => ({
      id: str(u.unitId) || str(u.id),
      agency: str(u.agency),
      status: str(u.status),
      at: pickTime(u, 'dispatchedAt') || pickTime(u, 'createdAt'),
    }))
    .filter((u) => u.id);
  if (units.length === 0 && pt.units) {
    for (const id of pt.units.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
      units.push({ id, agency: '', status: '', at: null });
    }
  }

  // { "KNOX COUNTY FIRE": ["E14"], "ACRS": ["M22"] }
  const groupedUnits = {};
  if (body.groupedUnits && typeof body.groupedUnits === 'object' && !Array.isArray(body.groupedUnits)) {
    for (const [agency, ids] of Object.entries(body.groupedUnits)) {
      if (str(agency)) groupedUnits[str(agency)] = (Array.isArray(ids) ? ids : [ids]).map(str).filter(Boolean);
    }
  }

  const comments = (Array.isArray(body.comments) ? body.comments : [])
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({ message: str(c.message), at: pickTime(c, 'createdAt') }))
    .filter((c) => c.message);

  const callers = (Array.isArray(body.callers) ? body.callers : [])
    .filter((c) => c && typeof c === 'object')
    .map((c) => ({ name: str(c.name), phone: str(c.phoneNumber) }))
    .filter((c) => c.name || c.phone);

  const { lat, lon } = parseCoordinates(headers);

  const id = str(details.id) || str(pt.id);
  const type = str(headers.type) || str(pt.nature);

  return {
    id: id || null,
    agency: str(details.agency),
    type: type || 'Unknown',
    subtype: str(headers.subtype),
    typeCode: str(headers.typeCode),
    priority: cleanPriority(headers.priority) || cleanPriority(pt.priority),
    address: str(headers.address) || str(pt.address),
    locationName: str(headers.locationName),
    crossStreet: str(headers.crossStreet),
    municipality: str(headers.municipality),
    lat,
    lon,
    approximateLocation: Boolean(headers.approximatedLocation),
    status: str(details.status),
    closed: details.closed === true || /^closed$/i.test(str(details.status)),
    createdAt: pickTime(details, 'createdAt'),
    dispatchedAt: pickTime(details, 'dispatchedAt'),
    updatedAt: pickTime(details, 'updatedAt') || normalizeTime(body.timestamp, true),
    dispatchGroup: str(details.dispatchGroup),
    zone: str(details.zone),
    jurisdiction: str(details.jurisdiction),
    units,
    groupedUnits,
    tonedOut: extractTonedOut(comments),
    ...toneOutTimes(comments), // tonedOutAt: { ACRS: iso, ... }, initialToneoutAt: iso | null
    comments,
    callers,
    plainText: str(body.plainText),
    hash: str(body.hash) || null,
    source: str(details.source),
  };
}
