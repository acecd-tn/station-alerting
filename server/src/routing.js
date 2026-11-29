// Decide, per station, what an incoming incident means for it:
//   'alert'  - tone the station (first time the call is routed to it)
//   'update' - refresh the display silently (station already alerted)
//   (absent) - not this station's call
//
// A station subscribes by agency (the IaR "details.agency" field) and/or by
// unit. "*" in agencies means every call.

const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

const list = (v) => (Array.isArray(v) ? v.map(norm).filter(Boolean) : []);

export function stationMatches(station, incident) {
  const agencies = list(station.agencies);
  const units = list(station.units);
  if (agencies.includes('*')) return true;
  if (agencies.length && agencies.includes(norm(incident.agency))) return true;
  if (units.length && incident.units.some((u) => units.includes(norm(u.id)))) return true;
  return false;
}

// The units to highlight on the station's display and read aloud.
export function matchedUnits(station, incident) {
  const units = list(station.units);
  if (units.length) {
    const mine = incident.units.filter((u) => units.includes(norm(u.id))).map((u) => u.id);
    if (mine.length) return mine;
  }
  return stationMatches(station, incident) ? incident.units.map((u) => u.id) : [];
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
