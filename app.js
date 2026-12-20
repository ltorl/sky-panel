'use strict';

/* ---------- config ---------- */
const PROXY = 'https://peekaframe.anjomous.workers.dev/__px/';
const RADAR_INDEX = 'https://api.rainviewer.com/public/weather-maps.json';
const ADSBDB = 'https://api.adsbdb.com/v0';
const FRAME_MS = 550;          // radar frame step
const HOLD_FRAMES = 4;         // extra ticks to hold on newest frame
const RADAR_REFRESH = 5 * 60e3;
const POLL_MS = 30e3;          // aircraft poll after a good response
// adsb.lol rate-limits per IP, and the proxy egresses from many IPs, so a quick
// retry often lands on one with quota left. Slow down if it keeps failing.
const retryDelay = (n) => (n <= 6 ? 5e3 : n <= 20 ? 30e3 : 60e3);

const $ = (s) => document.querySelector(s);

/* ---------- options (URL only: ?lat=&lon=&radius=&units=metric) ---------- */
const qs = new URLSearchParams(location.search);
const settings = {
  radius: qs.has('radius') ? +qs.get('radius') : 25,
  units: qs.get('units') === 'metric' ? 'metric' : 'imperial',
};
const urlLoc = qs.has('lat') && qs.has('lon') ? { lat: +qs.get('lat'), lon: +qs.get('lon') } : null;
const savedLoc = JSON.parse(localStorage.getItem('sky-loc') || 'null'); // last GPS fix
const loc = { lat: 39.5, lon: -98.35, known: false };

/* ---------- geo helpers ---------- */
const R_NM = 3440.065;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

function distNm(a1, o1, a2, o2) {
  const dA = rad(a2 - a1), dO = rad(o2 - o1);
  const h = Math.sin(dA / 2) ** 2 + Math.cos(rad(a1)) * Math.cos(rad(a2)) * Math.sin(dO / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.sqrt(h));
}
function bearing(a1, o1, a2, o2) {
  const y = Math.sin(rad(o2 - o1)) * Math.cos(rad(a2));
  const x = Math.cos(rad(a1)) * Math.sin(rad(a2)) - Math.sin(rad(a1)) * Math.cos(rad(a2)) * Math.cos(rad(o2 - o1));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
function destination(lat, lon, brg, nm) {
  const d = nm / R_NM, b = rad(brg), p1 = rad(lat), l1 = rad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [deg(p2), ((deg(l2) + 540) % 360) - 180];
}
const compass = (b) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(b / 45) % 8];

/* ---------- units ---------- */
const metric = () => settings.units === 'metric';
const fmt = (n) => Math.round(n).toLocaleString();
const fmtAlt = (ft) => (ft == null ? '--' : metric() ? `${fmt(ft * 0.3048)} m` : `${fmt(ft)} ft`);
const fmtSpd = (kt) => (kt == null ? '--' : metric() ? `${fmt(kt * 1.852)} km/h` : `${fmt(kt)} kt`);
const fmtDist = (nm) => {
  const v = metric() ? nm * 1.852 : nm * 1.15078;
  return `${v < 10 ? v.toFixed(1) : fmt(v)} ${metric() ? 'km' : 'mi'}`;
};

/* ---------- maps ---------- */
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/{style}/MapServer/tile/{z}/{y}/{x}';
const ATTR = 'Tiles &copy; Esri, HERE, Garmin, &copy; OSM contributors';

function makeMap(el, zoom, extraAttr, opts) {
  const m = L.map(el, Object.assign({ zoomControl: false, attributionControl: true, minZoom: 3, maxZoom: 13 }, opts))
    .setView([loc.lat, loc.lon], zoom);
  m.attributionControl.setPrefix(false);
  L.tileLayer(ESRI, { style: 'World_Dark_Gray_Base', maxNativeZoom: 16, attribution: ATTR + (extraAttr || '') }).addTo(m);
  m.createPane('labels');
  m.getPane('labels').style.zIndex = 450;
  m.getPane('labels').style.pointerEvents = 'none';
  L.tileLayer(ESRI, { style: 'World_Dark_Gray_Reference', maxNativeZoom: 16, pane: 'labels' }).addTo(m);
  return m;
}
const meIcon = L.divIcon({ className: '', html: '<div class="me-marker"></div>', iconSize: [14, 14], iconAnchor: [7, 7] });

