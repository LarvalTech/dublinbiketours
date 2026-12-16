'use strict';
/* Tour Watch page. Reads the Sheet and two live sources at each question, runs engine.js (the Decision Policy),
   and shows the working. The AI (via the Worker) only explains. No key is in this file. */
const E = TourEngine, C = window.CONFIG;
const $ = id => document.getElementById(id);
const esc = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const r1 = x => Math.round(x * 10) / 10;
const pad = n => String(n).padStart(2, '0');
const nice = u => String(u).replace(/_/g, ' ');
const toMin = hhmm => { const p = String(hhmm).split(':'); return (+p[0]) * 60 + (+p[1]); };
const minToStr = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
const SRC = { S1: 'Open-Meteo forecast (live)', S2: 'Met Eireann warnings (live)', S3: 'Google Sheet (live)', S4: 'Stored summary: Dublinbikes x ERA5 history', S5: 'Decision Policy applied by code' };
const src = (...ids) => '<sup class="src" title="' + esc(ids.map(i => i + ': ' + SRC[i]).join(' | ')) + '" onclick="tab(\'method\')">' + ids.join(',') + '</sup>';
const nn = (v, u, ...ids) => '<span class="n">' + esc(v) + (u || '') + '</span>' + src(...ids);
const LEVEL_COL = { 'GO': '#30a46c', 'GO-SHORT': '#f5a524', 'NO-GO': '#e5484d', 'NOT-OFFERED': '#6b7b85' };
const REGION_ORDER = { city: 0, south: 1, north: 2 };
const TYPE_ORDER = { city: 0, coastal: 0, twilight: 1, night: 2 };
const GUIDES = [['south', 'Southside guide'], ['north', 'Northside guide'], ['city', 'City Centre guide']];

let CTX = null, OUT = null, SEL = null, MAP = null, LAYER = null, MAPMODE = 'level', BUSY = false, asked = 0;

window.onerror = (m, s, l) => { $('jserr').innerHTML = '<div class="err">Page error: ' + esc(m) + ' (line ' + l + ')</div>'; };

/* ---------- tabs ---------- */
function tab(n) {
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === n));
  ['duty', 'season', 'method'].forEach(s => $(s).hidden = s !== n);
  if (n === 'duty' && MAP) setTimeout(() => MAP.invalidateSize(), 50);
}
window.tab = tab;
document.querySelectorAll('nav button').forEach(b => b.onclick = () => tab(b.dataset.tab));

/* ---------- live reads ---------- */
async function getText(url, what) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(what + ' returned HTTP ' + res.status);
  return res.text();
}
const bust = u => u + (u.indexOf('?') >= 0 ? '&' : '?') + '_=' + Date.now();

async function gather() {
  const nowSec = Math.floor(Date.now() / 1000), now = E.dublinParts(nowSec);
  const ctx = { today: now.date, nowSec: nowSec, nowHour: now.hour, nowMin: now.hour * 60 + now.minute, nowLabel: E.hhmm(nowSec), sources: [] };
  let sheetText, usedBackup = false;
  try {
    if (C.SHEET_CSV_URL.indexOf('PASTE') === 0) throw new Error('Sheet link not set');
    sheetText = await getText(bust(C.SHEET_CSV_URL), 'The Sheet');
    if (sheetText.trim().charAt(0) === '<') throw new Error('The Sheet link did not return CSV (is it shared or published?)');
  } catch (e) {
    usedBackup = true; ctx.sheetError = e.message;
    sheetText = await getText(C.BACKUP_SHEET, 'The backup Sheet copy');
  }
  ctx.sheetText = sheetText; ctx.rows = E.parseCSV(sheetText); ctx.usedBackup = usedBackup;
  ctx.sources.push({ id: 'S3', ok: !usedBackup, name: usedBackup ? 'BACKUP copy of the Sheet (not live): ' + ctx.sheetError : 'Google Sheet (published CSV), read at ' + ctx.nowLabel });
  ctx.summary = JSON.parse(await getText('summary.json', 'summary.json'));
  ctx.policyText = await getText('policy.md', 'policy.md');
  ctx.sources.push({ id: 'S4', ok: true, name: 'Stored summary (summary.json), built ' + ctx.summary.built + ': Dublinbikes station history (' + ctx.summary.coverage.raw_rows_total.toLocaleString('en-IE') + ' rows) x Open-Meteo reanalysis' });

  const units = ctx.rows.map(E.toUnit).filter(u => u.unit);
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + units.map(u => u.lat).join(',') + '&longitude=' + units.map(u => u.lon).join(',') +
    '&hourly=temperature_2m,precipitation,wind_speed_10m,wind_gusts_10m,visibility&daily=sunrise,sunset&timeformat=unixtime&timezone=UTC&past_days=1&forecast_days=2&wind_speed_unit=kmh';
  const fRes = await fetch(url, { cache: 'no-store' });
  if (!fRes.ok) throw new Error('Open-Meteo forecast returned HTTP ' + fRes.status);
  let fJson = await fRes.json(); if (!Array.isArray(fJson)) fJson = [fJson];
  ctx.forecasts = {};
  units.forEach((u, i) => { ctx.forecasts[u.unit] = E.normaliseForecast(fJson[i], now.date); });
  ctx.sources.push({ id: 'S1', ok: true, name: 'Open-Meteo forecast (hourly, CC BY 4.0), read at ' + ctx.nowLabel + ' for ' + units.length + ' places' });

  try {
    const wRes = await fetch('https://www.met.ie/Open_Data/json/warning_IRELAND.json', { cache: 'no-store' });
    if (!wRes.ok) throw new Error('HTTP ' + wRes.status);
    ctx.warnings = await wRes.json(); ctx.warningsOk = true;
    ctx.sources.push({ id: 'S2', ok: true, name: 'Met Eireann warnings feed: ' + (ctx.warnings.length ? ctx.warnings.length + ' active warning(s)' : 'no active warnings') + ', read at ' + ctx.nowLabel });
  } catch (e) {
    ctx.warnings = []; ctx.warningsOk = false;
    ctx.sources.push({ id: 'S2', ok: false, name: 'Met Eireann warnings feed could NOT be read (' + e.message + '). Check met.ie/warnings by hand before deciding.' });
  }
  return ctx;
}
const runEngine = (ctx, useRehearsal) => E.run({ rows: ctx.rows, forecasts: ctx.forecasts, warnings: ctx.warnings, F: ctx.summary.weather_factors, P: ctx.summary.policy_numbers, today: ctx.today, useRehearsal: useRehearsal });

/* ---------- helpers on results ---------- */
const sorted = out => out.results.slice().sort((a, b) => (REGION_ORDER[a.unit.region] - REGION_ORDER[b.unit.region]) || ((TYPE_ORDER[a.unit.type] || 0) - (TYPE_ORDER[b.unit.type] || 0)));
const pill = lvl => '<span class="pill ' + esc(lvl) + '">' + esc(lvl) + '</span>';
const sunsetMin = ctx => { const f = ctx.forecasts[Object.keys(ctx.forecasts)[0]]; return f && f.sunset ? (E.dublinParts(f.sunset).hour * 60 + E.dublinParts(f.sunset).minute) : null; };
const rehearsalOf = r => E.parseKV(r.unit.rehearse_weather);
function scoreColour(s) { const h = Math.max(0, Math.min(1, (s - 50) / 50)) * 120; return 'hsl(' + h.toFixed(0) + ',65%,55%)'; }

/* ---------- banner and tiles ---------- */
function renderBanner(out, ctx) {
  const runs = out.results.filter(r => r.status && r.status.code === 'RUN');
  const offered = out.results.filter(r => r.best.level !== 'NOT-OFFERED');
  const anyGo = runs.some(r => r.best.level === 'GO');
  const b = $('banner');
  const lines = GUIDES.map(g => {
    const mine = runs.filter(r => r.unit.region === g[0]).sort((a, c) => a.best.slot - c.best.slot);
    return '<b>' + g[1].replace(' guide', '') + ':</b> ' + (out.guideOn[g[0]] === 0 ? 'off' : mine.length ? mine.map(r => nice(r.unit.unit) + ' ' + r.best.window.startLocal).join(', ') : 'no tour');
  }).join(' · ');
  const icon = runs.length ? (anyGo ? '🚲' : '⚠️') : '🌧';
  const verdict = runs.length ? runs.length + ' tour' + (runs.length > 1 ? 's' : '') + ' running today' : 'No tours running today';
  b.className = runs.length ? (anyGo ? 'b-GO' : 'b-SHORT') : 'b-NO';
  const ds = dayState(), dayNote = ds.indexOf('all tours') === 0 ? 'Today\'s tours have all started. This plan is for reference only: Tour Watch plans the day ahead of the 10:00 decision.' : ds === 'some tours have started' ? 'Some of today\'s tours have already started; their lines are for reference only.' : '';
  const rc = ctx.nowHour < 16 ? 'Re-check at 16:00' : 'Re-check time: confirm City-by-Night now';
  b.innerHTML = '<div class="bigicon">' + icon + '</div><div><div class="verdict">' + esc(verdict) + '</div><div class="action">' + lines + '</div><div class="small" style="margin-top:4px">' +
    (out.winter ? 'Winter-time schedule: long tours at 12:00, short tours at 14:00, Phoenix Park Twilight at 16:00.' : 'Summer-time schedule: long tours at 14:00 and 16:00.') +
    (out.usedRehearsal ? ' <span class="chip">REHEARSAL VALUES IN USE</span>' : '') + (dayNote ? '<br><b>' + dayNote + '</b>' : '') + '</div></div>' +
    '<div class="deadline">' + esc(new Date().toLocaleDateString('en-IE', { weekday: 'long', day: 'numeric', month: 'long' })) + '<b>Decide by 10:00</b>' + rc + '</div>';
  return { runs, offered };
}

