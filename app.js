'use strict';

/* ---------- config ---------- */
const PROXY = 'https://peekaframe.anjomous.workers.dev/__px/';
const RADAR_INDEX = 'https://api.rainviewer.com/public/weather-maps.json';
const ADSBDB = 'https://api.adsbdb.com/v0';
const FRAME_MS = 300;          // radar frame step
const HOLD_FRAMES = 6;         // extra ticks to hold on newest frame (~2 s)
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

const TILE = 512; // RainViewer's 512 px tiles: a quarter of the requests for the same area
const scratch = document.createElement('canvas');
scratch.width = scratch.height = TILE;
const scratchCtx = scratch.getContext('2d', { willReadFrequently: true });

async function decodeTile(url) {
  const res = await fetch(url);
  if (res.status === 404) return false; // no data for this tile
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  const src = await createImageBitmap(await res.blob());
  scratchCtx.clearRect(0, 0, TILE, TILE);
  scratchCtx.drawImage(src, 0, 0, TILE, TILE);
  src.close();
  const img = scratchCtx.getImageData(0, 0, TILE, TILE);
  recolor(img.data);
  return createImageBitmap(img);
}

/* Request pacing. RainViewer allows 500 tile requests a minute per IP address (bursts
   of 300), shared by every device and tab on the same network, and the loop needs
   every frame of every tile. So requests go through one queue: at most 6 at a time,
   about 6 a second after an initial burst of 100, newest frame first (for every
   tile on screen) and then back in time. Its "slow down" reply has no CORS header, so the browser only
   sees a network error: any failure pauses the whole queue for a while. */
const tileQueue = [];
let tilesInFlight = 0, tileTokens = 100, tokensAt = performance.now(), queueTimer = null, pausedUntil = 0, pauseMs = 0;
function pauseTiles() {
  if (performance.now() < pausedUntil) return; // several failures at once count as one
  pauseMs = Math.min(60e3, pauseMs ? pauseMs * 2 : 12e3);
  pausedUntil = Math.max(pausedUntil, performance.now() + pauseMs);
  tileTokens = 0;
}
function pumpTiles() {
  const now = performance.now();
  if (now < pausedUntil) {
    clearTimeout(queueTimer);
    queueTimer = setTimeout(() => { queueTimer = null; pumpTiles(); }, pausedUntil - now + 50);
    return;
  }
  tileTokens = Math.min(100, tileTokens + ((now - tokensAt) / 1000) * 6); // ~360/min
  tokensAt = now;
  while (tilesInFlight < 6 && tileTokens >= 1 && tileQueue.length) {
    let best = 0;
    for (let i = 1; i < tileQueue.length; i++) if (tileQueue[i].prio() < tileQueue[best].prio()) best = i;
    const job = tileQueue.splice(best, 1)[0];
    if (job.cancelled()) continue;
    tileTokens--;
    tilesInFlight++;
    job.run().finally(() => { tilesInFlight--; pumpTiles(); });
  }
  if (tileQueue.length && !queueTimer) queueTimer = setTimeout(() => { queueTimer = null; pumpTiles(); }, 250);
}

/* A single layer for the whole loop: every tile is one canvas that keeps all the
   frames as bitmaps and just redraws itself on each tick. Panning moves one layer
   of canvases instead of one per frame. A frame that fails to load is retried. */