/* ================= RADAR ================= */
/* RainViewer only serves its "Universal Blue" palette now. Its published color
   table maps every color back to a reflectivity (dBZ), so each tile is decoded and
   repainted on our own ramp: none → blue → green → yellow → orange → red.
   Colors run from -10 dBZ in 1 dBZ steps; the last two cover 65-74 and 75+ dBZ. */
const UB_START = -10;
const UB_COLORS = '63615914 66635a19 69665c1e 6c685d24 6f6b5f29 726e612e 75706234 78736439 7c75653e 7f786744 827b6949 857d6a4e 88806c54 8b826d59 8e856f5e 92887164 9e93756e aa9e7978 b6a97e82 c2b4828c cec08796 d2c48ba0 d6c88faa dacc93b4 ded097be 88ddeeff 6cd1ebff 51c5e8ff 36bae5ff 1baee2ff 00a3e0ff 009ad5ff 0091caff 0088bfff 007fb4ff 0077aaff 0070a3ff 00699cff 006295ff 005b8eff 005588ff 005180ff 004e78ff 004a70ff 004768ff ffee00ff ffe000ff ffd200ff ffc500ff ffb700ff ffaa00ff ff9f00ff ff9500ff ff8b00ff ff8100ff ff4400ff f23600ff e62800ff d91b00ff cd0d00ff c10000ff a80000ff 8f0000ff 760000ff 5d0000ff ffaaffff ff9fffff ff95ffff ff8bffff ff81ffff ff77ffff ff6cffff ff62ffff ff58ffff ff4effff ffffffff 00ff00ff'.split(' ');

// dBZ anchors: [dBZ, r, g, b, alpha 0-1]. Below the first anchor shows nothing.
const RAMP = [
  [8, 40, 110, 220, 0.35],
  [18, 45, 140, 240, 0.75],   // blue: light
  [22, 35, 185, 80, 0.85],    // green: moderate
  [32, 20, 140, 50, 0.88],
  [36, 250, 225, 35, 0.9],    // yellow
  [42, 250, 190, 25, 0.92],
  [46, 255, 140, 20, 0.94],   // orange: heavy
  [52, 250, 95, 15, 0.95],
  [55, 230, 35, 25, 0.95],    // red: very heavy
  [65, 165, 0, 30, 0.95],
];
const pack = (r, g, b, a) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0; // RGBA bytes as little-endian uint32

function rampColor(dbz) {
  if (dbz < RAMP[0][0]) return 0;
  const last = RAMP[RAMP.length - 1];
  if (dbz >= last[0]) return pack(last[1], last[2], last[3], Math.round(last[4] * 255));
  let i = 0;
  while (dbz >= RAMP[i + 1][0]) i++;
  const a = RAMP[i], b = RAMP[i + 1], t = (dbz - a[0]) / (b[0] - a[0]);
  const mix = (k) => Math.round(a[k] + (b[k] - a[k]) * t);
  return pack(mix(1), mix(2), mix(3), Math.round((a[4] + (b[4] - a[4]) * t) * 255));
}

const UB = UB_COLORS.map((h, i) => {
  const n = parseInt(h, 16);
  return { r: n >>> 24, g: (n >>> 16) & 255, b: (n >>> 8) & 255, a: n & 255, dbz: i === UB_COLORS.length - 1 ? 75 : UB_START + i };
});
UB[UB.length - 2].dbz = 65; // white covers 65-74
const recolorLUT = new Map(UB.map((c) => [pack(c.r, c.g, c.b, c.a), rampColor(c.dbz)]));

function nearestRecolor(v) { // for any smoothed/unknown color: closest table entry
  const r = v & 255, g = (v >>> 8) & 255, b = (v >>> 16) & 255, a = v >>> 24;
  let best = null, bd = Infinity;
  for (const c of UB) {
    const d = (c.r - r) ** 2 + (c.g - g) ** 2 + (c.b - b) ** 2 + (c.a - a) ** 2;
    if (d < bd) { bd = d; best = c; }
  }
  return rampColor(best.dbz);
}

function recolor(data) {
  const px = new Uint32Array(data.buffer);
  for (let i = 0; i < px.length; i++) {
    const v = px[i];
    if (v >>> 24 === 0) { px[i] = 0; continue; }
    let o = recolorLUT.get(v);
    if (o === undefined) { o = nearestRecolor(v); recolorLUT.set(v, o); }
    px[i] = o;
  }
}