function renderTiles(out, ctx, k) {
  const runs = k.runs, riders = runs.reduce((a, r) => a + (r.status.riders || 0), 0), wait = runs.reduce((a, r) => a + (r.status.waitlist || 0), 0);
  const nogo = out.results.filter(r => r.best.level === 'NO-GO'), notrun = out.results.filter(r => r.status && r.status.code === 'NOT-RUN');
  const topReason = nogo.length ? nogo[0].best.reasons[0] : 'nothing stopped by weather, safety limits or notes' + (notrun.length ? ' (' + notrun.length + ' not run: ' + (function () { const c = {}; notrun.forEach(r => { const k = notRunKind(r); c[k] = (c[k] || 0) + 1; }); const nm = { 'no guide': 'with no guide available', 'below minimum group': 'below the minimum group', 'too few bikes': 'with too few bikes', 'not run': 'because the guide runs another tour' }; return Object.keys(c).map(k => c[k] + ' ' + nm[k]).join(', '); })() + ')' : '');
  const sm = sunsetMin(ctx);
  let gust = null;
  runs.forEach(r => r.best.window.hours.forEach(h => { if (!gust || h.gust > gust.v) gust = { v: h.gust, u: r.unit.unit, t: h.local }; }));
  const wl = ctx.warnings.filter(w => /yellow|orange|red/i.test(w.level));
  const tourCounties = out.results.map(r => r.unit.county);
  const wlHere = wl.filter(w => !/yellow/i.test(w.level) || (w.regions || []).some(c => tourCounties.indexOf(c) >= 0));
  const guidesUsed = GUIDES.filter(g => runs.some(r => r.unit.region === g[0])).length;
  const tiles = [
    ['t-go', runs.length + '<span class="of"> / ' + k.offered.length + '</span>', 'tours running', 'of those offered today' + src('S5')],
    ['t-short', riders, 'riders booked', wait ? wait + ' waitlisted (hub holds 12 bikes)' : 'none waitlisted' + src('S3')],
    ['t-no', nogo.length, 'NO-GO', topReason],
    ['t-w', wlHere.length ? wlHere[0].level.toUpperCase() : 'None', 'Met Éireann warnings', ctx.warningsOk ? (wlHere.length ? esc(wlHere[0].headline) : (wl.length ? 'None for Dublin or Wicklow. Elsewhere: ' + esc(wl[0].headline) : 'No active warnings')) : 'feed unavailable: check by hand'],
    ['t-n', sm ? minToStr(sm) : 'n/a', 'sunset today', sm ? 'day tours must end by ' + minToStr(sm - ctx.summary.policy_numbers.daylight_buffer_minutes) + src('S1') : ''],
    ['t-g', gust ? gust.v + '<span class="of"> km/h</span>' : 'n/a', 'strongest gust on a running tour', gust ? nice(gust.u) + ' at ' + gust.t + ' (limit ' + ctx.summary.policy_numbers.gust_nogo_kmh.coastal + ' coastal, ' + ctx.summary.policy_numbers.gust_nogo_kmh.city + ' city)' : 'no tours running'],
    ['t-short', guidesUsed + '<span class="of"> / 3</span>', 'guides working', out.spares.length ? out.spares.join(', ') + ' guide reassigned to the night tour' : 'no reassignment']
  ];
  $('tiles').innerHTML = tiles.map(t => '<div class="tile ' + t[0] + '"><div class="big">' + t[1] + '</div><div class="lab">' + t[2] + '</div><div class="s">' + (String(t[3]).indexOf('<') >= 0 ? t[3] : esc(t[3])) + '</div></div>').join('');
}

/* ---------- map ---------- */
function trendColour(c) { if (c === null || c === undefined) return '#4a6490'; return c <= -10 ? '#e5484d' : c <= -3 ? '#f5a524' : c >= 3 ? '#30a46c' : '#7d8fb0'; }
function notRunKind(r) { const t = (r.status && r.status.text) || ''; return r.guideOn === false ? 'no guide' : /below the minimum group/.test(t) ? 'below minimum group' : /bikes are available/.test(t) ? 'too few bikes' : 'not run'; }
function renderMap(out, ctx, refit) {
  if (refit === undefined) refit = true;
  if (typeof L === 'undefined') { $('map').innerHTML = '<p class="mute" style="padding:20px">The map could not load (no connection to the map library).</p>'; return; }
  if (!MAP) {
    MAP = L.map('map').setView([53.34, -6.2], 10);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors', maxZoom: 15 }).addTo(MAP);
    LAYER = L.layerGroup().addTo(MAP);
  }
  LAYER.clearLayers();
  const S = ctx.summary, hubIds = {}; out.results.forEach(r => { hubIds[r.unit.hub_station_id] = true; });
  const stById = {}; S.stations.forEach(s => { stById[s.id] = s; });
  const pts = [], mapped = {}, rmSel = S.route_map && S.route_map[SEL];
  if (rmSel) rmSel.stations.forEach(s => { mapped[s.id] = true; });
  S.stations.forEach(s => {
    if (s.dep_H1_2026 === null) return;
    const demand = MAPMODE === 'demand', isHub = hubIds[String(s.id)];
    L.circleMarker([s.lat, s.lon], { radius: (demand ? 3 + Math.sqrt(s.dep_H1_2026) * 2.6 : 3) + (mapped[s.id] ? 2 : 0), color: mapped[s.id] ? '#ffd166' : isHub ? '#fff' : '#0e1a2b', weight: mapped[s.id] ? 3 : isHub ? 2 : 1, fillColor: demand ? trendColour(s['change_vs_H1_2025_%']) : '#4a6490', fillOpacity: demand ? .85 : .5 })
      .bindTooltip(esc(s.name) + ' · ' + s.dep_H1_2026 + ' departures per hour (9-20h, Jan-Jun 2026)' + (s['change_vs_H1_2025_%'] !== null ? ' · ' + (s['change_vs_H1_2025_%'] > 0 ? '+' : '') + s['change_vs_H1_2025_%'] + '% vs 2025' : '')).addTo(LAYER);
  });
  const placed = {}; let westN = 0;
  sorted(out).forEach(r => {
    const u = r.unit, b = r.best, hub = stById[+u.hub_station_id];
    let ll = [u.lat, u.lon]; const key = ll.join(',');
    if (placed[key]) ll = [ll[0] + 0.006 * placed[key], ll[1] + 0.006 * placed[key]]; placed[key] = (placed[key] || 0) + 1;
    pts.push(ll);
    if (hub) { pts.push([hub.lat, hub.lon]); L.polyline([[hub.lat, hub.lon], ll], { color: '#38bdf8', weight: 2, dashArray: '3 5', opacity: .8 }).bindTooltip('Hub ' + esc(hub.name) + ' to ' + esc(nice(u.unit)) + ': ' + u.travel_mins + ' min').addTo(LAYER); }
    const run = r.status && r.status.code === 'RUN';
    const fill = MAPMODE === 'score' ? (b.window ? scoreColour(b.score) : '#6b7b85') : MAPMODE === 'demand' ? '#e8eef7' : LEVEL_COL[b.level];
    const radius = MAPMODE === 'demand' ? 7 : 13;
    const label = MAPMODE === 'score' ? esc(nice(u.unit)) + ' · ' + (b.window ? Math.round(b.score) : '-') : MAPMODE === 'demand' ? esc(nice(u.unit)) : esc(nice(u.unit)) + ' · ' + b.level + (run ? ' ▶' : (r.status && r.status.code === 'NOT-RUN' ? ' · ' + notRunKind(r) : ''));
    const pop = '<b>' + esc(nice(u.unit)) + '</b> (' + esc(u.region) + ')<br>' + esc(b.level) + (b.window ? ' · score ' + r1(b.score) + ' · ' + esc(b.window.startLocal) + ' to ' + esc(b.window.endLocal) : '') +
      '<br>' + esc(r.status ? r.status.text : '') + '<br>Bookings ' + u.bookings + ' · bikes ' + u.bikes + (hub ? '<br>Hub station: ' + esc(hub.name) : '');
    L.circleMarker(ll, { radius: radius, color: '#fff', weight: 2, dashArray: (!run && b.level !== 'NO-GO' && b.level !== 'NOT-OFFERED') ? '3 3' : null, fillColor: fill, fillOpacity: .95 })
      .bindPopup(pop).bindTooltip(label, { permanent: true, direction: ll[1] > -6.25 ? 'right' : 'left', offset: ll[1] > -6.25 ? [14, 0] : [-14, (westN++ - 1) * 26] }).on('click', () => select(u.unit)).addTo(LAYER);
  });
  const hubStars = Object.keys(hubIds).map(id => stById[+id]).filter(Boolean);
  hubStars.forEach(h => L.marker([h.lat, h.lon], { icon: L.divIcon({ className: 'pin', html: '<div style="color:#fff;font-size:16px;text-shadow:0 0 3px #000;width:22px;height:22px;text-align:center">★</div>', iconSize: [22, 22], iconAnchor: [11, 11] }), interactive: false }).addTo(LAYER));
  MAP.invalidateSize();
  const fit = MAPMODE === 'demand' ? S.stations.filter(s => s.dep_H1_2026 !== null).map(s => [s.lat, s.lon]) : pts;
  if (refit && fit.length) MAP.fitBounds(fit, { padding: [30, 30], maxZoom: MAPMODE === 'demand' ? 14 : 11 });
  $('legend').innerHTML = MAPMODE === 'demand'
    ? '<span><i style="background:#e5484d"></i>demand falling 10%+ vs 2025</span><span><i style="background:#f5a524"></i>falling 3-10%</span><span><i style="background:#7d8fb0"></i>steady</span><span><i style="background:#30a46c"></i>rising 3%+</span><span>Circle size = departures per hour (Dublinbikes, Jan-Jun 2026)' + src('S4') + '</span><span>★ hub station</span>'
    : MAPMODE === 'score' ? '<span><i style="background:' + scoreColour(55) + '"></i>low score</span><span><i style="background:' + scoreColour(85) + '"></i>85</span><span><i style="background:' + scoreColour(100) + '"></i>100</span><span>★ hub station · dashed blue = journey from hub (train-and-ride for coastal tours)</span>'
    : '<span><i style="background:#30a46c"></i>GO</span><span><i style="background:#f5a524"></i>GO-SHORT</span><span><i style="background:#e5484d"></i>NO-GO</span><span><i style="background:#6b7b85"></i>not offered</span><span>▶ = runs today · colour = weather level · dashed outline = weather allows it but the tour is not running: "not run" = the guide runs another tour, "no guide" = no guide in that region, "below minimum group" = too few bookings · ★ hub station</span>';
}
document.querySelectorAll('.seg button').forEach(b => b.onclick = () => { MAPMODE = b.dataset.mode; document.querySelectorAll('.seg button').forEach(x => x.classList.toggle('on', x === b)); if (OUT) renderMap(OUT, CTX, true); });