const RadarLayer = L.GridLayer.extend({
  initialize(opts) {
    L.GridLayer.prototype.initialize.call(this, opts);
    this._frameList = [];
    this._idx = 0;
    this.on('tileunload', (e) => {
      const c = e.tile;
      c._dead = true;
      c._bmps?.forEach((b) => b && b.close());
      c._retry?.forEach((t) => clearTimeout(t));
    });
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
    c.width = c.height = TILE;
    c._coords = coords;
    c._bmps = new Map();   // frame time -> ImageBitmap | null (loading) | false (no data)
    c._tries = new Map();  // frame time -> failed attempts
    c._retry = new Map();  // frame time -> retry timer
    c._done = done;
    this._load(c);
    return c;
  },
  // Tell Leaflet the tile is ready once anything has come back (never synchronously: it ignores that).
  _finish(c) { const d = c._done; if (d) { c._done = null; setTimeout(() => d(null, c), 0); } },
  _load(c) {
    if (c._dead) return;
    const want = new Set(this._frameList.map((f) => f.time));
    c._bmps.forEach((b, t) => { if (!want.has(t)) { b && b.close(); c._bmps.delete(t); } });
    const { x, y, z } = c._coords;
    this._frameList.forEach((f) => {
      if (c._bmps.has(f.time) || c._retry.has(f.time)) return;
      c._bmps.set(f.time, null);
      tileQueue.push({
        cancelled: () => c._dead || !this._frameList.some((g) => g.time === f.time),
        prio: () => {
          const i = this._frameList.findIndex((g) => g.time === f.time);
          const key = `${x}:${y}:${z}`;
          const onScreen = this._tiles?.[key]?.current;
          return (this._frameList.length - i) * 2 + (onScreen ? 0 : 100); // newest first, on-screen first
        },
        run: () => decodeTile(L.Util.template(f.url, { x, y, z: z - 1 }))
          .then((bmp) => {
            pauseMs = 0; // requests are getting through again
            if (c._dead || !c._bmps.has(f.time)) return bmp && bmp.close();
            c._bmps.set(f.time, bmp);
            if (this._frameList[this._idx]?.time === f.time) this._draw(c);
            this._finish(c);
          })
          .catch(() => {
            // Most likely rate-limited: back off everything, then try this frame again (no giving up).
            c._bmps.delete(f.time);
            this._finish(c);
            pauseTiles();
            if (c._dead) return;
            const n = (c._tries.get(f.time) || 0) + 1;
            c._tries.set(f.time, n);
            const delay = Math.min(90e3, 10e3 * n);
            c._retry.set(f.time, setTimeout(() => { c._retry.delete(f.time); this._load(c); }, delay));
          }),
      });
    });
    pumpTiles();
    if (!this._frameList.length) this._draw(c);
  },
  // For each frame: is it loaded (or known empty) for every tile currently on screen?
  playable() {
    const tiles = Object.values(this._tiles || {}).filter((t) => t.current);
    return this._frameList.map((f) => tiles.every((t) => t.el._bmps.get(f.time) != null));
  },
  _draw(c) {
    const f = this._frameList[this._idx];
    let bmp = f && c._bmps.get(f.time);
    if (f && bmp == null) { // not loaded yet: show the nearest frame that is, rather than a hole
      for (let k = 1; k < this._frameList.length && bmp == null; k++) {
        for (const j of [this._idx - k, this._idx + k]) {
          const b = this._frameList[j] && c._bmps.get(this._frameList[j].time);
          if (b != null) { bmp = b; break; }
        }
      }
    }
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, TILE, TILE);
    if (bmp) ctx.drawImage(bmp, 0, 0);
  },
});

const radarMap = makeMap('radar-map', 7, ' &copy; <a href="https://www.rainviewer.com/">RainViewer</a>');
radarMap.setMaxZoom(10);
const radarMe = L.marker([loc.lat, loc.lon], { icon: meIcon, interactive: false }).addTo(radarMap);
let frames = [];          // [{time, url}]
const radarLayer = new RadarLayer({ tileSize: TILE, maxNativeZoom: 8, maxZoom: 10, zIndex: 300, keepBuffer: 0 }).addTo(radarMap);
let frameIdx = 0, holdLeft = 0;

