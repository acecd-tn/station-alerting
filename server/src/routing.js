// Decide, per station, what an incoming incident means for it:
//   'alert'  - tone the station (first time the call is routed to it)
//   'update' - refresh the display silently (station already alerted)
//   (absent) - not this station's call
//
// A station gets a call when any of these match:
//   codes    - agency codes such as "ACRS", matched against the CAD's
//              "ACRS toned out." comments (incident.tonedOut), and as a
//              backup against each unit's agency and the groupedUnits keys
//   agencies - the IaR "details.agency" field ("*" = every call)
//   units    - a listed unit is on the call

const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

const list = (v) => (Array.isArray(v) ? v.map(norm).filter(Boolean) : []);

// Every agency-code signal on the incident, normalized.
function codeSignals(incident) {
  const s = new Set();
  for (const c of incident.tonedOut || []) s.add(norm(c));
  for (const u of incident.units || []) if (u.agency) s.add(norm(u.agency));
  for (const k of Object.keys(incident.groupedUnits || {})) s.add(norm(k));
  return s;
}

export function stationMatches(station, incident) {
  const agencies = list(station.agencies);
  const units = list(station.units);
  const codes = list(station.codes);
  if (agencies.includes('*')) return true;
  if (codes.length) {
    const signals = codeSignals(incident);
    if (codes.some((c) => signals.has(c))) return true;
  }
  if (agencies.length && agencies.includes(norm(incident.agency))) return true;
  if (units.length && incident.units.some((u) => units.includes(norm(u.id)))) return true;
  return false;
}

// The units to highlight on the station's display and read aloud first:
// the station's listed units, else units belonging to its agency codes,
// else every unit on the call.
export function matchedUnits(station, incident) {
  if (!stationMatches(station, incident)) return [];
  const units = list(station.units);
  const codes = list(station.codes);
  const grouped = Object.entries(incident.groupedUnits || {});
  const mine = incident.units.filter(
    (u) =>
      units.includes(norm(u.id)) ||
      (u.agency && codes.includes(norm(u.agency))) ||
      grouped.some(([agency, ids]) => codes.includes(norm(agency)) && ids.some((id) => norm(id) === norm(u.id))),
  );
  return (mine.length ? mine : incident.units).map((u) => u.id);
}

// When this station's own agency was toned out: the earliest tone-out of
// one of its codes, else the CAD's "INITIAL TONEOUT" comment. null if
// neither is known (the relay then uses the time it alerted the station).
export function stationToneOutAt(station, incident) {
  const times = incident.tonedOutAt || {};
  let best = null;
  for (const code of list(station.codes)) {
    for (const [k, t] of Object.entries(times)) {
      if (norm(k) === code && t && (!best || Date.parse(t) < Date.parse(best))) best = t;
    }
  }
  return best || incident.initialToneoutAt || null;
}

export function routeIncident(stations, incident, previous) {
  const deliveries = {};
  for (const station of stations) {
    const alreadyAlerted = previous ? previous.alerted.includes(station.id) : false;
    if (alreadyAlerted) deliveries[station.id] = 'update';
    else if (!incident.closed && stationMatches(station, incident)) deliveries[station.id] = 'alert';
  }
  return deliveries;
}