/* ---------- guide timeline ---------- */
function renderTimeline(out, ctx) {
  const lo = 600, hi = 1260, pos = m => ((m - lo) / (hi - lo) * 100).toFixed(2) + '%';
  const ticks = []; for (let m = lo; m <= hi; m += 60) ticks.push(m);
  const sm = sunsetMin(ctx);
  const mk = (m, cls, title) => (m >= lo && m <= hi) ? '<i class="mk ' + cls + '" style="left:' + pos(m) + '" title="' + esc(title) + '"></i>' : '';
  const lanes = GUIDES.map(g => {
    const mine = out.results.filter(r => r.unit.region === g[0] && r.status && r.status.code === 'RUN');
    const blocks = mine.map(r => {
      const a = toMin(r.best.window.startLocal), b = toMin(r.best.window.endLocal), prov = r.unit.type === 'night' && ctx.nowHour < 16;
      return '<button class="blk ' + esc(r.best.level) + (prov ? ' prov' : '') + '" style="left:' + pos(a) + ';width:' + ((b - a) / (hi - lo) * 100).toFixed(2) + '%" onclick="select(\'' + esc(r.unit.unit) + '\')" title="' + esc(nice(r.unit.unit)) + ' ' + esc(r.best.window.startLocal) + ' to ' + esc(r.best.window.endLocal) + ' · ' + esc(r.best.level) + ' · ' + r.status.riders + ' riders' + (prov ? ' · provisional until the 16:00 re-check' : '') + '">' + esc(nice(r.unit.unit)) + '</button>';
    }).join('');
    const off = out.guideOn[g[0]] === 0;
    return '<div class="lane"><div class="lhead"><b>' + g[1] + '</b>' + (off ? '<br><span class="chip">off</span>' : '') + '</div><div class="track">' + ticks.map(m => '<i class="tick" style="left:' + pos(m) + '"></i>').join('') + blocks + (mine.length || off ? '' : '<span class="mute small" style="position:absolute;left:10px;top:8px">no tour today</span>') + (sm ? mk(sm, 'sun', 'Sunset ' + minToStr(sm)) : '') + mk(960, 'rc', 'Re-check 16:00') + mk(ctx.nowMin, 'now', 'Now ' + ctx.nowLabel) + '</div></div>';
  }).join('');
  $('timeline').innerHTML = '<div class="axis"><div class="lhead"></div><div class="track">' + ticks.map(m => '<span class="tl" style="left:' + pos(m) + '">' + minToStr(m) + '</span>').join('') + '</div></div>' + lanes +
    '<div class="mute small" style="margin-top:6px">Green = GO · amber = GO-SHORT · dashed outline = provisional until the 16:00 re-check · <span style="color:#ffd166">▌</span> sunset · <span style="color:#8b7bd8">▌</span> re-check · white line = now</div>';
}

/* ---------- decision table and detail ---------- */
function renderPlan(out, ctx) {
  let h = '<tr><th>Tour</th><th>Slot</th><th>Level</th><th>Score</th><th>Riders</th><th>What happens and why</th></tr>';
  sorted(out).forEach(r => {
    const u = r.unit, b = r.best, st = r.status || {};
    const MODE_TXT = { long: 'full-length tour', short: '1.5-hour version', twilight: 'twilight tour' };
    const win = b.window ? (st.code === 'NOT-RUN' ? '<span class="mute">best slot:</span> ' : '') + esc(b.window.startLocal) + ' to ' + esc(b.window.endLocal) + (b.mode && b.mode !== 'night' ? ' <span class="mute">(' + esc(MODE_TXT[b.mode] || b.mode) + ')</span>' : '') : 'n/a';
    const tags = (r.rehearsedWeather || u.rehearsedResource ? '<span class="chip">REHEARSAL</span>' : '') + (u.type === 'night' && ctx.nowHour < 16 ? '<span class="chipw">provisional</span>' : '');
    const riders = st.code === 'RUN' ? st.riders + (st.waitlist ? ' <span class="mute">(+' + st.waitlist + ' waitlisted)</span>' : '') : '-';
    let why = esc(st.text || '');
    if (st.why) why += '<br><span class="mute">' + esc(st.why) + '</span>';
    if (b.reasons && b.reasons.length && st.code !== 'NO-GO') why += '<br><span class="mute">' + esc(b.reasons.join('; ')) + '</span>';
    h += '<tr class="row' + (SEL === u.unit ? ' sel' : '') + '" onclick="select(\'' + esc(u.unit) + '\')"><td><b>' + esc(nice(u.unit)) + '</b>' + tags + '<br><span class="mute small">' + esc(u.region) + '</span></td><td>' + win + '</td><td>' + pill(b.level) + '</td><td>' + (b.window ? nn(r1(b.score), '', 'S1', 'S4', 'S5') : '-') + '</td><td>' + riders + '</td><td class="small">' + why + '</td></tr>';
  });
  $('plan').innerHTML = h;
}