async function loadRadar() {
  try {
    const res = await fetch(RADAR_INDEX, { cache: 'no-store' });
    const data = await res.json();
    const list = (data.radar?.past || []).concat(data.radar?.nowcast || []);
    // smoothed, with snow drawn on the same scale as rain
    frames = list.map((f) => ({ time: f.time, url: `${data.host}${f.path}/512/{z}/{x}/{y}/2/1_0.png` }));
    if (frameIdx >= frames.length) frameIdx = 0;
    radarLayer.setFrames(frames);
    $('#radar-bar').innerHTML = frames.map((f) => {
      const t = new Date(f.time * 1000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(/\s?[AP]M/i, '');
      return `<div class="f"><span class="t">${t}</span><span class="o"></span><i></i></div>`;
    }).join('');
    updateAges();
  } catch (e) {
    if (!frames.length) $('#radar-bar').innerHTML = '<div class="off">Radar offline</div>';
  }
}

// "How long ago" under each frame, kept current every second (whole minutes, rounded down).
function updateAges() {
  const nowSec = Date.now() / 1000;
  $('#radar-bar').querySelectorAll('.o').forEach((el, j) => {
    if (!frames[j]) return;
    const ago = Math.max(0, Math.floor((nowSec - frames[j].time) / 60));
    const txt = ago === 0 ? 'now' : '−' + ago + 'm';
    if (el.textContent !== txt) el.textContent = txt;
  });
}

function showFrame(i, ready = radarLayer.playable()) {
  radarLayer.setFrame(i);
  [...$('#radar-bar').children].forEach((el, j) => {
    el.className = 'f' + (j === i ? ' on' : j < i ? ' past' : '') + (ready[j] ? '' : ' wait');
  });
}

/* Step to the next frame that every tile on screen has, so no square ever freezes or
   shows a different time than its neighbours while the rest are still loading. */
function tickRadar() {
  if (!frames.length) return;
  const ready = radarLayer.playable();
  const last = ready.lastIndexOf(true);
  if (last < 0) return showFrame(frameIdx, ready);
  if (frameIdx === last && holdLeft > 0 && ready[frameIdx]) { holdLeft--; return showFrame(frameIdx, ready); }
  let next = frameIdx;
  for (let k = 1; k <= frames.length; k++) {
    const j = (frameIdx + k) % frames.length;
    if (ready[j]) { next = j; break; }
  }
  frameIdx = next;
  if (frameIdx === last) holdLeft = HOLD_FRAMES;
  showFrame(frameIdx, ready);
}

loadRadar().then(() => { frameIdx = frames.length - 1; holdLeft = HOLD_FRAMES; showFrame(frameIdx); });
setInterval(tickRadar, FRAME_MS);
setInterval(loadRadar, RADAR_REFRESH);
setInterval(updateAges, 1000);

/* ================= FLIGHTS: map on top, table below ================= */
const MAX_ROWS = 20;       // rows rendered (the pane shows as many as fit)
const ROUTE_ROWS = 15;     // look up routes for the nearest this many

const flightMap = makeMap('flight-map', 9, '', { zoomSnap: 0.25, zoomDelta: 0.5 });
const flightMe = L.marker([loc.lat, loc.lon], { icon: meIcon, interactive: false }).addTo(flightMap);
const rangeCircle = L.circle([loc.lat, loc.lon], {
  radius: settings.radius * 1852, color: '#4fc3f7', weight: 1, opacity: 0.35, fill: false, dashArray: '4 6', interactive: false,
}).addTo(flightMap);
const trail = L.polyline([], { color: '#ffca28', weight: 2, opacity: 0.6, interactive: false }).addTo(flightMap);

const PLANE_SVG = '<svg viewBox="0 0 24 24"><path d="M12 2c.8 0 1.3.9 1.3 2v5l7.7 4.5v2l-7.7-2.4V18l2.2 1.6V21L12 20l-3.5 1v-1.4l2.2-1.6v-4.9L3 15.5v-2l7.7-4.5V4c0-1.1.5-2 1.3-2z"/></svg>';

let aircraft = new Map();   // hex -> normalized aircraft
const markers = new Map();  // hex -> L.marker
const trails = new Map();   // hex -> [[lat,lon],...] reported positions
let selected = null;        // hex of the plane the user tapped (none on load)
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
    if (selected && !aircraft.has(selected)) select(null); // it flew out of range
    renderTable();
  } catch (e) {
    fails++;
    backoff = retryDelay(fails);
    setStatus(e.status === 429 ? 'Flight feed rate-limited' : 'Network error', backoff);
  }
  pollTimer = setTimeout(poll, backoff || POLL_MS);
}

/* Tap a plane (map or table) to select it and have the map follow it; tap it again,
   or tap the selected one's row, to clear the selection and return to your location. */
