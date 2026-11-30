// Station display. All dispatch text is inserted with textContent (never
// innerHTML) because it comes from an external system.
(() => {
  const $ = (id) => document.getElementById(id);
  let state = null;
  let map = null;
  let marker = null;

  const tz = () => (state && state.display && state.display.timeZone) || undefined;
  const fmtTime = (iso, opts = {}) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d)) return iso;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: opts.seconds ? '2-digit' : undefined, hour12: false, timeZone: tz() });
  };
  const fmtDateTime = (iso) => {
    const d = new Date(iso);
    if (isNaN(d)) return iso || '';
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz() });
  };
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  function post(action) {
    return fetch('/api/' + action, { method: 'POST', headers: { 'X-Station-UI': '1' } });
  }
  $('btn-clear').onclick = () => post('clear');
  $('btn-silence').onclick = () => post('silence');
  $('btn-repeat').onclick = () => post('repeat');
  $('btn-test').onclick = () => {
    if (confirm('Run a local test? This sounds the tone, reads a test message and turns on the station lights.')) post('test');
  };

  function renderIdle() {
    commentsKey = null;
    clearInterval(stepTimer);
    $('station-name').textContent = state.station || '';
    const list = $('recent-list');
    list.replaceChildren();
    for (const r of (state.recent || []).slice(0, 6)) {
      const li = el('li');
      li.append(
        el('span', 't', fmtDateTime(r.receivedAt)),
        el('span', 'ty', r.incident.type || ''),
        el('span', 'a', r.incident.address || ''),
        el('span', 'u', (r.incident.units || []).map((u) => u.id).join(', ')),
      );
      list.append(li);
    }
    if (!list.children.length) list.append(el('li', 'u', 'No recent calls'));
  }

  function renderAlert() {
    const a = state.active;
    const inc = a.incident;
    const typeText = inc.type || 'DISPATCH';
    $('a-type').textContent = typeText;
    // Smaller lettering for long natures so they fit in about two lines.
    $('a-type').classList.toggle('long', typeText.length > 24 && typeText.length <= 40);
    $('a-type').classList.toggle('xlong', typeText.length > 40);
    $('a-priority').textContent = inc.priority;
    $('a-closed').classList.toggle('hidden', !inc.closed);
    $('a-replay').classList.toggle('hidden', !a.replay);
    $('a-address').textContent = inc.address || 'No address given';
    // Optional fields: hidden when empty.
    const opt = (id, text) => {
      $(id).textContent = text || '';
      $(id).classList.toggle('hidden', !text);
    };
    opt('a-subtype', inc.subtype && inc.subtype !== inc.type ? inc.subtype : '');
    opt('a-location', inc.locationName);
    opt('a-cross', inc.crossStreet ? 'Cross: ' + inc.crossStreet : '');

    const mine = new Set((a.matchedUnits || []).map((u) => u.toLowerCase()));
    const units = $('a-units');
    units.replaceChildren();
    for (const u of inc.units || []) units.append(el('span', 'unit' + (mine.has(u.id.toLowerCase()) ? ' mine' : ''), u.id));

    $('a-toneout').textContent = fmtTime(toneOutStart(a), { seconds: true });
    $('a-id').textContent = inc.id && !/^(noid|test|local-test)-/.test(inc.id) ? inc.id : '—';
    $('a-agency').textContent = inc.agency || '';
    $('a-agency-wrap').classList.toggle('hidden', !inc.agency);

    const showCallers = state.display && state.display.showCallers && inc.callers && inc.callers.length;
    $('a-callers-wrap').classList.toggle('hidden', !showCallers);
    if (showCallers) $('a-callers').textContent = inc.callers.map((c) => [c.name, c.phone].filter(Boolean).join(' · ')).join('; ');

    // Rebuild the comments only when they actually change. Call updates
    // (unit status etc.) re-render the alert often, and rebuilding would
    // restart the scroll from the top every time.
    const key = JSON.stringify([inc.id, inc.comments || []]);
    if (key !== commentsKey) {
      commentsKey = key;
      renderComments(inc);
    }

    renderMap(inc);
  }

  let commentsKey = null;
  let stepTimer = null;
  // display.commentScroll: "smooth" (default) slides continuously, even when
  // Windows animation effects are off; "step" jumps one comment every 8 s.
  const stepMode = () => !!(state && state.display && state.display.commentScroll === 'step');

  function renderComments(inc) {
    const cl = $('a-comments');
    clearInterval(stepTimer);
    cl.classList.remove('scrolling');
    cl.style.transform = '';
    cl.replaceChildren();
    const comments = (inc.comments || []).slice().reverse();
    for (const c of comments) {
      const li = el('li');
      li.append(el('span', 'ct', fmtTime(c.at)), document.createTextNode(c.message));
      cl.append(li);
    }
    if (!comments.length) cl.append(el('li', null, 'No comments'));

    // If the comments don't fit, keep them moving so every one gets shown.
    const box = cl.parentElement; // the .comments container
    requestAnimationFrame(() => {
      const avail = box.clientHeight - cl.offsetTop;
      if (cl.scrollHeight <= avail) return; // fits: nothing to scroll
      const originals = [...cl.children];
      if (stepMode()) {
        // Step to the next comment every 8 seconds, newest first, then start over.
        let i = 0;
        stepTimer = setInterval(() => {
          i = (i + 1) % originals.length;
          cl.style.transform = `translateY(${-(originals[i].offsetTop - originals[0].offsetTop)}px)`;
        }, 8000);
        return;
      }
      originals.forEach((li) => cl.append(li.cloneNode(true))); // second copy for the seamless loop
      // Distance from the first item to its copy = one full list plus the gap.
      const shift = cl.children[originals.length].offsetTop - originals[0].offsetTop;
      cl.style.setProperty('--shift', shift + 'px');
      cl.style.setProperty('--dur', Math.max(15, shift / 25) + 's'); // about 25 px per second
      cl.classList.add('scrolling');
    });
  }

  function renderMap(inc) {
    const wantMap = state.display && state.display.showMap !== false;
    const hasLoc = typeof inc.lat === 'number' && typeof inc.lon === 'number';
    const ok = wantMap && hasLoc && window.L;
    $('map-wrap').classList.toggle('hidden', !ok);
    document.querySelector('.alert-body').classList.toggle('nomap', !ok);
    if (!ok) return;
    $('a-coords').textContent = `${inc.lat.toFixed(5)}, ${inc.lon.toFixed(5)}${inc.approximateLocation ? ' (approximate)' : ''}`;
    const ll = [inc.lat, inc.lon];
    if (!map) {
      map = L.map('map', { zoomControl: false, attributionControl: true }).setView(ll, 16);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(map);
      marker = L.circleMarker(ll, { radius: 14, color: '#fff', weight: 3, fillColor: '#d7261e', fillOpacity: 1 }).addTo(map);
    } else {
      map.setView(ll, 16);
      marker.setLatLng(ll);
    }
    setTimeout(() => map.invalidateSize(), 50);
  }

  function render() {
    if (!state) return;
    const connected = state.connection && state.connection.connected;
    $('offline').classList.toggle('hidden', !!connected);
    const conn = $('conn');
    conn.textContent = connected ? 'Connected to alert server' : 'Not connected';
    conn.classList.toggle('ok', !!connected);

    const alerting = !!state.active;
    $('idle').classList.toggle('hidden', alerting);
    $('alert').classList.toggle('hidden', !alerting);
    if (alerting) renderAlert();
    else renderIdle();
  }

  // When this station was toned out (sent by the relay per station), else when
  // the alert arrived. A time more than 6 h from the alert (clock skew, old
  // test data) is ignored.
  function toneOutStart(a) {
    const t = Date.parse(a.toneOutAt);
    const alerted = Date.parse(a.alertedAt);
    if (t > 0 && !(alerted > 0 && Math.abs(alerted - t) > 6 * 3600 * 1000)) return a.toneOutAt;
    return a.alertedAt || a.receivedAt;
  }

  function tick() {
    const now = new Date();
    $('clock').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: tz() });
    $('date').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: tz() });
    if (state && state.active) {
      const start = Date.parse(toneOutStart(state.active));
      const s = Math.max(0, Math.floor((now - start) / 1000));
      const h = Math.floor(s / 3600);
      const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
      const ss = String(s % 60).padStart(2, '0');
      $('a-elapsed').textContent = (h ? h + ':' : '') + mm + ':' + ss;
    }
  }
  setInterval(tick, 1000);
  tick();

  // Live updates from the local station service. EventSource reconnects on
  // its own; if the service itself is down, show the offline banner.
  const es = new EventSource('/events');
  es.onmessage = (e) => {
    state = JSON.parse(e.data);
    render();
    tick();
  };
  es.onerror = () => {
    $('offline').classList.remove('hidden');
    $('offline').textContent = 'STATION ALERTING SERVICE NOT RUNNING — alerts will not be received.';
  };
  es.onopen = () => {
    $('offline').textContent = 'NOT CONNECTED TO ALERT SERVER — alerts will not be received. Reconnecting…';
  };
})();