function detailChart(r, ctx) {
  const P = ctx.summary.policy_numbers, F = ctx.summary.weather_factors, fc = ctx.forecasts[r.unit.unit];
  if (!fc) return '';
  const rw = rehearsalOf(r), g = E.hourGrid(r.unit, fc, F, P, Object.keys(rw).length ? rw : null, 10, 21);
  if (!g.length) return '';
  const W = 440, H = 190, L0 = 30, R0 = 8, T0 = 8, B0 = 26, iw = W - L0 - R0, ih = H - T0 - B0;
  const X = i => L0 + (i + .5) * iw / g.length, Y = v => T0 + ih - Math.max(0, Math.min(100, v)) / 100 * ih;
  const gustY = v => T0 + ih - Math.min(80, v) / 80 * ih;
  let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto">';
  if (r.best.window) {
    const a = toMin(r.best.window.startLocal) / 60, b = toMin(r.best.window.endLocal) / 60;
    const x0 = L0 + (a - 10) * iw / g.length, x1 = L0 + (b - 10) * iw / g.length;
    s += '<rect x="' + x0.toFixed(1) + '" y="' + T0 + '" width="' + (x1 - x0).toFixed(1) + '" height="' + ih + '" fill="#6ea8fe" opacity=".14"/>';
  }
  [[P.go_at_or_above, '#30a46c'], [P.go_short_from, '#f5a524']].forEach(l => { s += '<line x1="' + L0 + '" x2="' + (W - R0) + '" y1="' + Y(l[0]) + '" y2="' + Y(l[0]) + '" stroke="' + l[1] + '" stroke-dasharray="4 3" opacity=".7"/><text x="2" y="' + (Y(l[0]) + 4) + '">' + l[0] + '</text>'; });
  g.forEach((x, i) => { s += '<rect x="' + (X(i) - 7).toFixed(1) + '" y="' + gustY(x.e.gust).toFixed(1) + '" width="14" height="' + (T0 + ih - gustY(x.e.gust)).toFixed(1) + '" fill="#93a4bd" opacity=".35"/>'; });
  const gl = g[0].gustLimit; s += '<line x1="' + L0 + '" x2="' + (W - R0) + '" y1="' + gustY(gl) + '" y2="' + gustY(gl) + '" stroke="#e5484d" stroke-dasharray="2 3"/><text x="' + (W - 120) + '" y="' + (gustY(gl) - 3) + '" style="fill:#e5484d">gust limit ' + gl + '</text>';
  s += '<path d="' + g.map((x, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ',' + Y(x.score).toFixed(1)).join('') + '" fill="none" stroke="#e8eef7" stroke-width="2.2"/>';
  g.forEach((x, i) => { s += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(x.score).toFixed(1) + '" r="3.5" fill="' + (x.flags.length ? '#e5484d' : scoreColour(x.score)) + '" stroke="#0e1a2b"/>'; if (i % 2 === 0) s += '<text x="' + X(i) + '" y="' + (H - 8) + '" text-anchor="middle">' + pad(x.h) + '</text>'; });
  return s + '</svg><div class="mute small">White line = weather score by hour · grey bars = gusts (km/h) · red dot = a safety override fires · shaded = chosen window</div>';
}

function renderDetail(out, ctx) {
  const r = out.results.find(x => x.unit.unit === SEL) || sorted(out)[0]; SEL = r.unit.unit;
  const u = r.unit, b = r.best, st = r.status || {};
  const kv = (k, v) => '<div class="kv"><div class="k">' + k + '</div><div class="v">' + v + '</div></div>';
  const hub = ctx.summary.hubs[u.region];
  let h = '<h2>' + esc(nice(u.unit)) + ' ' + pill(b.level) + (r.rehearsedWeather || u.rehearsedResource ? '<span class="chip">REHEARSAL</span>' : '') + '</h2>';
  if (b.reasons && b.reasons.length) h += '<div class="flagbox"><b>Why:</b> ' + b.reasons.map(esc).join('<br>') + '</div>';
  h += '<p class="small">' + esc(st.text || '') + (st.why ? ' ' + esc(st.why) : '') + '</p>' + detailChart(r, ctx);
  h += '<h3>Inputs</h3><div class="kvs">' + kv('Bookings / min group', nn(u.bookings, ' / ' + u.min_group, 'S3')) + kv('Bikes at hub', nn(u.bikes, '', 'S3')) + kv('Tour length', nn(u.tour_hours, ' h', 'S3')) + kv('Journey from hub', nn(u.travel_mins, ' min', 'S3')) + '</div>';
  const rm = ctx.summary.route_map && ctx.summary.route_map[u.unit];
  if (rm) {
    h += '<h3>Stations mapped to this route</h3>';
    if (rm.n_stations) h += '<p class="small">Rule: stations ' + esc(rm.rule) + ' of the start point. <b>' + rm.n_stations + ' stations</b>, mean ' + nn(rm.mean_departures_per_hour_H1_2026, ' departures per hour', 'S4') + ' (Jan-Jun 2026). Nearest: ' + esc(rm.nearest.name) + ', ' + rm.nearest.km + ' km. Ringed in yellow on the map.</p><p class="mute small">' + rm.stations.slice(0, 8).map(s => esc(s.name) + ' ' + s.km + ' km').join(' · ') + (rm.n_stations > 8 ? ' · and ' + (rm.n_stations - 8) + ' more' : '') + '</p>';
    else h += '<p class="small">No Dublinbikes station within 3 km (nearest: ' + esc(rm.nearest.name) + ', ' + rm.nearest.km + ' km). <b>For this route the big data supports the weather response only, not local ridership.</b></p>';
  }
  if (hub) h += '<p class="small">Guide hub: ' + esc(hub.station_name) + ' (id ' + hub.station_id + '), ' + nn(hub.mean_departures_per_hour_9_20h_H1_2026, ' departures per hour', 'S4') + ' (9-20h, Jan-Jun 2026), ' + nn(hub.trend_H1_2026_vs_H1_2025['change_%'] + '%', '', 'S4') + ' against the same months in 2025.</p>';
  if (u.notes) h += '<p class="small"><b>Note in the Sheet:</b> ' + esc(u.notes) + '</p>';
  $('detail').innerHTML = h;
}
window.select = unit => { SEL = unit; if (OUT) { renderPlan(OUT, CTX); renderDetail(OUT, CTX); renderMap(OUT, CTX, false); document.getElementById('detail').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } };

/* ---------- hour heat table ---------- */
function renderHeat(out, ctx) {
  const P = ctx.summary.policy_numbers, F = ctx.summary.weather_factors, hrs = []; for (let h = 10; h <= 21; h++) hrs.push(h);
  let t = '<tr><th>Tour</th>' + hrs.map(h => '<th>' + pad(h) + '</th>').join('') + '</tr>';
  sorted(out).forEach(r => {
    const fc = ctx.forecasts[r.unit.unit]; if (!fc) return;
    const rw = rehearsalOf(r), g = E.hourGrid(r.unit, fc, F, P, Object.keys(rw).length ? rw : null, 10, 21), by = {}; g.forEach(x => { by[x.h] = x; });
    const a = r.best.window ? toMin(r.best.window.startLocal) : null, b = r.best.window ? toMin(r.best.window.endLocal) : null;
    t += '<tr><td><b>' + esc(nice(r.unit.unit)) + '</b></td>' + hrs.map(h => {
      const x = by[h]; if (!x) return '<td><span class="hc miss">-</span></td>';
      const inW = a !== null && h * 60 >= a && h * 60 < b;
      const tip = nice(r.unit.unit) + ' ' + pad(h) + ':00 · rain ' + x.e.rain + ' mm/h · wind ' + x.e.wind + ' · gust ' + x.e.gust + ' km/h · ' + x.e.temp + '°C' + (x.e.vis !== null && x.e.vis !== undefined ? ' · visibility ' + Math.round(x.e.vis) + ' m' : '') + (x.e.dark ? ' · after dark' : '') + (x.flags.length ? ' · OVERRIDE: ' + x.flags.join(', ') : '');
      return '<td><span class="hc' + (x.flags.length ? ' x' : '') + (inW ? ' in' : '') + '" style="background:' + scoreColour(x.score) + '" title="' + esc(tip) + '">' + (x.flags.length ? '✕' : Math.round(x.score)) + '</span></td>';
    }).join('') + '</tr>';
  });
  $('heat').innerHTML = t;
}

/* ---------- resources and flags ---------- */
function renderResources(out, ctx) {
  const P = ctx.summary.policy_numbers, regions = ['south', 'north', 'city'];
  const bikes = regions.reduce((x, rg) => x + (out.hubBikes[rg] || 0), 0), guidesOn = regions.filter(rg => out.guideOn[rg] !== 0).length;
  const running = out.results.filter(r => r.status && r.status.code === 'RUN').length, riders = out.results.reduce((x, r) => x + ((r.status && r.status.riders) || 0), 0);
  $('resbox').innerHTML = '<div class="insight"><b class="q">Resources (all values on this page are fictional)</b>' +
    'Guides: <b>' + guidesOn + ' of 3</b> working today (one per region). Bikes: <b>' + bikes + '</b> at the hubs (up to ' + P.bikes_per_hub + ' per hub, ' + (3 * P.bikes_per_hub) + ' in all). Minimum group: <b>' + P.min_group + '</b>. ' +
    'Tours per day, at most: <b>' + (out.winter ? '5 in winter time (South 1, North 1, City 3: Phoenix Park, Twilight, City-by-Night)' : '4 in summer time (South 1, North 1, City 2)') + '</b>. Today: <b>' + running + ' running</b>, ' + riders + ' rider places used.' +
    '<div class="k"><b>If the weather, a note or a guide away allows fewer tours than are booked:</b> (1) a scheduled tour that is GO runs as planned; (2) otherwise each guide runs the highest-scoring destination in their region, and scores within ' + P.tie_margin_points + ' points go to the tour with most bookings (up to the bikes at the hub); (3) then the shorter journey; (4) bookings above the bikes at the hub are waitlisted; (5) customers of tours that do not run are offered the next tour or a refund by the Operations Manager.</div></div>';
  const flags = [];
  sorted(out).forEach(r => {
    const u = r.unit, f = [], st = r.status || {};
    if (out.guideOn[u.region] === 0) f.push({ s: 'high', t: 'The ' + u.region + ' guide is not available today.' });
    if (u.bookings < u.min_group && r.best.level !== 'NOT-OFFERED') f.push({ s: 'medium', t: 'Bookings (' + u.bookings + ') are below the minimum group (' + u.min_group + ').' });
    if (u.bikes < u.min_group) f.push({ s: 'high', t: 'Only ' + u.bikes + ' bikes at the hub, below the minimum group.' });
    if (st.waitlist) f.push({ s: 'medium', t: st.waitlist + ' booking(s) waitlisted: the hub has ' + u.bikes + ' bikes.' });
    if (u.notes) f.push({ s: r.noteFlag ? 'high' : 'medium', t: 'Note in the Sheet: ' + u.notes + (r.noteFlag ? ' (switches the tour to NO-GO)' : '') });
    if (f.length) flags.push({ unit: u.unit, level: r.best.level, f: f });
  });
  Object.keys(ctx.summary.hubs).forEach(k => { const h = ctx.summary.hubs[k], c = h.trend_H1_2026_vs_H1_2025['change_%']; if (c <= -10) flags.push({ unit: 'hub ' + k + ' (' + h.station_name + ')', level: null, f: [{ s: 'medium', t: 'Big data: demand at this hub station is down ' + Math.abs(c) + '% against the same months of 2025 (network ' + ctx.summary.network.trend_H1_2026_vs_H1_2025['change_%'] + '%).' }] }); });
  $('gaps').innerHTML = flags.length ? flags.map(g => { const sev = g.f.some(x => x.s === 'high') ? 'high' : 'medium'; return '<div class="gap ' + sev + '"><div style="font-size:20px">' + (sev === 'high' ? '🔴' : '🟠') + '</div><div><b>' + esc(nice(g.unit)) + '</b> ' + (g.level ? pill(g.level) : '') + '<ul>' + g.f.map(x => '<li>' + esc(x.t) + '</li>').join('') + '</ul></div></div>'; }).join('') : '<p class="mute">No resource flags today.</p>';
  let t = '<tr><th>Tour</th><th>Guide</th><th>Bookings</th><th>Min group</th><th>Bikes</th><th>Riders</th><th>Waitlist</th></tr>';
  sorted(out).forEach(r => { const u = r.unit, st = r.status || {}; t += '<tr><td><b>' + esc(nice(u.unit)) + '</b></td><td>' + esc(u.region) + (out.guideOn[u.region] === 0 ? ' <span class="chip">off</span>' : '') + '</td><td class="' + (u.bookings < u.min_group ? 'low' : '') + '">' + u.bookings + '</td><td>' + u.min_group + '</td><td class="' + (u.bikes < u.min_group ? 'zero' : '') + '">' + u.bikes + '</td><td>' + (st.code === 'RUN' ? st.riders : '-') + '</td><td>' + (st.waitlist || '-') + '</td></tr>'; });
  $('restab').innerHTML = t;
}

/* ---------- decision log ---------- */
const LOGK = 'tourwatch_decisions';
function renderLog(out) {
  const log = JSON.parse(localStorage.getItem(LOGK) || '[]');
  const summary = sorted(out).filter(r => r.status && r.status.code === 'RUN').map(r => nice(r.unit.unit) + ' ' + r.best.window.startLocal).join(', ') || 'no tours';
  $('logcard').innerHTML = '<h2>Coordinator decision <span class="chipw">you decide</span></h2><p class="mute small">Tool recommends: <b>' + esc(summary) + '</b>. Record your decision. It is saved in this browser only and can be exported.</p>' +
    '<input id="who" placeholder="Your name"><textarea id="why" rows="2" placeholder="Reason (required if you override)"></textarea><button class="act ok" id="acc">Accept recommendation</button><button class="act ov" id="ovr">Override</button><button class="act" id="exp">Export log</button>' +
    '<div class="mute small" style="margin-top:8px">' + log.slice(-5).reverse().map(e => esc(new Date(e.time).toLocaleString('en-IE')) + ' · ' + esc(e.who || '?') + ' · ' + esc(e.action) + (e.reason ? ' · ' + esc(e.reason) : '')).join('<br>') + '</div>';
  const save = action => {
    if (action === 'OVERRIDE' && !$('why').value.trim()) return alert('Please give a reason for the override.');
    log.push({ time: new Date().toISOString(), who: $('who').value, action: action, tool: summary, reason: $('why').value, sheet_read: CTX.nowLabel });
    localStorage.setItem(LOGK, JSON.stringify(log)); renderLog(out);
  };
  $('acc').onclick = () => save('ACCEPT'); $('ovr').onclick = () => save('OVERRIDE');
  $('exp').onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(log, null, 1)], { type: 'application/json' })); a.download = 'tourwatch_decisions.json'; a.click(); };
}

