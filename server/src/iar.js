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
    .map((u) => ({
      id: str(u && u.id),
      status: str(u && u.status),
      at: str(u && u.createdAt) || null,
    }))
    .filter((u) => u.id);
  if (units.length === 0 && pt.units) {
    for (const id of pt.units.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
      units.push({ id, status: '', at: null });
    }
  }

  const comments = (Array.isArray(body.comments) ? body.comments : [])
    .map((c) => ({ message: str(c && c.message), at: str(c && c.createdAt) || null }))
    .filter((c) => c.message);

  const callers = (Array.isArray(body.callers) ? body.callers : [])
    .map((c) => ({ name: str(c && c.name), phone: str(c && c.phoneNumber) }))
    .filter((c) => c.name || c.phone);

  const { lat, lon } = parseCoordinates(headers);

  const id = str(details.id) || str(pt.id);
  const type = str(headers.type) || str(pt.nature);

  return {
    id: id || null,
    agency: str(details.agency),
    type: type || 'Unknown',
    priority: str(headers.priority) || str(pt.priority),
    address: str(headers.address) || str(pt.address),
    lat,
    lon,
    approximateLocation: Boolean(headers.approximatedLocation),
    status: str(details.status),
    closed: details.closed === true || /^closed$/i.test(str(details.status)),
    createdAt: str(details.createdAt) || null,
    dispatchedAt: str(details.dispatchedAt) || null,
    updatedAt: str(details.updatedAt) || str(body.timestamp) || null,
    units,
    comments,
    callers,
    plainText: str(body.plainText),
    hash: str(body.hash) || null,
    source: str(details.source),
  };
}