const scratch = document.createElement('canvas');
scratch.width = scratch.height = 256;
const scratchCtx = scratch.getContext('2d', { willReadFrequently: true });

async function decodeTile(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(res.status);
  const src = await createImageBitmap(await res.blob());
  scratchCtx.clearRect(0, 0, 256, 256);
  scratchCtx.drawImage(src, 0, 0);
  src.close();
  const img = scratchCtx.getImageData(0, 0, 256, 256);
  recolor(img.data);
  return createImageBitmap(img);
}

/* A single layer for the whole loop: every tile is one canvas that keeps all the
   frames as bitmaps and just redraws itself on each tick. Panning moves one layer
   of canvases instead of one per frame. */
const RadarLayer = L.GridLayer.extend({
  initialize(opts) {
    L.GridLayer.prototype.initialize.call(this, opts);
    this._frameList = [];
    this._idx = 0;
    this.on('tileunload', (e) => e.tile._bmps?.forEach((b) => b && b.close()));
  },
  setFrames(list) { // [{time, url}]
    this._frameList = list;
    if (this._idx >= list.length) this._idx = Math.max(0, list.length - 1);
    Object.values(this._tiles || {}).forEach((t) => this._load(t.el));
  },
  setFrame(i) {
    this._idx = i;
    Object.values(this._tiles || {}).forEach((t) => this._draw(t.el));
  },
  createTile(coords, done) {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    c._coords = coords;
    c._bmps = new Map();
    c._done = done;
    this._load(c);
    return c;
  },
  _load(c) {
    const want = new Set(this._frameList.map((f) => f.time));
    c._bmps.forEach((b, t) => { if (!want.has(t)) { b && b.close(); c._bmps.delete(t); } });
    let pending = 0;
    // Tell Leaflet the tile is ready (only once, and never synchronously: it ignores that).
    const finish = () => { const d = c._done; if (d) { c._done = null; setTimeout(() => d(null, c), 0); } };
    this._frameList.forEach((f) => {
      if (c._bmps.has(f.time)) return;
      c._bmps.set(f.time, null);
      pending++;
      decodeTile(L.Util.template(f.url, c._coords))
        .then((bmp) => {
          if (!c._bmps.has(f.time)) return bmp.close();
          c._bmps.set(f.time, bmp);
          if (this._frameList[this._idx]?.time === f.time) { this._draw(c); finish(); } // show it as soon as the current frame is in
        })
        .catch(() => {})
        .finally(() => { if (--pending === 0) finish(); });
    });
    if (!pending) { this._draw(c); if (this._frameList.length) finish(); }
  },
  _draw(c) {
    const f = this._frameList[this._idx];
    const bmp = f && c._bmps.get(f.time);
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 256, 256);
    if (bmp) ctx.drawImage(bmp, 0, 0);
  },
});

const radarMap = makeMap('radar-map', 7, ' &copy; <a href="https://www.rainviewer.com/">RainViewer</a>');
radarMap.setMaxZoom(10);
const radarMe = L.marker([loc.lat, loc.lon], { icon: meIcon, interactive: false }).addTo(radarMap);
let frames = [];          // [{time, url}]
const radarLayer = new RadarLayer({ maxNativeZoom: 7, maxZoom: 10, zIndex: 300, keepBuffer: 1 }).addTo(radarMap);
let frameIdx = 0, holdLeft = 0;

async function loadRadar() {
  try {
    const res = await fetch(RADAR_INDEX, { cache: 'no-store' });
    const data = await res.json();
    const list = (data.radar?.past || []).concat(data.radar?.nowcast || []);
    // smoothed, with snow drawn on the same scale as rain
    frames = list.map((f) => ({ time: f.time, url: `${data.host}${f.path}/256/{z}/{x}/{y}/2/1_0.png` }));
    if (frameIdx >= frames.length) frameIdx = 0;
    radarLayer.setFrames(frames);
    const nowSec = Date.now() / 1000;
    $('#radar-bar').innerHTML = frames.map((f) => {
      const t = new Date(f.time * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/\s?[AP]\.?M\.?/i, '');
      const ago = Math.round((nowSec - f.time) / 60);
      return `<div class="f"><span class="t">${t}</span><span class="o">${ago <= 5 ? 'now' : '−' + ago + 'm'}</span><i></i></div>`;
    }).join('');
  } catch (e) {
    if (!frames.length) $('#radar-bar').innerHTML = '<div class="off">Radar offline</div>';
  }
}