/* ---------- working ---------- */
function renderWorking(out, ctx) {
  let h = '<small class="mute">Read ' + esc(ctx.nowLabel) + ' Dublin time. Forecast: Open-Meteo' + src('S1') + '. Sheet' + src('S3') + '. Factors and thresholds: stored summary' + src('S4') + '. Rules: Decision Policy' + src('S5') + '.</small>';
  sorted(out).forEach(r => {
    const u = r.unit;
    h += '<details><summary>' + esc(nice(u.unit)) + ': ' + esc(r.best.level) + (r.best.window ? ' at ' + esc(r.best.window.startLocal) : '') + '</summary>';
    r.slots.forEach(s => {
      h += '<p class="small"><strong>' + pad(s.slot) + ':00 slot' + (s.mode && s.mode !== 'night' ? ' (' + esc(s.mode) + ' tour)' : '') + ':</strong> ' + pill(s.level) + ' score ' + (s.window ? r1(s.score) : '-') + (s.reasons && s.reasons.length ? ' <span class="mute">(' + esc(s.reasons.join('; ')) + ')</span>' : '') + '</p>';
      if (s.window) {
        h += '<div class="tw"><table><tr><th>Hour</th><th>Rain mm/h</th><th>Wind km/h</th><th>Gust km/h</th><th>Temp °C</th><th>Visibility m</th><th>After dark</th><th>Factors rain × wind × temp × dark</th><th>Hour score</th></tr>';
        s.window.hours.forEach(x => { h += '<tr><td>' + esc(x.local) + '</td><td>' + esc(x.rain) + '</td><td>' + esc(x.wind) + '</td><td>' + esc(x.gust) + '</td><td>' + esc(x.temp) + '</td><td>' + (x.vis === null || x.vis === undefined ? 'n/a' : Math.round(x.vis)) + '</td><td>' + (x.dark ? 'yes' : 'no') + '</td><td>' + [x.f_rain, x.f_wind, x.f_temp, x.f_dark].join(' × ') + '</td><td>' + r1(x.score) + '</td></tr>'; });
        h += '</table></div><p class="mute small">Window ' + esc(s.window.startLocal) + ' to ' + esc(s.window.endLocal) + ', average ' + r1(s.window.score) + '. ' + (r.rehearsedWeather ? '<b>REHEARSAL values from the Sheet.</b>' : 'Open-Meteo forecast read at ' + esc(ctx.nowLabel) + '.') + '</p>';
      }
    });
    h += '</details>';
  });
  $('working').innerHTML = h;
}

/* ---------- season tab ---------- */
const EFFECT_LABELS = [['rain_band_drizzle', 'Drizzle (0.05-0.5 mm/h)'], ['rain_band_light', 'Light rain (0.5-2)'], ['rain_band_heavy', 'Heavy rain (over 2)'], ['wind_band_breezy15-25', 'Wind 15-25 km/h'], ['wind_band_windy25-35', 'Wind 25-35 km/h'], ['wind_band_strong>35', 'Wind over 35 km/h'], ['temp_band_<5', 'Under 5°C'], ['temp_band_5-10', '5-10°C'], ['temp_band_>15', 'Over 15°C'], ['dark', 'After dark']];
function effectsChart(S) {
  const W = 680, rowH = 28, H = EFFECT_LABELS.length * rowH + 30, x0 = 190, sc = v => x0 + (v + 40) / 55 * (W - x0 - 60);
  let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto">';
  [-30, -20, -10, 0, 10].forEach(v => { s += '<line x1="' + sc(v) + '" x2="' + sc(v) + '" y1="4" y2="' + (H - 22) + '" stroke="' + (v === 0 ? '#93a4bd' : '#27395a') + '"/><text x="' + sc(v) + '" y="' + (H - 6) + '" text-anchor="middle">' + v + '%</text>'; });
  EFFECT_LABELS.forEach((e, i) => {
    const v = S.weather_effects_percent_lo_est_hi[e[0]]; if (!v) return; const y = 10 + i * rowH, col = v[1] < 0 ? '#e5484d' : '#30a46c';
    s += '<text x="' + (x0 - 8) + '" y="' + (y + 14) + '" text-anchor="end">' + e[1] + '</text><rect x="' + Math.min(sc(0), sc(v[1])) + '" y="' + (y + 3) + '" width="' + Math.abs(sc(v[1]) - sc(0)) + '" height="16" fill="' + col + '" opacity=".85"/>' +
      '<line x1="' + sc(v[0]) + '" x2="' + sc(v[2]) + '" y1="' + (y + 11) + '" y2="' + (y + 11) + '" stroke="#e8eef7" stroke-width="2"/><text x="' + (sc(Math.max(v[2], 0)) + 6) + '" y="' + (y + 15) + '">' + (v[1] > 0 ? '+' : '') + v[1] + '%</text>';
  });
  return s + '</svg>';
}
function lineChart(series, w, h) {
  const xs = series[0].pts.map(p => p[0]), ymax = Math.max(...series.flatMap(s => s.pts.map(p => p[1]))) * 1.1, L0 = 34, T0 = 8, B0 = 22, R0 = 10;
  const X = x => L0 + (x - xs[0]) / (xs[xs.length - 1] - xs[0]) * (w - L0 - R0), Y = y => T0 + (h - T0 - B0) * (1 - y / ymax);
  let s = '<svg viewBox="0 0 ' + w + ' ' + h + '" style="width:100%;height:auto">';
  for (let g = 0; g <= 4; g++) { const v = ymax * g / 4; s += '<line x1="' + L0 + '" x2="' + (w - R0) + '" y1="' + Y(v) + '" y2="' + Y(v) + '" stroke="#27395a"/><text x="2" y="' + (Y(v) + 4) + '">' + v.toFixed(1) + '</text>'; }
  xs.forEach((x, i) => { if (i % 2 === 0) s += '<text x="' + X(x) + '" y="' + (h - 6) + '" text-anchor="middle">' + pad(x) + '</text>'; });
  series.forEach(se => { s += '<path d="' + se.pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join('') + '" fill="none" stroke="' + se.col + '" stroke-width="2.4"/>'; });
  const leg = series.map((se, i) => '<span style="color:' + se.col + '">● ' + se.name + '</span>').join('&nbsp;&nbsp;');
  return s + '</svg><div class="small">' + leg + '</div>';
}
function monthlyChart(S) {
  const ms = S.monthly_series.slice().sort((a, b) => a.month.localeCompare(b.month)), W = 760, H = 200, L0 = 30, mx = Math.max(...ms.map(m => m.dps)) * 1.1, bw = (W - L0 - 8) / ms.length;
  let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto">';
  ms.forEach((m, i) => { const hh = (H - 34) * m.dps / mx, x = L0 + i * bw; s += '<rect x="' + (x + 1).toFixed(1) + '" y="' + (H - 22 - hh).toFixed(1) + '" width="' + (bw - 2).toFixed(1) + '" height="' + hh.toFixed(1) + '" fill="' + (m.era === '5min' ? '#6ea8fe' : '#8b7bd8') + '"><title>' + m.month + ': ' + m.dps + ' departures per station-hour (' + m.era + ' era)</title></rect>'; if (m.month.slice(5) === '01') s += '<text x="' + x + '" y="' + (H - 6) + '">' + m.month.slice(0, 4) + '</text>'; });
  return s + '</svg><div class="small"><span style="color:#8b7bd8">● 30-minute era (counts about 60% of movements)</span>&nbsp;&nbsp;<span style="color:#6ea8fe">● 5-minute era</span> · gaps = months the publisher did not release</div>';
}
function hubTrendChart(S) {
  const items = [['Network', S.network.trend_H1_2026_vs_H1_2025['change_%']]].concat(Object.keys(S.hubs).map(k => [S.hubs[k].station_name + ' (' + k + ' hub)', S.hubs[k].trend_H1_2026_vs_H1_2025['change_%']]));
  const W = 560, rowH = 30, H = items.length * rowH + 14, x0 = 200, sc = v => x0 + (v + 20) / 25 * (W - x0 - 40);
  let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" style="width:100%;height:auto"><line x1="' + sc(0) + '" x2="' + sc(0) + '" y1="2" y2="' + (H - 6) + '" stroke="#93a4bd"/>';
  items.forEach((it, i) => { const y = 8 + i * rowH; s += '<text x="' + (x0 - 8) + '" y="' + (y + 14) + '" text-anchor="end">' + esc(it[0]) + '</text><rect x="' + Math.min(sc(0), sc(it[1])) + '" y="' + (y + 3) + '" width="' + Math.abs(sc(it[1]) - sc(0)) + '" height="16" fill="' + (it[1] < 0 ? '#e5484d' : '#30a46c') + '"/><text x="' + (it[1] < 0 ? sc(it[1]) - 6 : sc(it[1]) + 6) + '" y="' + (y + 15) + '" text-anchor="' + (it[1] < 0 ? 'end' : 'start') + '">' + (it[1] > 0 ? '+' : '') + it[1] + '%</text>'; });
  return s + '</svg>';
}
function calendarTable(S) {
  const P = S.policy_numbers, sch = P.season_schedule, buf = P.daylight_buffer_minutes;
  const rows = [['12:00 long (winter only)', c => c.winter_time ? ok(c, 12 + 3) : na()], ['14:00', c => c.winter_time ? ok(c, 14 + 1.5) : ok(c, 14 + 3)], ['16:00 day tour', c => c.winter_time ? ok(c, 16 + 1.5) : ok(c, 16 + 3)], ['16:00 Phoenix Park Twilight (winter only)', c => c.winter_time ? '<td><span class="hc" style="background:#8b7bd8;color:#fff">✓</span></td>' : na()], ['18:00 / 20:00 City-by-Night', c => '<td><span class="hc" style="background:#8b7bd8;color:#fff">✓</span></td>']];
  function ok(c, endH) { const good = endH * 60 <= c.sunset_min - buf; return '<td><span class="hc" style="background:' + (good ? '#30a46c' : '#e5484d') + ';color:#fff" title="ends ' + minToStr(Math.round(endH * 60)) + ', sunset ' + minToStr(c.sunset_min) + '">' + (good ? '✓' : '✕') + '</span></td>'; }
  function na() { return '<td><span class="hc miss">-</span></td>'; }
  let t = '<tr><th>Slot</th>' + S.season_calendar.map(c => '<th title="' + (c.winter_time ? 'winter time (GMT)' : 'summer time (IST)') + '" style="font-size:10.5px;' + (c.winter_time ? '' : 'color:#ffd166') + '">' + c.label.replace(' ', '<br>') + '</th>').join('') + '</tr>';
  rows.forEach(r => { t += '<tr><td>' + r[0] + '</td>' + S.season_calendar.map(c => r[1](c)).join('') + '</tr>'; });
  t += '<tr><td class="mute">Sunset (local)</td>' + S.season_calendar.map(c => '<td class="mute" style="font-size:10.5px">' + minToStr(c.sunset_min) + '</td>').join('') + '</tr>';
  return '<div class="tw"><table class="heat">' + t + '</table></div><p class="mute small">✓ = the daylight rule is met (a 3-hour coastal tour in summer, 3 hours at noon and 1.5 hours at 14:00 and 16:00 in winter; finish 30 minutes before sunset). ✕ = daylight blocks it. Purple = lit-by-design low-light tours. Yellow column headings = summer time. Sunset: Open-Meteo, averaged 2022 to 2025' + src('S1', 'S4') + '.</p>';
}
function darkTable(S) {
  const d = S.dark_share_by_month_and_hour, hrs = [14, 16, 18, 20], mn = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  let t = '<tr><th>Hour</th>' + mn.map(m => '<th>' + m + '</th>').join('') + '</tr>';
  hrs.forEach(h => { t += '<tr><td>' + pad(h) + ':00</td>' + mn.map((m, i) => { const v = d[i + 1][h]; return '<td><span class="hc" style="background:hsl(' + (250 - v * 20) + ',' + (30 + v * 40) + '%,' + (70 - v * 35) + '%);color:' + (v > .5 ? '#fff' : '#0e1a2b') + '">' + Math.round(v * 100) + '%</span></td>'; }).join('') + '</tr>'; });
  return '<div class="tw"><table class="heat">' + t + '</table></div><p class="mute small">Share of days on which the hour starts after sunset, local time, 5-minute era' + src('S4') + '.</p>';
}

