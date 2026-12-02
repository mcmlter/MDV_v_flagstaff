/* =============================================================
   Flagstaff / McMurdo — app.js
   Flagstaff (NWS KFLG) on the left, Lake Bonney (MCM LTER BOYM) on
   the right: air temperature with wind chill and wind speed.
   No dependencies. Add ?demo to the URL for synthetic data.
   ============================================================= */

'use strict';

const DEMO = new URLSearchParams(location.search).has('demo');
const HOUR = 3600000, MIN = 60000;
const GAP_MS = 2 * HOUR;             // break trend lines across gaps longer than this
const MS_TO_MPH = 2.23694;

const store = new Map();             // site key → { rows: [{time, temp, wind, dir}], latest, error, checkedAt }
const inFlight = new Set();
let firstRender = true;

// ─── Small helpers ────────────────────────────────────────────
const $ = sel => document.querySelector(sel);
const sleep = ms => new Promise(r => setTimeout(r, ms));

function num(v) {
  if (v === '' || v == null) return null;
  const n = +v;
  return Number.isFinite(n) ? n : null;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Fixed decimals, true minus sign, and no "-0.0".
function fmt(v, digits) {
  const s = v.toFixed(digits);
  return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s.replace(/^-/, '−');
}

const cToF = c => c * 9 / 5 + 32;

function degToCardinal(deg) {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return dirs[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

function ago(d) {
  const min = Math.round((Date.now() - d) / MIN);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min ago` : `${h} h ago`;
}

// Parse timestamps by hand into an absolute instant. Never hand a bare
// "YYYY-MM-DD HH:MM:SS" to Date(): browsers read that as the *viewer's* local
// time. The offset comes from the string ("Z", "+13:00") or `defaultOffset`.
const TS_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

function offsetMinutes(str) {
  if (!str || /^z$/i.test(str)) return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(str);
  return m ? (m[1] === '-' ? -1 : 1) * (+m[2] * 60 + +m[3]) : 0;
}

function parseTime(s, defaultOffset) {
  if (!s) return null;
  const m = TS_RE.exec(s.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, sec = '0', frac = '0', off] = m;
  const ms = Number(('0.' + frac).slice(0, 5)) * 1000;
  const utc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec, ms) - offsetMinutes(off || defaultOffset) * MIN;
  return Number.isFinite(utc) ? new Date(utc) : null;
}

// ─── Times, in each site's own zone (never the viewer's) ──────
const timeFormats = new Map();
// Today's calendar date at the site, as a Date whose UTC fields hold it.
function localDate(site, d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: site.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(d).map(x => [x.type, x.value]));
  return new Date(Date.UTC(+p.year, +p.month - 1, +p.day));
}

function siteTime(site, d, withDay = true) {
  if (!timeFormats.has(site.key)) {
    const base = { timeZone: site.timeZone, hour: 'numeric', minute: '2-digit', hour12: true };
    timeFormats.set(site.key, {
      day: new Intl.DateTimeFormat('en-US', { ...base, weekday: 'short' }),
      time: new Intl.DateTimeFormat('en-US', base),
      zone: new Intl.DateTimeFormat('en-US', { timeZone: site.timeZone, timeZoneName: 'short' }),
    });
  }
  const f = timeFormats.get(site.key);
  const tz = site.tzLabel || (f.zone.formatToParts(d).find(p => p.type === 'timeZoneName') || {}).value || '';
  return `${(withDay ? f.day : f.time).format(d)} <span class="tz">${escapeHtml(tz)}</span>`;
}

// ─── Wind chill ───────────────────────────────────────────────
// Environment Canada / US NWS (2001) formula. T in °C, V in km/h. Only defined
// for T ≤ 10 °C (50 °F) and V > 4.8 km/h (3 mph); otherwise it's the air temp.
function windChill(tC, vKmh) {
  if (tC == null) return null;
  if (vKmh == null || tC > 10 || vKmh <= 4.8) return tC;
  const v16 = Math.pow(vKmh, 0.16);
  return 13.12 + 0.6215 * tC - 11.37 * v16 + 0.3965 * tC * v16;
}

// ─── Day length ───────────────────────────────────────────────
// Hours from sunrise to sunset at latitude `lat` on date `d`, using the sun's
// declination and the standard −0.833° sunrise altitude (refraction + disc).
// 24 in polar day, 0 in polar night. Good to a few minutes.
function dayLengthHours(lat, d) {
  const rad = Math.PI / 180;
  const doy = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 0)) / 86400000;
  const g = 2 * Math.PI / 365 * (doy - 1);
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g)
    + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);   // radians (NOAA)
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl));
  if (cosH <= -1) return 24;
  if (cosH >= 1) return 0;
  return 2 * Math.acos(cosH) / rad / 15;
}

function dayLengthText(lat, d) {
  const h = dayLengthHours(lat, d);
  if (h >= 24) return 'Day length <strong>24 hours</strong> (sun up all day)';
  if (h <= 0) return 'Day length <strong>0 hours</strong> (sun never rises)';
  return `Day length <strong>${h.toFixed(1)} hours</strong>`;
}

// ─── When to ask a site for data again ────────────────────────
// NWS/SSEC are live, so they're refreshed every `everyMinutes`. The MCM logger uploads
// every `updateHours`: after a good fetch there's nothing new until about then
// (+ `graceMinutes`) after the newest observation; if late, ask every
// `lateMinutes`. Stale data → every `noDataHours`; no answer → `errorMinutes`.
function fetchDue(site) {
  const s = store.get(site.key), r = site.refresh, now = Date.now();
  if (!s || !s.checkedAt) return true;
  if (r.everyMinutes) return now - s.checkedAt >= r.everyMinutes * MIN;
  if (s.error && !/^HTTP /.test(s.error)) return now - s.checkedAt >= r.errorMinutes * MIN;
  if (s.error || !isFresh(site)) return now - s.checkedAt >= r.noDataHours * HOUR;
  const due = +s.latest + r.updateHours * HOUR + r.graceMinutes * MIN;
  if (now < due) return false;
  return s.checkedAt < due || now - s.checkedAt >= r.lateMinutes * MIN;
}

function isFresh(site) {
  const s = store.get(site.key);
  return !!(s && s.latest && Date.now() - s.latest <= site.freshHours * HOUR);
}

// ─── Data loading ─────────────────────────────────────────────
async function fetchWithTimeout(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), CONFIG.fetchTimeoutSeconds * 1000);
  try {
    const res = await fetch(url, { cache: 'no-cache', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } catch (e) {
    throw e.name === 'AbortError' ? new Error(`timed out after ${CONFIG.fetchTimeoutSeconds} s`) : e;
  } finally {
    clearTimeout(timer);
  }
}

// SSEC Metobs API: JSON, row order, UTC timestamps ("…Z").
async function loadSsec(site) {
  const { temp, wind, dir, solar } = site.symbols;
  const q = new URLSearchParams({
    symbols: [temp, wind, dir, solar].join(':'),
    begin: `-${CONFIG.trendHours}:00:00`,
    interval: site.interval,
  });
  const res = await fetchWithTimeout(`${site.url}?${q.toString().replace(/%3A/gi, ':')}`);
  const json = await res.json();
  if (json.status !== 'success' || !json.results) throw new Error(json.message || 'bad response');
  const { data, symbols, timestamps } = json.results;
  const col = s => symbols.indexOf(s);
  const [it, iw, id, is] = [col(temp), col(wind), col(dir), col(solar)];
  return timestamps.map((ts, i) => ({
    time: parseTime(ts, 'Z'),
    temp: num(data[i][it]), wind: num(data[i][iw]), dir: num(data[i][id]), solar: num(data[i][is]),
  })).filter(r => r.time);
}

// NWS API (api.weather.gov): GeoJSON, newest first, ISO timestamps with offset.
// Each value carries its unit: temperature °C, wind speed km/h, direction °.
async function loadNws(site) {
  const start = new Date(Date.now() - (CONFIG.trendHours + 1) * HOUR).toISOString().replace(/\.\d+Z$/, 'Z');
  const res = await fetchWithTimeout(`${site.url}?start=${encodeURIComponent(start)}`);
  const json = await res.json();
  if (!Array.isArray(json.features)) throw new Error(json.detail || json.title || 'bad response');
  const val = q => {
    const v = q ? num(q.value) : null;
    if (v == null) return null;
    return /km_h-1$/.test(q.unitCode || '') ? v / 3.6 : v;      // wind to m/s
  };
  const seen = new Set();
  const rows = [];
  for (const f of json.features) {
    const p = f.properties || {};
    const time = parseTime(p.timestamp, 'Z');
    if (!time || seen.has(+time)) continue;
    const temp = val(p.temperature), wind = val(p.windSpeed);
    // About a quarter of KFLG reports have temperature but no wind yet; skip
    // them, or "feels like" would fall back to the air temperature.
    if (temp == null || wind == null) continue;
    seen.add(+time);
    rows.push({ time, temp, wind, dir: val(p.windDirection), solar: null });
  }
  return rows;
}

// MCM logger proxy: CSV, newest row first, trimmed to ?hours= back from the newest row.
async function loadMcm(site) {
  const res = await fetchWithTimeout(`${site.url}?hours=${CONFIG.trendHours}`);
  const lines = (await res.text()).split(/\r?\n/);
  const header = lines[0].split(',').map(h => h.trim());
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const f = site.fields;
  const rows = [];
  let newest = null;
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const cells = lines[i].split(',');
    const time = parseTime(cells[idx.timestamp_utc], site.loggerUtcOffset);
    if (!time) continue;
    if (!newest) newest = time;
    if (newest - time > CONFIG.trendHours * HOUR) break;
    rows.push({ time, temp: num(cells[idx[f.temp]]), wind: num(cells[idx[f.wind]]), dir: num(cells[idx[f.dir]]),
      solar: num(cells[idx[f.solar]]) });
  }
  return rows;
}

// Fetch one site. On failure, keep what we had and record the error.
async function fetchSite(site) {
  if (inFlight.has(site.key)) return;
  inFlight.add(site.key);
  const checkedAt = Date.now();
  try {
    let rows;
    if (DEMO) { await sleep(150); rows = demoRows(site); }
    else rows = site.source === 'nws' ? await loadNws(site)
      : site.source === 'ssec' ? await loadSsec(site) : await loadMcm(site);
    rows.sort((a, b) => a.time - b.time);
    for (const r of rows) r.chill = windChill(r.temp, r.wind == null ? null : r.wind * 3.6);
    store.set(site.key, { rows, latest: rows.length ? rows[rows.length - 1].time : null, error: null, checkedAt });
  } catch (e) {
    const prev = store.get(site.key);
    store.set(site.key, { rows: prev ? prev.rows : [], latest: prev ? prev.latest : null, error: e.message, checkedAt });
    console.warn(`[flagstaff-mcmurdo] ${site.key}: ${e.message}`);
  } finally {
    inFlight.delete(site.key);
  }
}

// ─── Per-tile values ──────────────────────────────────────────
// Each tile's getter returns headline units (°F / mph); `alt` gives the secondary units.
const GET = {
  temp: { main: r => (r.temp == null ? null : cToF(r.temp)), alt: r => r.temp },
  wind: { main: r => (r.wind == null ? null : r.wind * MS_TO_MPH), alt: r => r.wind },
  // Pyranometers read slightly below zero at night; show that as 0.
  solar: { main: r => (r.solar == null ? null : Math.max(0, r.solar)), alt: () => null },
  chill: { main: r => (r.chill == null ? null : cToF(r.chill)), alt: r => r.chill },
};
const CHILL = { id: 'chill' };       // wind chill, for the header line and side colours

// Latest value: newest non-empty reading within the site's freshHours of now.
// Trend + range: the trendHours ending at the site's newest observation.
function summarize(site, tile) {
  const s = store.get(site.key);
  if (!s || !s.latest) return null;
  const g = GET[tile.id];
  const windowStart = Date.now() - site.freshHours * HOUR;
  let last = null;
  for (let i = s.rows.length - 1; i >= 0 && s.rows[i].time >= windowStart; i--) {
    if (g.main(s.rows[i]) != null) { last = s.rows[i]; break; }
  }
  const t1 = +s.latest, t0 = t1 - CONFIG.trendHours * HOUR;
  const series = s.rows.filter(r => r.time >= t0).map(r => ({ time: r.time, value: g.main(r) }));
  const vals = series.map(p => p.value).filter(v => v != null);
  return {
    last,
    value: last ? g.main(last) : null,
    alt: last ? g.alt(last) : null,
    t0, t1, series,
    min: vals.length ? Math.min(...vals) : null,
    max: vals.length ? Math.max(...vals) : null,
  };
}

// ─── Trend line ───────────────────────────────────────────────
function segments(series) {
  const segs = [];
  let cur = [];
  series.forEach((p, i) => {
    const gap = i > 0 && p.time - series[i - 1].time > GAP_MS;
    if ((p.value == null || gap) && cur.length) { segs.push(cur); cur = []; }
    if (p.value != null) cur.push(p);
  });
  if (cur.length) segs.push(cur);
  return segs;
}

// Y-axis ticks: round values (1/2/5 × 10^k) inside [lo, hi], using the largest
// step that still gives at least two; more than four are thinned to every other.
function yTicks(lo, hi) {
  const span = hi - lo;
  if (!(span > 0)) return { ticks: [], digits: 0 };
  const top = Math.floor(Math.log10(span)) + 1;
  for (let e = top; e >= top - 4; e--) {
    for (const m of [5, 2, 1]) {
      const step = m * Math.pow(10, e);
      const first = Math.ceil(lo / step - 1e-9) * step;
      const n = Math.floor((hi - first) / step + 1e-9) + 1;
      if (n < 2) continue;
      let ticks = Array.from({ length: n }, (_, i) => first + i * step);
      if (n > 4) ticks = ticks.filter((_, i) => i % 2 === 0);
      return { ticks, digits: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) };
    }
  }
  return { ticks: [], digits: 0 };
}

// One line with a light fill, on a y-scale [lo, hi] shared with the other side.
// mark: optional { value, label } drawn as a dashed line (e.g. freezing) when in range.
function sparkline(sum, lo, hi, mark) {
  if (!sum || sum.series.filter(p => p.value != null).length < 2) return '';
  const W = 200, H = 40, PAD = 3;
  const { t0, t1 } = sum;
  const x = t => ((t - t0) / (t1 - t0)) * W;
  const y = v => PAD + (1 - (v - lo) / (hi - lo)) * (H - 2 * PAD);
  const pt = p => `${x(p.time).toFixed(1)},${y(p.value).toFixed(1)}`;

  const { ticks, digits } = yTicks(lo, hi);
  const grid = ticks.map(v =>
    `<line class="spark-grid" x1="0" x2="${W}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" vector-effect="non-scaling-stroke" />`).join('');
  const axis = ticks.map(v =>
    `<span class="spark-tick" style="top:${(y(v) / H * 100).toFixed(2)}%">${fmt(v, digits)}</span>`).join('');

  let markLine = '', markLabel = '';
  if (mark && mark.value > lo && mark.value < hi) {
    const my = y(mark.value).toFixed(1);
    markLine = `<line class="spark-mark" x1="0" x2="${W}" y1="${my}" y2="${my}" vector-effect="non-scaling-stroke" />`;
    markLabel = `<span class="spark-mark-label" style="top:${(my / H * 100).toFixed(2)}%">${escapeHtml(mark.label)}</span>`;
  }

  const segs = segments(sum.series);
  const area = segs.filter(sg => sg.length > 1).map(sg =>
    `M${x(sg[0].time).toFixed(1)},${H}L` + sg.map(pt).join('L') + `L${x(sg[sg.length - 1].time).toFixed(1)},${H}Z`).join('');
  const line = segs.map(sg => 'M' + sg.map(pt).join('L')).join('');
  const ls = segs[segs.length - 1], lp = ls[ls.length - 1];
  // End dot is an HTML overlay so it stays round when the SVG stretches.
  const dot = `<span class="spark-dot" style="left:${(x(lp.time) / W * 100).toFixed(2)}%;top:${(y(lp.value) / H * 100).toFixed(2)}%"></span>`;
  return `<div class="spark-axis" aria-hidden="true">${axis}</div>` +
    `<div class="spark-plot"><svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">` +
    `${grid}<path class="spark-area" d="${area}" />${markLine}<path class="spark-line" d="${line}" vector-effect="non-scaling-stroke" /></svg>${markLabel}${dot}</div>`;
}

// Shared y-range for one tile across both sides, at least `minSpan` tall.
function sharedRange(sums, minSpan) {
  const vals = sums.filter(Boolean).flatMap(s => [s.min, s.max]).filter(v => v != null);
  if (!vals.length) return [0, 1];
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const span = Math.max(hi - lo, minSpan, 1e-6), mid = (hi + lo) / 2;
  return [mid - span / 2, mid + span / 2];
}

function windArrow(fromDeg) {
  const to = (fromDeg + 180) % 360;
  return `<svg class="wind-arrow" viewBox="-8 -8 16 16" aria-hidden="true">
    <g transform="rotate(${to.toFixed(0)})">
      <line x1="0" y1="6" x2="0" y2="-3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M0,-7 L-4,-1.5 L4,-1.5 Z" fill="currentColor"/>
    </g></svg>`;
}

// ─── Rendering ────────────────────────────────────────────────
// Outline of the region (outlines.js) with a dot at the station.
function outlineSvg(site) {
  const o = typeof OUTLINES !== 'undefined' && OUTLINES[site.key];
  if (!o) return '';
  const pad = 4;
  return `<svg class="side-outline" viewBox="${-pad} ${-pad} ${(o.w + 2 * pad).toFixed(1)} ${(o.h + 2 * pad).toFixed(1)}" role="img"
      aria-label="Outline of ${escapeHtml(site.place)} with ${escapeHtml(site.name)} marked">
      <path class="outline-shape" d="${o.d}" />
      <circle class="outline-dot" cx="${o.dot[0]}" cy="${o.dot[1]}" r="5.5" />
    </svg>`;
}

function headHtml(site, col) {
  const s = store.get(site.key);
  let status;
  if (s && s.latest) {
    const stale = !isFresh(site);
    status = `<div class="obs-time${stale ? ' is-stale' : ''}">As of <strong>${siteTime(site, s.latest)}</strong>
      <span class="obs-ago" data-time="${+s.latest}">${ago(s.latest)}</span></div>`;
  } else if (s && s.error) {
    status = `<div class="obs-time is-stale">Couldn't load data (${escapeHtml(s.error)}). Retrying…</div>`;
  } else {
    status = '<div class="obs-time">Loading…</div>';
  }
  return `
    <header class="side-head ${col} side-${site.key}">
      ${outlineSvg(site)}
      <h2 class="side-name">${escapeHtml(site.name)}</h2>
      <div class="side-place">${escapeHtml(site.place)}</div>
      <div class="side-detail">${escapeHtml(site.detail)}</div>
      ${status}
      <div class="side-clock">Local time <span class="local-clock" data-site="${site.key}">${siteTime(site, new Date())}</span></div>
    </header>`;
}

function tileHtml(site, tile, sum, range, col) {
  const has = !!(sum && sum.value != null);
  const valueStr = has ? fmt(sum.value, tile.digits) : '—';
  let extra = '', sub = '', aria = `${site.name} ${tile.label}: ${valueStr} ${tile.unit}`;

  if (tile.id === 'wind' && has && sum.last.dir != null && sum.value > 0) {
    const d = sum.last.dir;
    extra = `
      <span class="wind-dir">
        ${windArrow(d)}
        <span class="wind-dir-text">
          <span class="wind-cardinal">${degToCardinal(d)}</span>
          <span class="wind-deg">from ${Math.round(d)}°</span>
        </span>
      </span>`;
    aria += ` from ${degToCardinal(d)}`;
  }

  // Wind chill ("feels like") under the air temperature, in a solid box.
  if (tile.feelsLike && has && sum.last.chill != null) {
    const c = sum.last.chill;
    sub = `<span class="feels-like">Feels like <strong>${fmt(cToF(c), tile.digits)} °F</strong> <span class="feels-alt">(${fmt(c, tile.digits)} °C)</span></span>`;
    aria += `, feels like ${fmt(cToF(c), tile.digits)} ${tile.unit}`;
  } else if (!has) {
    sub = '<span>No recent reading</span>';
  }

  // Day length under solar radiation (for today, in the site's own calendar).
  if (tile.dayLength && site.lat != null) {
    sub += `<span class="day-length">${dayLengthText(site.lat, localDate(site, new Date()))}</span>`;
  }

  const range24 = sum && sum.min != null
    ? `${CONFIG.trendHours} h range: <span class="range-val">${fmt(sum.min, tile.digits)}</span> to <span class="range-val">${fmt(sum.max, tile.digits)}</span> ${escapeHtml(tile.unit)}`
    : '';

  return `
    <article class="tile ${col} side-${site.key} t-${tile.id}${has ? '' : ' no-value'}" aria-label="${escapeHtml(aria)}">
      <div class="tile-main">
        <div class="tile-label">${escapeHtml(tile.label)}</div>
        <div class="tile-value">
          <span class="tile-number">${valueStr}</span>
          <span class="tile-unit">${escapeHtml(tile.unit)}</span>${extra}
        </div>
        <div class="tile-alt">${has && sum.alt != null ? `${fmt(sum.alt, tile.digits)} ${escapeHtml(tile.alt)}` : ''}</div>
        <div class="tile-sub">${sub}</div>
      </div>
      <div class="tile-chart">
        <div class="spark-wrap">${sparkline(sum, range[0], range[1], tile.mark)}</div>
        <div class="spark-caption">${range24}</div>
      </div>
    </article>`;
}

// One line comparing how cold it feels on each side right now.
function vsHtml() {
  const [a, b] = SITES;
  const sa = summarize(a, CHILL), sb = summarize(b, CHILL);
  if (!sa || !sb || sa.value == null || sb.value == null) return '';
  const diff = sb.value - sa.value;
  const when = `<span class="vs-note">(${escapeHtml(b.name)} as of ${siteTime(b, sb.last.time, false)})</span>`;
  if (Math.abs(diff) < 1) return `${escapeHtml(a.name)} and ${escapeHtml(b.name)} feel about the same right now ${when}`;
  const word = diff < 0 ? 'colder' : 'warmer';
  const absF = Math.abs(diff), absC = absF * 5 / 9;    // a temperature difference: no +32
  return `It feels <strong class="vs-diff vs-${word}">${fmt(absF, 0)}°F (${fmt(absC, 0)}°C) ${word}</strong> at ${escapeHtml(b.name)} than in ${escapeHtml(a.name)} ${when}`;
}

// Colour each side by how cold it feels: colder side glacier teal, warmer side
// NAU blue. Within 1 °F (or missing data) keep the defaults: left NAU blue, right teal.
function tones() {
  const [a, b] = SITES.map(s => summarize(s, CHILL));
  if (a && b && a.value != null && b.value != null && Math.abs(a.value - b.value) >= 1) {
    return a.value < b.value ? ['tone-cold', 'tone-warm'] : ['tone-warm', 'tone-cold'];
  }
  return ['tone-warm', 'tone-cold'];
}

function render() {
  const cols = tones().map((t, i) => `${i ? 'col-b' : 'col-a'} ${t}`);
  let html = SITES.map((s, i) => headHtml(s, cols[i])).join('');
  for (const tile of TILES) {
    const sums = SITES.map(s => summarize(s, tile));
    const range = sharedRange(sums, tile.minSpan);
    html += SITES.map((s, i) => tileHtml(s, tile, sums[i], range, cols[i])).join('');
  }
  $('#vs-line').innerHTML = vsHtml();
  const grid = $('#sides');
  grid.innerHTML = html;
  if (firstRender && SITES.some(s => store.get(s.key) && store.get(s.key).latest)) {
    grid.classList.add('is-shown');
    firstRender = false;
  }
}

function tickClocks() {
  document.querySelectorAll('.obs-ago').forEach(el => { el.textContent = ago(new Date(+el.dataset.time)); });
  document.querySelectorAll('.local-clock').forEach(el => {
    el.innerHTML = siteTime(SITES.find(s => s.key === el.dataset.site), new Date());
  });
}

// Every 30 s: fetch any site that's due, re-render if anything came back.
async function refresh() {
  const due = SITES.filter(s => fetchDue(s) && !inFlight.has(s.key));
  if (!due.length) return;
  await Promise.all(due.map(fetchSite));
  render();
}

// ─── Demo data ────────────────────────────────────────────────
function demoRows(site) {
  const home = site.source !== 'mcm';
  const step = (home ? 60 : 15) * MIN;
  const end = Math.floor((Date.now() - (home ? 20 * MIN : 3.4 * HOUR)) / step) * step;
  const rows = [];
  for (let t = end - CONFIG.trendHours * HOUR; t <= end; t += step) {
    const day = Math.sin(((t / HOUR) % 24 - (home ? 12 : 1)) / 24 * 2 * Math.PI);
    const n = (Math.sin(t / 7e5) + Math.sin(t / 2.3e6)) * 0.5;
    rows.push(home
      ? { time: new Date(t), temp: 2 + 7 * day + n, wind: Math.max(0, 5 + 2 * n), dir: (290 + 30 * n + 360) % 360, solar: Math.max(0, 450 * day + 20 * n) }
      : { time: new Date(t), temp: -6 + 3 * day + n, wind: Math.max(0, 4 + 3 * n), dir: (60 + 40 * n + 360) % 360, solar: 350 + 250 * day + 20 * n });
  }
  return rows;
}

// ─── Boot ─────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  // Fill the screen when opened directly; size to content inside an iframe.
  if (window.self !== window.top) document.body.classList.add('embedded');
  render();
  refresh();
  setInterval(refresh, 30000);
  setInterval(tickClocks, 30000);
});