function select(hex) {
  selected = hex && hex !== selected ? hex : null;
  lastFit = 0;
  userTouchedAt = 0;
  trail.setLatLngs([]);
  if (!selected) flightMap.panTo([loc.lat, loc.lon], { animate: true, duration: 1.2 });
  renderPlanes();
  renderTable();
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
  const n = [...aircraft.values()].filter((a) => !a.ground).length;
  let s = age == null ? 'Connecting…' : `${n} in the air within ${fmtDist(settings.radius)} · ${source} · updated ${age}s ago`;
  if (el.dataset.until && backoff && fails >= 3) {
    const left = Math.max(0, Math.round((+el.dataset.until - Date.now()) / 1000));
    s = `${el.dataset.msg} · retry in ${left}s` + (age != null ? ` · last ${age}s ago` : '');
  }
  if (!loc.known) s = 'Waiting for location access…';
  el.textContent = s;
}

function iconFor(rot, isSel) {
  const size = isSel ? 30 : 22;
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
      m.on('click', () => select(h));
      m._rot = a.track || 0;
      m._sel = isSel;
      markers.set(h, m);
    } else if (m._sel !== isSel) {
      m.setIcon(iconFor(m._rot, isSel));
      m.setZIndexOffset(isSel ? 1000 : 0);
      m._sel = isSel;
    }
    if (isSel && a.callsign) {
      if (!m.getTooltip()) m.bindTooltip(a.callsign, { permanent: true, direction: 'right', offset: [16, 0], className: 'ac-label' });
      else if (m.getTooltip().getContent() !== a.callsign) m.setTooltipContent(a.callsign);
    } else if (m.getTooltip()) m.unbindTooltip();
  });

  const sel = aircraft.get(selected);
  if (sel) followPlane(displayPos(sel, now));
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

/* Keep the selected plane in view without ever changing the zoom: when it nears the
   edge, glide the map over (to the midpoint between you and the plane if both fit,
   otherwise to the plane). */
let following = false;
function followPlane(pos) {
  if (following || Date.now() - userTouchedAt < 20e3) return;
  const p = L.latLng(pos);
  if (lastFit && flightMap.getBounds().pad(-0.15).contains(p)) return;
  if (!lastFit && flightMap.getBounds().pad(-0.1).contains(p)) { lastFit = Date.now(); return; } // already visible
  const bounds = L.latLngBounds([[loc.lat, loc.lon], p]);
  const bothFit = flightMap.getBoundsZoom(bounds, false, L.point(80, 80)) >= flightMap.getZoom();
  following = true;
  setTimeout(() => { following = false; }, 3000); // never get stuck if an animation is interrupted
  lastFit = Date.now();
  flightMap.once('moveend', () => { following = false; });
  flightMap.panTo(bothFit ? bounds.getCenter() : p, { animate: true, duration: 1.8, easeLinearity: 0.35 });
}
['pointerdown', 'wheel', 'touchstart'].forEach((ev) =>
  flightMap.getContainer().addEventListener(ev, () => { userTouchedAt = Date.now(); }, { passive: true }));

/* ---------- routes (adsbdb), fetched two at a time and cached ---------- */
const routeCache = new Map(); // callsign -> {from, to} | null (unknown) | 'pending'
const routeQueue = [];
let routeActive = 0;

function wantRoute(cs) {
  if (!cs || routeCache.has(cs)) return;
  routeCache.set(cs, 'pending');
  routeQueue.push(cs);
  pumpRoutes();
}
function pumpRoutes() {
  while (routeActive < 2 && routeQueue.length) {
    const cs = routeQueue.shift();
    routeActive++;
    getJSON(`${ADSBDB}/callsign/${encodeURIComponent(cs)}`, 10000)
      .then((j) => {
        const r = typeof j.response === 'object' ? j.response.flightroute : null;
        routeCache.set(cs, r?.origin && r?.destination
          ? { from: r.origin.iata_code || r.origin.icao_code, to: r.destination.iata_code || r.destination.icao_code }
          : null);
      })
      .catch((e) => { if (e.status === 404) routeCache.set(cs, null); else routeCache.delete(cs); }) // retry later
      .finally(() => { routeActive--; pumpRoutes(); });
  }
}