let NUMCOND = 0;
const NUMCONDS = [['Mild, daylight', { temp: 12, dark: false }], ['Cold (under 5 C)', { temp: 4, dark: false }], ['After dark', { temp: 12, dark: true }], ['Cold and after dark', { temp: 4, dark: true }]];
function numbersTable(S, i) {
  const F = S.weather_factors, P = S.policy_numbers, cond = NUMCONDS[i][1];
  const rains = [['Dry', 0], ['Drizzle (0.05-0.5 mm/h)', 0.3], ['Light rain (0.5-2 mm/h)', 1], ['Heavy rain (over 2 mm/h)', 3]];
  const winds = [['Wind under 15 km/h', 10], ['15-25', 20], ['25-35', 30], ['35-44', 40], ['45 or more', 50]];
  let t = '<tr><th></th>' + winds.map(w => '<th>' + w[0] + '</th>').join('') + '</tr>';
  rains.forEach(r => {
    t += '<tr><td><b>' + r[0] + '</b></td>' + winds.map(w => {
      const c = E.cellAction({ rain: r[1], wind: w[1], temp: cond.temp, dark: cond.dark }, F, P);
      const lab = c.override.length ? 'cancel' : c.level === 'GO' ? 'GO' : c.level === 'GO-SHORT' ? 'shorten' : 'cancel';
      const colr = c.level === 'GO' ? '#30a46c' : c.level === 'GO-SHORT' ? '#f5a524' : '#e5484d';
      return '<td><span class="hc" style="background:' + colr + ';color:' + (c.level === 'GO-SHORT' ? '#1d1d1d' : '#fff') + '" title="' + (c.override.length ? 'safety override: ' + c.override.join(', ') : 'score ' + c.score.toFixed(1)) + '">' + (c.override.length ? '✕ ' + lab : Math.round(c.score) + ' ' + lab) + '</span></td>';
    }).join('') + '</tr>';
  });
  return t;
}
window.setCond = i => { NUMCOND = i; $('numtab').innerHTML = numbersTable(CTX.summary, i); document.querySelectorAll('.condbtn').forEach((b, k) => b.classList.toggle('on', k === i)); };
function numbersCard(S) {
  const P = S.policy_numbers;
  return '<div class="card"><h2>What "too wet or windy" means in numbers' + src('S4', 'S5') + '</h2><p class="mute small">Score = 100 × the product of the factors (rain, mean wind, temperature, after dark). <b>GO</b> is 85 or more, <b>shorten</b> (GO-SHORT) is 70 to 84, <b>cancel</b> is below 70, and a safety override always cancels: rain over ' + P.rain_nogo_mm_per_h + ' mm/h, mean wind ' + P.mean_wind_nogo_kmh + ' km/h or more, gusts ' + P.gust_nogo_kmh.coastal + ' km/h or more on coastal tours (' + P.gust_nogo_kmh.city + ' in the city).</p>' +
    '<div class="seg" style="margin-bottom:8px">' + NUMCONDS.map((c, k) => '<button class="condbtn' + (k === 0 ? ' on' : '') + '" onclick="setCond(' + k + ')">' + c[0] + '</button>').join('') + '</div>' +
    '<div class="tw"><table class="heat" id="numtab">' + numbersTable(S, 0) + '</table></div>' +
    '<p class="mute small"><b>Reroute:</b> when a scheduled tour is shortened or cancelled, its region\'s guide runs the best-scoring other destination in that region (Bray, then Killiney or South Bull Wall; Howth, then Portmarnock or Dollymount). Scores within ' + P.tie_margin_points + ' points are settled by bookings. <b>Evidence:</b> the factors come from Dublinbikes demand joined to past weather; the cancel limits are operator precautions. <b>Test:</b> in 5 years of hours, demand was 0.92 of ideal in GO hours, 0.80 in GO-SHORT and 0.63 in NO-GO hours (5-minute era); 0.94, 0.84 and 0.70 in the independent 30-minute era. Cold or dark can move a tour down a level.</p></div>';
}
function renderSeason(ctx) {
  const S = ctx.summary, w = S.network.hourly_profile_weekday, we = S.network.hourly_profile_weekend;
  const hrs = Object.keys(w).map(Number);
  $('season').innerHTML = numbersCard(S) +
    '<div class="card"><h2>What the big data says about weather <span class="mute" style="font-weight:400;font-size:13px">· controlled effects on cycling demand (5-minute era, ' + S.coverage.raw_rows_5min_era.toLocaleString('en-IE') + ' raw rows)' + src('S4') + '</span></h2>' + effectsChart(S) +
    '<p class="mute small">Bars = effect on departures per station-hour against a dry, calm, 10-15°C daylight hour, with hour, weekday, month and year held constant. White whisker = 95% range. These are public-bike riders in the city: a proxy for tour demand, not bookings. Gusts: 40-70 km/h cost about 5-7%; over 70 km/h cost ' + S.gust_effects_percent['gust_band_>70'][1] + '%.</p></div>' +
    '<div class="grid"><div class="card"><h2>Hour of day: weekday against weekend' + src('S4') + '</h2>' + lineChart([{ name: 'Weekday', col: '#6ea8fe', pts: hrs.map(h => [h, w[h]]) }, { name: 'Weekend', col: '#f5a524', pts: hrs.map(h => [h, we[h]]) }], 520, 220) + '<p class="mute small">Departures per station-hour (local time). Weekday peaks are commuting; weekends are a flat leisure plateau from 11:00 to 16:00, which is the hours that matter for tours.</p></div>' +
    '<div class="card"><h2>Is demand rising or falling? Like for like' + src('S4') + '</h2>' + hubTrendChart(S) + '<p class="mute small">Jan-Jun 2026 against Jan-Jun 2025, 9-20h. Matching months only: whole-year averages are misleading because 2024 starts in May and 2026 ends in June.</p></div></div>' +
    '<div class="card"><h2>Seasonality across five years' + src('S4') + '</h2>' + monthlyChart(S) + '</div>' +
    '<div class="card"><h2>Season calendar: when each tour can run in daylight</h2>' + calendarTable(S) + '</div>' +
    '<div class="card"><h2>How often each tour hour is after dark</h2>' + darkTable(S) + '</div>' +
    '<div class="card"><h2>Insight register</h2>' + S.insight_register.map(i => '<div class="insight"><b class="q">' + i.id + '. ' + esc(i.question) + '</b>' + esc(i.answer) + '<div class="k"><b>Check:</b> ' + esc(i.check) + '</div><div class="k"><b>Changes in the decision:</b> ' + esc(i.changes) + '</div></div>').join('') + '</div>';
}

