// Admin page (static shell + client-side JS). All data comes from the
// /admin/* JSON endpoints, authenticated with the admin key that the user
// types in once per browser session.

export function renderAdmin() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Station Alerting Admin</title>
<style>
 :root { --bg:#f5f5f3; --fg:#1b1b1b; --muted:#666; --line:#dcdcd8; --ok:#1f7a35; --bad:#b3261e; --card:#fff; --accent:#b3261e; }
 @media (prefers-color-scheme: dark) { :root { --bg:#131314; --fg:#ececea; --muted:#9a9a9a; --line:#333; --ok:#4cbb6c; --bad:#ff6b5e; --card:#1c1c1e; --accent:#ff6b5e; } }
 * { box-sizing: border-box; }
 body { font-family: system-ui, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); margin: 0; padding: 16px; max-width: 1200px; margin-inline: auto; }
 h1 { font-size: 1.35rem; margin: .2rem 0 1rem; } h2 { font-size: 1.05rem; margin: 2rem 0 .6rem; }
 .card { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 14px; }
 table { width: 100%; border-collapse: collapse; }
 th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid var(--line); vertical-align: top; font-size: .9rem; }
 th { font-size: .75rem; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
 .muted { color: var(--muted); font-size: .8rem; }
 .pill { display: inline-block; font-size: .7rem; font-weight: 700; padding: 2px 6px; border-radius: 4px; color: #fff; background: var(--bad); }
 .pill.ok { background: var(--ok); }
 .wrap { overflow-x: auto; }
 button, input, textarea { font: inherit; }
 button { cursor: pointer; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--line); background: var(--card); color: var(--fg); margin: 2px 2px 2px 0; }
 button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
 input { padding: 7px 9px; border-radius: 6px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); width: 100%; }
 label { display: block; font-size: .8rem; font-weight: 600; margin-bottom: 4px; }
 .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; align-items: end; }
 code, .code { font-family: ui-monospace, Consolas, monospace; font-size: .8rem; word-break: break-all; }
 .code { background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 8px; display: block; }
 .hidden { display: none !important; }
 .chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
 .chip { font-size: .8rem; padding: 3px 8px; border-radius: 999px; margin: 0; }
 .chip.toned { border-color: var(--accent); }
 .err { color: var(--bad); font-weight: 600; }
 pre { white-space: pre-wrap; word-break: break-word; font-size: .78rem; max-height: 420px; overflow: auto; background: var(--bg); padding: 8px; border-radius: 6px; }
</style></head><body>
<h1>Station Alerting · Admin</h1>

<div id="login" class="card hidden">
  <form id="login-form" class="grid">
    <div><label for="key">Admin key</label><input id="key" type="password" autocomplete="current-password" required></div>
    <div><button class="primary" type="submit">Sign in</button></div>
  </form>
  <p id="login-err" class="err hidden">That admin key was not accepted.</p>
</div>

<main id="app" class="hidden">
  <div class="card">
    <div class="muted">IamResponding webhook URL (put your IaR key at the end):</div>
    <code id="webhook-url"></code>
    <div class="muted" style="margin-top:6px">Updated <span id="updated"></span> · <a href="#" id="logout">Sign out</a></div>
  </div>

  <h2>Stations</h2>
  <div class="card wrap"><table>
    <thead><tr><th>Station</th><th>Status</th><th>Agency codes</th><th>Agencies</th><th>Units</th><th>Last seen</th><th></th></tr></thead>
    <tbody id="stations"></tbody>
  </table>
  <p><button id="test-all">Send test to ALL stations</button></p></div>

  <div id="setup-box" class="card hidden" style="margin-top:12px">
    <b>Setup code for <span id="setup-name"></span></b>
    <p class="muted">On the station computer, run <b>Install.cmd</b> and paste this code when asked. Treat it like a password.</p>
    <span class="code" id="setup-code"></span>
    <p><button id="copy-setup">Copy</button><button id="close-setup">Close</button></p>
  </div>

  <h2 id="form-title">Add a station</h2>
  <form id="station-form" class="card">
    <input type="hidden" id="f-id">
    <div class="grid">
      <div><label for="f-name">Station name</label><input id="f-name" required placeholder="Station 1"></div>
      <div><label for="f-codes">Agency codes (toned out), comma separated</label><input id="f-codes" placeholder="ACRS, CVFD" autocapitalize="characters"></div>
      <div><label for="f-agencies">Agencies (comma separated, * = all calls)</label><input id="f-agencies" list="agencies-seen" placeholder="Anderson County Fire Dept"></div>
      <div><label for="f-units">Units (optional, comma separated)</label><input id="f-units" placeholder="Engine 1, Rescue 1"></div>
      <div><button class="primary" type="submit" id="f-submit">Add station</button><button type="button" id="f-cancel" class="hidden">Cancel</button></div>
    </div>
    <datalist id="agencies-seen"></datalist>
    <p class="muted">A call goes to a station if one of its <b>agency codes</b> is toned out (a CAD comment such as "ACRS toned out.") or matches a dispatched unit's agency,
      if the IaR <b>agency</b> field matches one of its agencies, or if one of its units is dispatched.</p>
    <div class="muted">Codes seen recently (click to add; red outline = seen in a "toned out" comment):</div>
    <div id="codes-seen" class="chips"><span class="muted">none yet</span></div>
    <p class="muted">Agencies seen recently: <span id="agencies-list">none yet</span></p>
    <p id="form-err" class="err hidden"></p>
  </form>

  <h2>Recent events</h2>
  <div class="card wrap"><table>
    <thead><tr><th>#</th><th>Received</th><th>Kind</th><th>Incident</th><th>Units</th><th>Delivered to</th></tr></thead>
    <tbody id="events"></tbody>
  </table></div>

  <h2>Raw IamResponding posts</h2>
  <div class="card"><p class="muted">The last 100 posts exactly as received. Useful for seeing which call types and agencies IaR sends.</p>
    <button id="load-raw">Show raw posts</button><button id="clear-raw">Clear raw posts</button><pre id="raw" class="hidden"></pre></div>