function showFrame(i) {
  radarLayer.setFrame(i);
  [...$('#radar-bar').children].forEach((el, j) => { el.className = 'f' + (j === i ? ' on' : j < i ? ' past' : ''); });
}

function tickRadar() {
  if (!frames.length) return;
  if (frameIdx === frames.length - 1 && holdLeft > 0) { holdLeft--; return; }
  frameIdx = (frameIdx + 1) % frames.length;
  if (frameIdx === frames.length - 1) holdLeft = HOLD_FRAMES;
  showFrame(frameIdx);
}

loadRadar().then(() => { frameIdx = frames.length - 1; holdLeft = HOLD_FRAMES; showFrame(frameIdx); });
setInterval(tickRadar, FRAME_MS);
setInterval(loadRadar, RADAR_REFRESH);

/* ================= FLIGHTS ================= */
const flightMap = makeMap('flight-map', 9, '', { zoomSnap: 0.25, zoomDelta: 0.5 });
const flightMe = L.marker([loc.lat, loc.lon], { icon: meIcon, interactive: false }).addTo(flightMap);
const rangeCircle = L.circle([loc.lat, loc.lon], {
  radius: settings.radius * 1852, color: '#4fc3f7', weight: 1, opacity: 0.35, fill: false, dashArray: '4 6', interactive: false,
}).addTo(flightMap);
const trail = L.polyline([], { color: '#ffca28', weight: 2, opacity: 0.6, interactive: false }).addTo(flightMap);

const PLANE_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2c.8 0 1.3.9 1.3 2v5l7.7 4.5v2l-7.7-2.4V18l2.2 1.6V21L12 20l-3.5 1v-1.4l2.2-1.6v-4.9L3 15.5v-2l7.7-4.5V4c0-1.1.5-2 1.3-2z"/></svg>';

let aircraft = new Map();   // hex -> normalized aircraft
const markers = new Map();  // hex -> L.marker
const trails = new Map();   // hex -> [[lat,lon],...]
let selected = null;        // hex
let pinned = false;         // user tapped a plane
let lastFit = 0;            // when the map last auto-framed the selected plane (0 = reframe now)
let userTouchedAt = 0;      // pause auto-follow while someone pans/zooms by hand
const BLEND_S = 2.5;        // seconds to ease out a position correction after fresh data
let lastOk = 0, fails = 0, backoff = 0, pollTimer = null, source = '';

function normAdsbLol(json) {
  const now = (json.now || Date.now()) / 1000;
  return (json.ac || []).filter((a) => a.lat != null && a.lon != null).map((a) => ({
    hex: a.hex,
    callsign: (a.flight || '').trim(),
    reg: a.r || '',
    type: a.t || '',
    desc: a.desc || '',
    ground: a.alt_baro === 'ground',
    alt: typeof a.alt_baro === 'number' ? a.alt_baro : a.alt_geom ?? null,
    gs: a.gs ?? null,
    track: a.track ?? a.true_heading ?? null,
    vrate: a.baro_rate ?? a.geom_rate ?? null,
    lat: a.lat, lon: a.lon,
    t: now - (a.seen_pos || 0),
  }));
}