/* ---------- method tab ---------- */
const fl = o => Object.keys(o).map(k => esc(k) + ' → <b>' + o[k] + '</b>').join(' · ');
function policyHtml(t) { return esc(t).replace(/^# (.*)$/m, '<b style="font-size:16px">$1</b>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\*(.+?)\*/g, '<i>$1</i>').replace(/`(.+?)`/g, '<code>$1</code>'); }
function renderMethod(ctx) {
  const S = ctx.summary, P = S.policy_numbers, F = S.weather_factors, cov = S.coverage;
  $('method').innerHTML =
    '<div class="card"><h2>How it works</h2><p>Tour Coordinator → this page → <b>Google Sheet</b> (read live) + <b>Open-Meteo forecast</b> (live) + <b>Met Éireann warnings</b> (live) + stored <b>Dublinbikes x weather summary</b> → code applies the Decision Policy → an <b>AI model</b> (key held only in a server-side Worker, never in this page) explains the results. Code computes; the AI explains.</p></div>' +
    '<div class="card"><h2>Source records</h2><div class="tw"><table><tr><th></th><th>Source (what it is)</th><th>Publisher and address (dataset page, not a file)</th><th>Licence or attribution</th><th>Fields used</th><th>Updates</th></tr>' +
    '<tr><td>S1</td><td>Open-Meteo weather forecast</td><td>Open-Meteo.com · https://open-meteo.com · API: https://api.open-meteo.com/v1/forecast</td><td>CC BY 4.0, attribution to Open-Meteo.com</td><td>temperature_2m, precipitation, wind_speed_10m, wind_gusts_10m, visibility (hourly); sunrise, sunset (daily)</td><td>hourly; read at every question</td></tr>' +
    '<tr><td>S2</td><td>Weather warnings, Ireland</td><td>Met Éireann · https://www.met.ie/Open_Data/json/warning_IRELAND.json (description: https://www.met.ie/Open_Data/Warnings/Met_Eireann_Warning_description_June2020.pdf)</td><td>CC BY 4.0 plus: warning text must not be altered and must be kept current</td><td>level, type, regions (county codes), onset, expiry, headline, description</td><td>every 60 seconds; read at every question</td></tr>' +
    '<tr><td>S3</td><td>Tours, bookings, guides, bikes (fictional)</td><td>Our own Google Sheet (published CSV link, shared view-only with the lecturer)</td><td>Fictional data</td><td>18 columns, one row per tour option (see the data dictionary)</td><td>whenever a cell is edited; read at every question</td></tr>' +
    '<tr><td>S4a</td><td><b>Big dataset:</b> Dublinbikes station status history, ' + cov.raw_rows_total.toLocaleString('en-IE') + ' rows in ' + cov.files_used + ' monthly files (the portal lists ' + (cov.files_used + cov.skipped_or_empty_files.length) + '; ' + cov.skipped_or_empty_files.length + ' empty stubs skipped), ' + cov.first_month + ' to ' + cov.last_month + '</td><td>Dublin City Council / Smart Dublin · dataset page ' + esc(S.sources.big_data.link) + ' (also https://data.gov.ie/dataset/dublinbikes-api)</td><td>CC BY 4.0; downloaded ' + esc(S.sources.big_data.downloaded) + '</td><td>station_id, last_reported (or TIME), num_bikes_available, num_docks_available, capacity, name, lat, lon, status</td><td>new monthly files; rebuilt by ingest.py</td></tr>' +
    '<tr><td>S4b</td><td><b>Second dataset:</b> Open-Meteo Historical Weather API (ERA5 reanalysis), hourly, 1 Oct 2021 to 30 Jun 2026, 7 places, 291,312 rows</td><td>Open-Meteo.com · https://open-meteo.com/en/docs/historical-weather-api (Copernicus ERA5)</td><td>CC BY 4.0; times are UTC; one grid cell for the city, Dollymount, Howth and Portmarnock</td><td>temperature_2m, precipitation, wind_speed_10m, wind_gusts_10m, cloud_cover; sunrise, sunset</td><td>daily; stored once by weather.py</td></tr>' +
    '<tr><td>S5</td><td>Decision Policy and engine</td><td>Our own code: policy.md, engine.js</td><td>Tested: tests.js</td><td>all of the above</td><td>on each change</td></tr></table></div></div>' +
    '<div class="card"><h2>Decision Policy numbers (from the data)</h2><div class="tw"><table><tr><th>Rule</th><th>Value</th></tr>' +
    '<tr><td>GO at or above / GO-SHORT from</td><td>' + P.go_at_or_above + ' / ' + P.go_short_from + '</td></tr><tr><td>Tie margin (then most bookings, then shorter journey)</td><td>' + P.tie_margin_points + ' points</td></tr>' +
    '<tr><td>Safety: rain / gusts coastal / gusts city / mean wind / visibility (low-light tours)</td><td>over ' + P.rain_nogo_mm_per_h + ' mm/h · ' + P.gust_nogo_kmh.coastal + ' · ' + P.gust_nogo_kmh.city + ' · ' + P.mean_wind_nogo_kmh + ' km/h · under ' + P.visibility_nogo_m + ' m</td></tr>' +
    '<tr><td>Daylight buffer; minimum group; bikes per hub</td><td>' + P.daylight_buffer_minutes + ' min · ' + P.min_group + ' · ' + P.bikes_per_hub + '</td></tr>' +
    '<tr><td>Factor: rain (mm/h)</td><td>' + fl(F.rain_mm_per_h) + '</td></tr><tr><td>Factor: mean wind (km/h)</td><td>' + fl(F.mean_wind_kmh) + '</td></tr><tr><td>Factor: temperature (°C)</td><td>' + fl(F.temperature_c) + '</td></tr><tr><td>Factor: after dark</td><td>' + F.after_dark + '</td></tr></table></div><p class="mute small">Each factor is 1 + the controlled effect from the Dublinbikes x weather model, rounded to two decimals. An hour scores 100 × the product of its four factors, capped at 100.</p></div>' +
    '<div class="card"><h2>Data preparation (rows and departures before and after)</h2><div class="tw"><table><tr><th>Step</th><th>Station-hours</th><th>Departures</th></tr>' + S.preparation.map(p => '<tr><td>' + esc(p.step) + '</td><td>' + p.station_hours.toLocaleString('en-IE') + '</td><td>' + p.departures.toLocaleString('en-IE') + '</td></tr>').join('') + '</table></div>' +
    '<details><summary>Counts per file: all ' + S.files.length + ' monthly files used (rows before cleaning; no duplicates or implausible values were found)</summary><div class="tw"><table><tr><th>Month</th><th>Era</th><th>Raw rows</th><th>Days covered</th><th>Stations</th><th>Inferred departures</th></tr>' + S.files.map(f => '<tr><td>' + f.month + '</td><td>' + f.era + '</td><td>' + f.raw_rows.toLocaleString('en-IE') + '</td><td>' + f.days_covered + '</td><td>' + f.stations + '</td><td>' + f.departures.toLocaleString('en-IE') + '</td></tr>').join('') + '<tr><td><b>Total</b></td><td></td><td><b>' + S.files.reduce((x, f) => x + f.raw_rows, 0).toLocaleString('en-IE') + '</b></td><td></td><td></td><td></td></tr></table></div></details>' +
    '<p class="mute small">Gaps: ' + esc(cov.skipped_or_empty_files.join(', ')) + ' were empty or stub files; partial months: ' + esc(Object.keys(cov.partial_months_days_covered).map(k => k + ' (' + cov.partial_months_days_covered[k] + ' days)').join(', ')) + '. The publisher also lists no files for 2024-03 and 2024-04.</p></div>' +
    '<div class="card"><h2>Limits</h2><ul>' + S.limits.map(l => '<li>' + esc(l) + '</li>').join('') + '</ul></div>' +
    '<div class="card"><h2>Decision Policy (full text)</h2><pre class="policy">' + policyHtml(ctx.policyText) + '</pre></div>' +
    '<div class="card"><h2>Sources read for the last answer</h2><ul>' + ctx.sources.map(s => '<li>' + (s.ok ? '' : '<b>Problem: </b>') + esc(s.id + ': ' + s.name) + '</li>').join('') + '</ul></div>';
}

/* ---------- AI explanation ---------- */
const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/^- (.*)$/gm, '• $1').replace(/\n/g, '<br>');
function addMsg(role, html, meta) { const d = document.createElement('div'); d.className = 'msg ' + role; d.innerHTML = html + (meta ? '<div class="meta">' + esc(meta) + '</div>' : ''); $('msgs').appendChild(d); $('msgs').scrollTop = 1e9; return d; }
function compact(out) {
  return out.results.map(r => ({ unit: r.unit.unit, region: r.unit.region, type: r.unit.type, county: r.unit.county, bookings: r.unit.bookings, bikes: r.unit.bikes, min_group: r.unit.min_group, level: r.best.level, score: r.best.window ? r1(r.best.score) : null, slot: r.best.slot, mode: r.best.mode, start_has_passed: startPassed(r),
    window: r.best.window ? { start: r.best.window.startLocal, end: r.best.window.endLocal, hours: r.best.window.hours.map(h => ({ time: h.local, rain_mm: h.rain, wind_kmh: h.wind, gust_kmh: h.gust, temp_c: h.temp, visibility_m: h.vis, dark: h.dark, hour_score: r1(h.score) })) } : null,
    other_slots: r.slots.map(s => ({ slot: s.slot, mode: s.mode, level: s.level, score: r1(s.score), reasons: s.reasons })), reasons: r.best.reasons, status: r.status, notes: r.unit.notes, rehearse_weather: r.unit.rehearse_weather, rehearse_resource: r.unit.rehearse_resource, rehearsal_applied: !!(r.rehearsedWeather || r.unit.rehearsedResource) }));
}
function hmMin(s) { const m = /^(\d{1,2}):(\d{2})/.exec(s || ''); return m ? (+m[1]) * 60 + (+m[2]) : null; }
function startPassed(r) { const m = r.best && r.best.window ? hmMin(r.best.window.startLocal) : null; return m !== null && CTX.nowMin >= m; }
function dayState() {
  const st = OUT.results.filter(r => r.best.window).map(r => hmMin(r.best.window.startLocal)).filter(m => m !== null);
  if (!st.length) return 'no tours offered';
  if (CTX.nowMin >= Math.max.apply(null, st)) return 'all tours have started: today\'s plan is for reference only';
  if (CTX.nowMin >= Math.min.apply(null, st)) return 'some tours have started';
  return CTX.nowMin >= 600 ? 'after the 10:00 decision time, before the first tour' : 'before the 10:00 decision time';
}
async function explain(mode, question, ctx, out, extra, bot) {
  if (C.WORKER_URL.indexOf('PASTE') === 0) { bot.innerHTML = 'The AI explainer is not connected yet (no Worker address set in config.js). The tables and charts on this page are calculated by code and are still valid.'; return; }
  const summary = Object.assign({}, ctx.summary); delete summary.stations; delete summary.monthly_series; delete summary.season_calendar;
  const context = { today: ctx.today, local_time: ctx.nowLabel, day_state: dayState(), schedule: out.winter ? 'winter time' : 'summer time', results: compact(out), guides: out.guides, spare_guides_reassigned: out.spares, rehearsal_used: out.usedRehearsal, sources_read: ctx.sources.map(s => s.id + ': ' + s.name), live_warnings: ctx.warnings.map(w => ({ level: w.level, type: w.type, headline: w.headline, description: w.description, onset: w.onset, expiry: w.expiry })), policy: ctx.policyText, summary: summary };
  if (extra) Object.assign(context, extra);
  try {
    const res = await fetch(C.WORKER_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: mode, question: question, context: context }) });
    const data = await res.json(); if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    const u = data.usage || {}; bot.innerHTML = md(data.answer); bot.insertAdjacentHTML('beforeend', '<div class="meta">' + esc((data.model || 'AI model') + (u.input_tokens ? ' · ' + u.input_tokens + ' tokens in, ' + u.output_tokens + ' out' : '')) + '</div>');
  } catch (e) { bot.innerHTML = 'The AI explainer could not answer (' + esc(e.message) + '). The decision tables are calculated by code and are still valid.'; }
}