</main>

<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  let key = sessionStorage.getItem('adminKey') || '';
  let timer;

  async function api(method, path, body) {
    const r = await fetch(path, { method, headers: { 'X-Admin-Key': key, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 401) { showLogin(true); throw new Error('unauthorized'); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || ('HTTP ' + r.status));
    return data;
  }

  function showLogin(failed) {
    clearTimeout(timer);
    $('app').classList.add('hidden');
    $('login').classList.remove('hidden');
    $('login-err').classList.toggle('hidden', !failed || !key);
  }

  $('login-form').onsubmit = (e) => { e.preventDefault(); key = $('key').value.trim(); sessionStorage.setItem('adminKey', key); refresh(); };
  $('logout').onclick = (e) => { e.preventDefault(); key = ''; sessionStorage.removeItem('adminKey'); showLogin(false); };

  function showSetup(name, code) {
    $('setup-name').textContent = name; $('setup-code').textContent = code;
    $('setup-box').classList.remove('hidden'); $('setup-box').scrollIntoView({ behavior: 'smooth' });
  }
  $('copy-setup').onclick = () => navigator.clipboard.writeText($('setup-code').textContent);
  $('close-setup').onclick = () => $('setup-box').classList.add('hidden');

  async function test(id, name) {
    if (!confirm('Send a TEST alert to ' + name + '? The tone will sound and station lights will turn on.')) return;
    try { await api('POST', '/admin/test?station=' + encodeURIComponent(id)); refresh(); } catch (e) { alert(e.message); }
  }
  $('test-all').onclick = () => test('all', 'ALL stations');

  function resetForm() {
    $('f-id').value = ''; $('f-name').value = ''; $('f-codes').value = ''; $('f-agencies').value = ''; $('f-units').value = '';
    $('form-title').textContent = 'Add a station'; $('f-submit').textContent = 'Add station'; $('f-cancel').classList.add('hidden');
    $('form-err').classList.add('hidden');
  }
  $('f-cancel').onclick = resetForm;
  $('station-form').onsubmit = async (e) => {
    e.preventDefault();
    const id = $('f-id').value;
    const body = { name: $('f-name').value, codes: $('f-codes').value, agencies: $('f-agencies').value, units: $('f-units').value };
    try {
      const r = await api('POST', id ? '/admin/stations/' + id : '/admin/stations', body);
      if (!id) showSetup(body.name, r.setupCode);
      resetForm(); refresh();
    } catch (err) { $('form-err').textContent = err.message; $('form-err').classList.remove('hidden'); }
  };

  function render(s) {
    $('webhook-url').textContent = location.origin + '/webhook/iar?key=YOUR_IAR_KEY';
    $('updated').textContent = new Date(s.serverTime).toLocaleTimeString();
    const tb = $('stations'); tb.replaceChildren();
    for (const st of s.stations) {
      const tr = el('tr');
      const name = el('td'); name.append(el('div', st.name), el('div', st.id, 'muted'));
      const stat = el('td'); stat.append(el('span', st.connections ? 'ONLINE' : 'OFFLINE', 'pill' + (st.connections ? ' ok' : '')));
      const actions = el('td');
      const b = (label, fn) => { const x = el('button', label); x.onclick = fn; actions.append(x); };
      b('Setup code', () => showSetup(st.name, st.setupCode));
      b('Test', () => test(st.id, st.name));
      b('Edit', () => {
        $('f-id').value = st.id; $('f-name').value = st.name; $('f-codes').value = (st.codes || []).join(', '); $('f-agencies').value = st.agencies.join(', '); $('f-units').value = st.units.join(', ');
        $('form-title').textContent = 'Edit ' + st.name; $('f-submit').textContent = 'Save'; $('f-cancel').classList.remove('hidden');
        $('station-form').scrollIntoView({ behavior: 'smooth' });
      });
      b('New code', async () => {
        if (!confirm('Make a new setup code for ' + st.name + '? The station will disconnect until it is set up again with the new code.')) return;
        const r = await api('POST', '/admin/stations/' + st.id, { newToken: true }); showSetup(st.name, r.setupCode); refresh();
      });
      b('Remove', async () => { if (confirm('Remove ' + st.name + '? It will stop receiving alerts.')) { await api('DELETE', '/admin/stations/' + st.id); refresh(); } });
      tr.append(name, stat, el('td', (st.codes || []).join(', ') || '—'), el('td', st.agencies.join(', ') || '—'), el('td', st.units.join(', ') || '—'),
        el('td', st.lastSeen ? new Date(st.lastSeen).toLocaleString() : '—'), actions);
      tb.append(tr);
    }
    if (!s.stations.length) { const tr = el('tr'); const td = el('td', 'No stations yet. Add one below.', 'muted'); td.colSpan = 7; tr.append(td); tb.append(tr); }

    const cs = $('codes-seen'); cs.replaceChildren();
    for (const { code, tonedOut } of s.codesSeen || []) {
      const b = el('button', code, 'chip' + (tonedOut ? ' toned' : ''));
      b.type = 'button';
      b.title = tonedOut ? 'Seen in a "toned out" comment' : "Seen as a unit's agency";
      b.onclick = () => {
        const cur = $('f-codes').value.split(',').map((x) => x.trim()).filter(Boolean);
        if (!cur.some((x) => x.toUpperCase() === code)) cur.push(code);
        $('f-codes').value = cur.join(', ');
        $('f-codes').focus();
      };
      cs.append(b);
    }
    if (!cs.children.length) cs.append(el('span', 'none yet', 'muted'));

    const dl = $('agencies-seen'); dl.replaceChildren();
    for (const a of s.agenciesSeen) { const o = el('option'); o.value = a; dl.append(o); }
    $('agencies-list').textContent = s.agenciesSeen.length ? s.agenciesSeen.join(' · ') : 'none yet';

    const names = Object.fromEntries(s.stations.map((x) => [x.id, x.name]));
    const ev = $('events'); ev.replaceChildren();
    for (const e of s.events) {
      const tr = el('tr');
      const inc = el('td'); inc.append(el('b', e.type), el('div', e.address, 'muted'), el('div', e.agency, 'muted'));
      if (e.tonedOut && e.tonedOut.length) inc.append(el('div', 'Toned out: ' + e.tonedOut.join(', '), 'muted'));
      const del = el('td');
      for (const [id, d] of Object.entries(e.deliveries)) {
        const line = el('div', (names[id] || id) + ': ' + d + ' ');
        line.append(el('span', e.acks[id] ? 'received' : 'not received', 'pill' + (e.acks[id] ? ' ok' : '')));
        del.append(line);
      }
      tr.append(el('td', String(e.seq)), el('td', new Date(e.at).toLocaleString()), el('td', e.kind), inc, el('td', e.units.join(', ')), del);
      ev.append(tr);
    }
    if (!s.events.length) { const tr = el('tr'); const td = el('td', 'No events yet', 'muted'); td.colSpan = 6; tr.append(td); ev.append(tr); }
  }

  $('clear-raw').onclick = async () => {
    if (!confirm('Delete all saved raw IamResponding posts? Stations and recent events are not affected.')) return;
    try {
      const r = await api('DELETE', '/admin/raw');
      $('raw').textContent = 'Cleared ' + r.removed + ' post(s).';
      $('raw').classList.remove('hidden');
    } catch (e) { alert(e.message); }
  };
  $('load-raw').onclick = async () => {
    const raw = await api('GET', '/admin/raw');
    $('raw').textContent = JSON.stringify(raw.slice().reverse(), null, 2);
    $('raw').classList.remove('hidden');
  };

  async function refresh() {
    clearTimeout(timer);
    if (!key) return showLogin(false);
    try {
      render(await api('GET', '/admin/status'));
      $('login').classList.add('hidden'); $('app').classList.remove('hidden');
      timer = setTimeout(refresh, 10000);
    } catch (e) { if (e.message !== 'unauthorized') { console.error(e); timer = setTimeout(refresh, 10000); } }
  }
  refresh();
})();
</script>
</body></html>`;
}