/* ---------- table ---------- */
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function renderTable() {
  const now = Date.now() / 1000;
  const rows = [];
  aircraft.forEach((a) => {
    if (a.ground) return;
    const [la, lo] = displayPos(a, now);
    rows.push({ a, d: distNm(loc.lat, loc.lon, la, lo), b: bearing(loc.lat, loc.lon, la, lo) });
  });
  rows.sort((x, y) => x.d - y.d);
  rows.slice(0, ROUTE_ROWS).forEach((r) => wantRoute(r.a.callsign));

  const m = metric();
  $('#h-alt').textContent = m ? 'Alt m' : 'Alt ft';
  $('#h-spd').textContent = m ? 'km/h' : 'Kt';
  $('#h-dist').textContent = m ? 'km' : 'Mi';

  $('#flight-rows').innerHTML = rows.slice(0, MAX_ROWS).map(({ a, d, b }) => {
    const route = routeCache.get(a.callsign);
    const routeTxt = route && route !== 'pending' ? `${esc(route.from)}<span class="arr">→</span>${esc(route.to)}` : route === 'pending' ? '<span class="dim">…</span>' : '<span class="dim">—</span>';
    const alt = a.alt == null ? '--' : fmt(m ? a.alt * 0.3048 : a.alt);
    const vr = a.vrate == null ? '' : a.vrate > 300 ? '<span class="up">▲</span>' : a.vrate < -300 ? '<span class="down">▼</span>' : '';
    const spd = a.gs == null ? '--' : fmt(m ? a.gs * 1.852 : a.gs);
    const dv = m ? d * 1.852 : d * 1.15078;
    const dist = dv < 10 ? dv.toFixed(1) : fmt(dv);
    return `<tr data-hex="${esc(a.hex)}"${a.hex === selected ? ' class="sel"' : ''}>
      <td class="cs">${d <= 3 ? '<span class="plane">✈</span>' : ''}${esc(a.callsign || a.reg || a.hex.toUpperCase())}</td>
      <td class="rt">${routeTxt}</td>
      <td class="ty">${esc(a.type || '—')}</td>
      <td class="num">${alt}${vr}</td>
      <td class="num">${spd}</td>
      <td class="num">${dist}<small>${d < 0.3 ? '' : compass(b)}</small></td>
    </tr>`;
  }).join('');

  // Drop any row that would be cut off at the bottom of the pane.
  const wrap = $('.table-wrap');
  [...$('#flight-rows').children].forEach((tr) => { if (tr.offsetTop + tr.offsetHeight > wrap.clientHeight) tr.remove(); });

  const empty = $('#flight-empty');
  empty.classList.toggle('hidden', rows.length > 0);
  if (!rows.length) {
    empty.textContent = !loc.known ? 'Waiting for location…'
      : lastOk ? `No aircraft in the air within ${fmtDist(settings.radius)}`
      : fails >= 6 ? 'Flight feed is busy — still trying…' : 'Scanning the sky…';
  }
}

$('#flight-rows').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-hex]');
  if (tr) select(tr.dataset.hex);
});

/* ---------- location ---------- */
function applyLocation(lat, lon, known = true) {
  loc.lat = lat; loc.lon = lon; loc.known = known;
  radarMe.setLatLng([lat, lon]);
  flightMe.setLatLng([lat, lon]);
  rangeCircle.setLatLng([lat, lon]);
  radarMap.setView([lat, lon], radarMap.getZoom());
  flightMap.setView([lat, lon], flightMap.getZoom());
  aircraft = new Map(); trails.clear(); selected = null; trail.setLatLngs([]); lastFit = 0;
  renderTable();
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
setInterval(renderPlanes, 500);
setInterval(() => { renderTable(); renderStatus(); }, 1000);

if (urlLoc) applyLocation(urlLoc.lat, urlLoc.lon, true);
else {
  if (savedLoc) applyLocation(savedLoc.lat, savedLoc.lon, true);
  locate();
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