async function getJSON(url, ms = 12000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    if (!res.ok) { const err = new Error(`HTTP ${res.status}`); err.status = res.status; throw err; }
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function fetchAircraft() {
  const { lat, lon } = loc;
  const r = Math.min(settings.radius, 250);
  const json = await getJSON(`${PROXY}https://api.adsb.lol/v2/point/${lat.toFixed(4)}/${lon.toFixed(4)}/${r}`);
  source = 'adsb.lol';
  return normAdsbLol(json);
}

/* Where we draw a plane: dead-reckoned, plus a correction that fades out so new
   reports glide into place instead of snapping. */
function displayPos(a, nowSec) {
  const p = projected(a, nowSec);
  if (!a.corr) return p;
  const k = 1 - (nowSec - a.corrT) / BLEND_S;
  if (k <= 0) { a.corr = null; return p; }
  return [p[0] + a.corr[0] * k, p[1] + a.corr[1] * k];
}

/* Dead-reckon a position forward from its last report. */
function projected(a, nowSec) {
  if (a.ground || !a.gs || a.track == null) return [a.lat, a.lon];
  const dt = Math.max(0, Math.min(nowSec - a.t, 150));
  return destination(a.lat, a.lon, a.track, (a.gs * dt) / 3600);
}

async function poll() {
  clearTimeout(pollTimer);
  if (!loc.known) return;
  try {
    const list = await fetchAircraft();
    const next = new Map();
    const nowSec = Date.now() / 1000;
    list.forEach((a) => {
      next.set(a.hex, a);
      const prev = aircraft.get(a.hex);
      if (prev) {
        const was = displayPos(prev, nowSec), now = projected(a, nowSec);
        const dLat = was[0] - now[0], dLon = was[1] - now[1];
        if (Math.abs(dLat) < 0.2 && Math.abs(dLon) < 0.2) { a.corr = [dLat, dLon]; a.corrT = nowSec; }
      }
      const tr = trails.get(a.hex) || [];
      const last = tr[tr.length - 1];
      if (!last || last[0] !== a.lat || last[1] !== a.lon) tr.push([a.lat, a.lon]);
      if (tr.length > 40) tr.shift();
      trails.set(a.hex, tr);
    });
    [...trails.keys()].forEach((h) => { if (!next.has(h)) trails.delete(h); });
    aircraft = next;
    lastOk = Date.now();
    fails = 0;
    backoff = 0;
    chooseSelected();
  } catch (e) {
    fails++;
    backoff = retryDelay(fails);
    setStatus(e.status === 429 ? 'Flight feed rate-limited' : 'Network error', backoff);
  }
  pollTimer = setTimeout(poll, backoff || POLL_MS);
}

function chooseSelected() {
  const now = Date.now() / 1000;
  if (pinned && aircraft.has(selected)) return;
  pinned = false;
  let best = null, bestD = Infinity;
  aircraft.forEach((a) => {
    if (a.ground) return;
    const [la, lo] = projected(a, now);
    const d = distNm(loc.lat, loc.lon, la, lo);
    if (d < bestD) { bestD = d; best = a.hex; }
  });
  // Keep the current pick unless another is clearly closer (avoids flip-flopping).
  const cur = aircraft.get(selected);
  if (cur && !cur.ground && best !== selected) {
    const [la, lo] = projected(cur, now);
    if (distNm(loc.lat, loc.lon, la, lo) < bestD * 1.15 + 0.3) best = selected;
  }
  if (best !== selected) { selected = best; lastFit = 0; }
}

function setStatus(msg, retryMs) {
  const el = $('#flight-status');
  if (retryMs) {
    const until = Date.now() + retryMs;
    el.dataset.until = until;
    el.dataset.msg = msg;
  } else {
    delete el.dataset.until;
  }
}

function renderStatus() {
  const el = $('#flight-status');
  const age = lastOk ? Math.round((Date.now() - lastOk) / 1000) : null;
  let s = age == null ? 'Connecting…' : `${source} · updated ${age}s ago`;
  if (el.dataset.until && backoff && fails >= 3) {
    const left = Math.max(0, Math.round((+el.dataset.until - Date.now()) / 1000));
    s = `${el.dataset.msg} · retry in ${left}s` + (age != null ? ` · last ${age}s ago` : '');
  }
  if (!loc.known) s = 'Waiting for location access…';
  el.textContent = s;
}

function iconFor(rot, isSel) {
  const size = isSel ? 30 : 18;
  return L.divIcon({
    className: 'ac-icon' + (isSel ? ' sel' : ''),
    html: `<div style="width:${size}px;height:${size}px;transform:rotate(${rot}deg)">${PLANE_SVG}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  });
}

function renderPlanes() {
  const now = Date.now() / 1000;
  markers.forEach((m, h) => { if (!aircraft.has(h)) { flightMap.removeLayer(m); markers.delete(h); } });

  aircraft.forEach((a, h) => {
    const isSel = h === selected;
    let m = markers.get(h);
    if (!m) {
      m = L.marker(displayPos(a, now), { icon: iconFor(a.track || 0, isSel), zIndexOffset: isSel ? 1000 : 0, keyboard: false }).addTo(flightMap);
      m.on('click', () => { selected = h; pinned = true; lastFit = 0; userTouchedAt = 0; renderPlanes(); });
      m._rot = a.track || 0;
      m._sel = isSel;
      markers.set(h, m);
    } else if (m._sel !== isSel) {
      m.setIcon(iconFor(m._rot, isSel));
      m.setZIndexOffset(isSel ? 1000 : 0);
      m._sel = isSel;
    }
    if (isSel && a.callsign) {
      if (!m.getTooltip()) m.bindTooltip(a.callsign, { permanent: true, direction: 'right', offset: [14, 0], className: 'ac-label' });
      else if (m.getTooltip().getContent() !== a.callsign) m.setTooltipContent(a.callsign);
    } else if (m.getTooltip()) m.unbindTooltip();
  });

  renderSelected(now);
}

/* Per-frame: move every marker to its current estimated position. */
let frameNo = 0;
function animate() {
  const now = Date.now() / 1000;
  const view = flightMap.getBounds().pad(0.2);
  const all = ++frameNo % 30 === 0; // off-screen planes only need an occasional update
  markers.forEach((m, h) => {
    const a = aircraft.get(h);
    if (!a) return;
    const pos = displayPos(a, now);
    if (!all && h !== selected && !view.contains(pos)) return;
    m.setLatLng(pos);
    if (a.track != null) {
      const delta = ((a.track - m._rot + 540) % 360) - 180; // shortest way round
      if (Math.abs(delta) > 0.5) {
        m._rot += delta;
        const el = m.getElement()?.firstElementChild;
        if (el) el.style.transform = `rotate(${m._rot}deg)`;
      }
    }
  });
  const a = aircraft.get(selected);
  if (a && frameNo % 15 === 0) trail.setLatLngs([...(trails.get(a.hex) || []), displayPos(a, now)]);
  requestAnimationFrame(animate);
}
requestAnimationFrame(animate);

function renderSelected(now) {
  const a = aircraft.get(selected);
  $('#flight-empty').classList.toggle('hidden', !!a);
  $('#flight-details').classList.toggle('hidden', !a);
  if (!a) {
    trail.setLatLngs([]);
    $('#flight-empty').textContent = !loc.known ? 'Waiting for location…' : lastOk
      ? `No aircraft in the air within ${fmtDist(settings.radius)}`
      : fails >= 6 ? 'Flight feed is busy — still trying…' : 'Scanning the sky…';
    return;
  }
  const pos = displayPos(a, now);
  const d = distNm(loc.lat, loc.lon, pos[0], pos[1]);
  const b = bearing(loc.lat, loc.lon, pos[0], pos[1]);

  $('#f-callsign').textContent = a.callsign || a.reg || a.hex.toUpperCase();
  $('#f-badge').classList.toggle('hidden', d > 3);
  const vr = a.vrate == null ? '' : a.vrate > 300 ? ' ▲' : a.vrate < -300 ? ' ▼' : '';
  $('#f-alt').textContent = fmtAlt(a.alt) + vr;
  $('#f-spd').textContent = fmtSpd(a.gs);
  $('#f-dist').textContent = `${fmtDist(d)} ${d < 0.3 ? '' : compass(b)}`.trim();
  $('#f-hdg').textContent = a.track == null ? '--' : `${Math.round(a.track)}° ${compass(a.track)}`;

  followPlane(pos);
  lookup(a);
}

/* Keep you + the selected plane framed. The map glides with a plain pan, and if the
   zoom needs to change it does so afterwards in one animated step, which is far
   lighter than a combined fly animation on a small device. */
let following = false;
const FOLLOW_MAX_ZOOM = 11;
function followPlane(pos) {
  if (following || Date.now() - userTouchedAt < 20e3) return;
  const me = L.latLng(loc.lat, loc.lon), p = L.latLng(pos);
  const bounds = L.latLngBounds([me, p]);
  const fit = Math.min(FOLLOW_MAX_ZOOM, Math.floor(flightMap.getBoundsZoom(bounds, false, L.point(120, 120)) * 2) / 2);
  const z = flightMap.getZoom();
  const offView = !flightMap.getBounds().pad(-0.15).contains(p);
  const zoomIn = fit - z >= 1 && Date.now() - lastFit > 10e3;
  if (lastFit && !offView && !zoomIn) return;

  const first = !lastFit;
  following = true;
  setTimeout(() => { following = false; }, 4000); // never get stuck if an animation is interrupted
  lastFit = Date.now();
  const center = bounds.getCenter();
  const zoomTo = first || zoomIn || fit < z ? fit : z;
  const doZoom = () => {
    if (Math.abs(zoomTo - flightMap.getZoom()) < 0.01) { following = false; return; }
    flightMap.once('zoomend', () => { following = false; });
    flightMap.setZoom(zoomTo, { animate: true });
  };
  if (flightMap.getCenter().distanceTo(center) < 50) return doZoom();
  flightMap.once('moveend', doZoom);
  flightMap.panTo(center, { animate: true, duration: 1.8, easeLinearity: 0.35 });
}
['pointerdown', 'wheel', 'touchstart'].forEach((ev) =>
  flightMap.getContainer().addEventListener(ev, () => { userTouchedAt = Date.now(); }, { passive: true }));

/* ---------- route / aircraft lookups (adsbdb, cached) ---------- */
const routeCache = new Map();
const acCache = new Map();
let shownFor = null;

async function cached(cache, key, url, pick) {
  if (cache.has(key)) return cache.get(key);
  const p = getJSON(url, 10000).then((j) => (typeof j.response === 'object' ? pick(j.response) : null)).catch(() => null);
  cache.set(key, p);
  return p;
}

async function lookup(a) {
  const key = a.hex + '|' + a.callsign;
  if (shownFor === key) return;
  shownFor = key;
  fillSub(a, null);
  $('#f-route').classList.add('hidden');
  $('#f-photo').classList.add('hidden');

  const [route, info] = await Promise.all([
    a.callsign ? cached(routeCache, a.callsign, `${ADSBDB}/callsign/${encodeURIComponent(a.callsign)}`, (r) => r.flightroute) : null,
    cached(acCache, a.hex, `${ADSBDB}/aircraft/${a.hex}`, (r) => r.aircraft),
  ]);
  if (shownFor !== key) return;

  fillSub(a, info, route);
  if (route?.origin && route?.destination) {
    $('#f-from').textContent = route.origin.iata_code || route.origin.icao_code;
    $('#f-to').textContent = route.destination.iata_code || route.destination.icao_code;
    $('#f-from-city').textContent = route.origin.municipality || route.origin.name || '';
    $('#f-to-city').textContent = route.destination.municipality || route.destination.name || '';
    $('#f-route').classList.remove('hidden');
  }
  const photo = info?.url_photo_thumbnail || info?.url_photo;
  if (photo) {
    const img = $('#f-photo');
    img.onload = () => img.classList.remove('hidden');
    img.onerror = () => img.classList.add('hidden');
    img.src = photo;
  }
}

function fillSub(a, info, route) {
  const parts = [];
  if (route?.airline?.name) parts.push(route.airline.name);
  const model = info ? [info.manufacturer, info.type].filter(Boolean).join(' ') : a.desc || a.type;
  if (model) parts.push(model);
  const reg = info?.registration || a.reg;
  if (reg && reg !== a.callsign) parts.push(reg);
  $('#f-sub').textContent = parts.join(' · ') || a.hex.toUpperCase();
}

/* ---------- location ---------- */
function applyLocation(lat, lon, known = true) {
  loc.lat = lat; loc.lon = lon; loc.known = known;
  radarMe.setLatLng([lat, lon]);
  flightMe.setLatLng([lat, lon]);
  rangeCircle.setLatLng([lat, lon]);
  radarMap.setView([lat, lon], radarMap.getZoom());
  flightMap.setView([lat, lon], flightMap.getZoom());
  aircraft = new Map(); trails.clear(); selected = null; lastFit = 0;
  poll();
}

/* Use the device's location; only re-centre if it moved more than ~1 km. */
function locate() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(false);
    navigator.geolocation.getCurrentPosition(
      (p) => {
        const lat = +p.coords.latitude.toFixed(4), lon = +p.coords.longitude.toFixed(4);
        localStorage.setItem('sky-loc', JSON.stringify({ lat, lon }));
        if (!loc.known || distNm(loc.lat, loc.lon, lat, lon) > 0.5) applyLocation(lat, lon, true);
        resolve(true);
      },
      () => resolve(false),
      { enableHighAccuracy: false, timeout: 20000, maximumAge: 10 * 60e3 }
    );
  });
}

/* ---------- resize ---------- */
window.addEventListener('resize', () => { radarMap.invalidateSize(); flightMap.invalidateSize(); lastFit = 0; });

/* ---------- keep screen awake ---------- */
let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && document.visibilityState === 'visible') wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { keepAwake(); poll(); loadRadar(); }
});
keepAwake();

/* ---------- start ---------- */
setInterval(() => { renderPlanes(); renderStatus(); }, 500);

if (urlLoc) applyLocation(urlLoc.lat, urlLoc.lon, true);
else {
  if (savedLoc) applyLocation(savedLoc.lat, savedLoc.lon, true);
  locate();
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