/* ---------- main flow ---------- */
function renderAll() {
  document.querySelectorAll('.chip.reh').forEach(c => { c.style.display = OUT.usedRehearsal ? 'inline-block' : 'none'; });
  const k = renderBanner(OUT, CTX); renderTiles(OUT, CTX, k); renderMap(OUT, CTX); renderTimeline(OUT, CTX); renderPlan(OUT, CTX); renderDetail(OUT, CTX); renderHeat(OUT, CTX); renderResources(OUT, CTX); renderLog(OUT); renderWorking(OUT, CTX); renderSeason(CTX); renderMethod(CTX);
  $('backup').innerHTML = CTX.usedBackup ? '<div class="err"><b>Backup copy in use.</b> The live Sheet could not be read (' + esc(CTX.sheetError) + '). These answers do not reflect the live Sheet.</div>' : '';
  const units = OUT.results.map(r => r.unit.unit), cur = $('whySel').value;
  $('whySel').innerHTML = units.map(u => '<option value="' + esc(u) + '">' + esc(nice(u)) + '</option>').join(''); if (cur) $('whySel').value = cur;
  $('stamp').innerHTML = 'Live read ' + esc(CTX.nowLabel) + ' Dublin time<br>' + esc(CTX.today) + ' · ' + CTX.warnings.length + ' active warning(s)';
}
async function refresh() { CTX = await gather(); OUT = runEngine(CTX, true); renderAll(); return { ctx: CTX, out: OUT }; }
function setBusy(b, msg) { BUSY = b; document.querySelectorAll('button.qchip, button.act').forEach(x => { if (x.id !== 'exp' && x.id !== 'acc' && x.id !== 'ovr') x.disabled = b; }); if (msg !== undefined) $('status').textContent = msg; }

async function ask(kind) {
  if (BUSY) return; setBusy(true, 'Reading the Sheet, the forecast and the warnings feed…'); asked++;
  let q = '';
  try {
    if (kind === 'free') { q = $('freeQ').value.trim(); if (!q) { setBusy(false, 'Type a question first.'); return; } }
    else if (kind === 'why') q = 'Why is ' + nice($('whySel').value) + ' at that level today?';
    else if (kind === 'whatif') q = 'What if the rehearsal values in the Sheet were true? Compare before and after.';
    else if (kind === 'bd1') q = 'How does cycling demand change with the weather and the day of the week, according to the big-data summary?';
    else if (kind === 'bd2') q = 'Which of the three hub stations is rising or falling like for like, and what does that mean for the tours?';
    else if (kind === 'oos') q = 'How many bookings will we get next month?';
    else q = 'What should we do today? Give the level for each tour and how the guides and bikes are shared.';
    addMsg('user', esc(q));
    const bot = addMsg('bot', '<span class="dots2"><i></i><i></i><i></i></span> reading live data…');
    const { ctx, out } = await refresh();
    let extra = null, mode = kind === 'oos' || kind === 'free' ? 'free' : kind === 'bd1' || kind === 'bd2' ? 'bigdata' : kind;
    if (kind === 'why') { SEL = $('whySel').value; renderPlan(out, ctx); renderDetail(out, ctx); extra = { focus_unit: SEL }; }
    if (kind === 'whatif') {
      const base = runEngine(ctx, false);
      if (!out.usedRehearsal) { bot.innerHTML = 'No rehearsal values found. Fill <b>rehearse_weather</b> (for example <code>rain=3;wind=40</code> or <code>vis=400</code>) or <b>rehearse_resource</b> (for example <code>guide=0</code> or <code>bikes=8</code>) on a row in the Sheet, then ask again.'; setBusy(false, 'Done.'); return; }
      extra = { before_rehearsal: compact(base) };
      const diff = out.results.map((a, i) => { const b0 = base.results[i]; return (a.rehearsedWeather || a.unit.rehearsedResource) ? '<tr><td>' + esc(nice(a.unit.unit)) + '</td><td>' + pill(b0.best.level) + ' ' + esc(b0.status.text) + '</td><td>' + pill(a.best.level) + ' ' + esc(a.status.text) + '</td><td>' + esc([a.unit.rehearse_weather, a.unit.rehearse_resource].filter(Boolean).join(' | ')) + '</td></tr>' : ''; }).join('');
      bot.innerHTML = '<div class="tw"><table><tr><th>Tour</th><th>Before (live only)</th><th>After (REHEARSAL)</th><th>Rehearsal cells</th></tr>' + diff + '</table></div><div class="mute small">The page above now shows the rehearsal plan, labelled REHEARSAL.</div>';
      const b2 = addMsg('bot', '<span class="dots2"><i></i><i></i><i></i></span> asking the AI…'); await explain(mode, q, ctx, out, extra, b2); setBusy(false, 'Done. Questions asked this session: ' + asked + '.'); return;
    }
    bot.innerHTML = '<span class="dots2"><i></i><i></i><i></i></span> asking the AI…';
    await explain(mode, q, ctx, out, extra, bot);
    setBusy(false, 'Done. Questions asked this session: ' + asked + '. Change a cell in the Sheet and ask again to see the answer change.');
  } catch (e) { addMsg('bot', 'Something could not be read: ' + esc(e.message) + '. Nothing has been guessed. Please try again, and check the weather by hand if this continues.'); setBusy(false, 'Error.'); }
}
$('qDecide').onclick = () => ask('decide'); $('qWhatif').onclick = () => ask('whatif'); $('qWhy').onclick = () => ask('why');
$('qBd1').onclick = () => ask('bd1'); $('qBd2').onclick = () => ask('bd2'); $('qOos').onclick = () => ask('oos'); $('btnFree').onclick = () => ask('free');
$('freeQ').addEventListener('keydown', e => { if (e.key === 'Enter') ask('free'); });
$('btnRefresh').onclick = async () => { if (BUSY) return; setBusy(true, 'Re-reading everything…'); try { await refresh(); setBusy(false, 'Plan refreshed at ' + CTX.nowLabel + '.'); } catch (e) { setBusy(false, 'Could not refresh: ' + e.message); } };

/* poll the Sheet: change a cell and the plan updates */
setInterval(async () => {
  if (BUSY || document.hidden || !CTX || CTX.usedBackup) return;
  try { const t = await getText(bust(C.SHEET_CSV_URL), 'Sheet'); if (t !== CTX.sheetText) { await refresh(); const d = document.createElement('div'); d.className = 'toast'; d.textContent = 'The Sheet changed: plan updated at ' + CTX.nowLabel; document.body.appendChild(d); setTimeout(() => d.remove(), 5000); } } catch (e) { /* try again next time */ }
}, (C.POLL_SECONDS || 30) * 1000);

refresh().then(() => { const hh = location.hash.slice(1); if (['duty', 'season', 'method'].indexOf(hh) >= 0) tab(hh); if (hh.indexOf('map-') === 0) { const bt = document.querySelector('.seg button[data-mode="' + hh.slice(4) + '"]'); if (bt) bt.click(); } $('status').textContent = 'Plan read at ' + CTX.nowLabel + '. Ask a question to have it explained.'; }).catch(e => { $('banner').className = 'b-NO'; $('banner').innerHTML = '<div class="bigicon">⚠️</div><div><div class="verdict">Could not read live data</div><div class="action">' + esc(e.message) + '. Nothing has been guessed: check the weather by hand.</div></div>'; });
