import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

/* ───────────────────────── 1. DATA ───────────────────────── */
const SHEET_ID = '1ezVX8CuAOnp07PdeSxoLL6-GeNhf0EbjrXgXw3nn7bY';
const SHEET_URLS = [
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&gid=0`,
  `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=0`,
];
const REQUIRED = ['직원ID', '나이', '이직', '부서', '직급', '직무', '월급여', '야근여부',
  '근속년수(회사)', '직무만족도', '일삶균형만족도'];

// RFC4180 CSV parser: quotes, escaped quotes, commas and newlines inside quotes
function parseCSV(s) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.length > 1 || (r[0] ?? '') !== '');
}

async function fetchSheet() {
  let lastErr;
  for (const url of SHEET_URLS) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (!text.includes('직원ID')) throw new Error('예상한 시트 형식이 아닙니다');
      return text;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

function buildData(text) {
  const rows = parseCSV(text);
  const header = rows[0].map(h => h.trim());
  const missingCols = REQUIRED.filter(c => !header.includes(c));
  if (missingCols.length) throw new Error(`필수 컬럼 없음: ${missingCols.join(', ')}`);
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const body = rows.slice(1);
  let missing = 0; const seen = new Set(); let dup = 0;
  const emps = [];
  for (const r of body) {
    const get = k => (r[idx[k]] ?? '').trim();
    if (REQUIRED.some(k => get(k) === '')) { missing++; continue; }
    const id = get('직원ID');
    if (seen.has(id)) { dup++; continue; }
    seen.add(id);
    emps.push({
      id, left: get('이직') === '1', dept: get('부서'), grade: get('직급'), job: get('직무'),
      ot: get('야근여부') === 'Yes', pay: +get('월급여'), age: +get('나이'),
      tenure: +get('근속년수(회사)'), jsat: +get('직무만족도'), wlb: +get('일삶균형만족도'),
    });
  }
  // derived fields
  const avgBy = key => {
    const m = {};
    for (const e of emps) { (m[e[key]] ||= [0, 0]); m[e[key]][0] += e.pay; m[e[key]][1]++; }
    return Object.fromEntries(Object.entries(m).map(([k, [s, n]]) => [k, s / n]));
  };
  const deptAvg = avgBy('dept'), gradeAvg = avgBy('grade');
  for (const e of emps) {
    e.payDept = e.pay < deptAvg[e.dept] ? '평균 미만' : '평균 이상';
    e.payGrade = e.pay < gradeAvg[e.grade] ? '평균 미만' : '평균 이상';
    e.ageBand = e.age < 30 ? '30세 미만' : e.age < 40 ? '30대' : '40세 이상';
    e.tenureBand = e.tenure <= 2 ? '2년 이하' : '2년 초과';
  }
  return { emps, cols: header.length, missing, dup, loadedAt: new Date() };
}

const stat = arr => { const n = arr.length, l = arr.filter(e => e.left).length; return { n, l, r: n ? l / n : 0 }; };
const pct = (r, d = 1) => `${(r * 100).toFixed(d)}%`;
const fmt = n => Math.round(n).toLocaleString('ko-KR');
const uniq = (arr, k) => [...new Set(arr.map(e => e[k]))];

function pearson(xs, ys) {
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxy += dx * dy; sxx += dx * dx; syy += dy * dy; }
  return sxy / Math.sqrt(sxx * syy);
}

/* ───────────────────────── 2. CANVAS ENGINE ───────────────────────── */
const COL = {
  stay: [79, 74, 67], gold: [233, 194, 122], text: [242, 237, 228], sub: [140, 133, 121],
  frame: [46, 43, 39], line: [28, 26, 23],
};
const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const lerp = (a, b, t) => a + (b - a) * t;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

function cubicBezier(x1, y1, x2, y2) {
  const bx = u => 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u * u * x2 + u ** 3;
  const by = u => 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u * u * y2 + u ** 3;
  const dbx = u => 3 * (1 - u) ** 2 * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (1 - x2);
  return t => {
    if (t <= 0) return 0; if (t >= 1) return 1;
    let u = t;
    for (let i = 0; i < 8; i++) { const d = dbx(u); const x = bx(u) - t; if (Math.abs(x) < 1e-5 || !d) break; u -= x / d; }
    return by(Math.min(1, Math.max(0, u)));
  };
}
const ease = cubicBezier(0.16, 1, 0.3, 1);
const DUR = 750, STAGGER = 120;

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
let dots = [];          // {e, x,y,s,c,a, f:{...}, t:{...}, delay}
let overlay = { labels: [], frames: [], hits: [], hollow: [] };
let prevOverlay = null;
let animStart = 0;
let hover = null;
let flashIds = null, flashUntil = 0;
let hollowSet = new Set();
let tilt = null;        // scene 1: stayer mass tips over before it drops {start, px, py}
let shakeAt = 0;        // scene 1: landing thud
const rnd = (i, k = 0) => { const v = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return v - Math.floor(v); };
const easeIn = t => t * t * t;
// gravity: accelerate down, then a small rebound on landing
const dropEase = t => t < 0.72 ? (t / 0.72) ** 2 : 1 - 0.045 * Math.sin(Math.PI * (t - 0.72) / 0.28);

function resize() {
  const r = cv.getBoundingClientRect();
  DPR = Math.min(2, window.devicePixelRatio || 1);
  W = r.width; H = r.height;
  cv.width = W * DPR; cv.height = H * DPR;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}

function applyLayout(layout, { instant = false } = {}) {
  const now = performance.now();
  // stagger by target order (top-left first), max 120ms
  const order = [...layout.targets.keys()].sort((a, b) => {
    const A = layout.targets.get(a), B = layout.targets.get(b);
    return (A.x - B.x) || (A.y - B.y);
  });
  const rank = new Map(order.map((k, i) => [k, i]));
  for (let i = 0; i < dots.length; i++) {
    const d = dots[i];
    const t = layout.targets.get(i);
    d.f = { x: d.x, y: d.y, s: d.s, c: d.c.slice(), a: d.a };
    d.t = t;
    d.delay = instant || reduceMotion ? 0 : (rank.get(i) / dots.length) * STAGGER;
    d.dur = DUR; d.ez = ease;
    if (layout.timing && !instant && !reduceMotion) Object.assign(d, layout.timing(d));
  }
  // reduced motion: move instantly, still change colour
  if (reduceMotion) for (const d of dots) { d.f.x = d.t.x; d.f.y = d.t.y; d.f.s = d.t.s; }
  prevOverlay = overlay;
  overlay = layout.overlay;
  animStart = instant ? now - DUR - STAGGER : now;
}

function frame(now) {
  ctx.clearRect(0, 0, W, H);
  const g = Math.min(1, (now - animStart) / (DUR + STAGGER));
  // previous overlay fades out, new fades in
  if (prevOverlay && g < 1) drawOverlay(prevOverlay, 1 - ease(Math.min(1, g * 2)));
  drawOverlay(overlay, ease(Math.max(0, (g - 0.35) / 0.65)));

  const flashing = flashIds && now < flashUntil;
  // landing thud: a short shake of the whole canvas
  const since = now - shakeAt, shaking = shakeAt && since > 0 && since < 220;
  ctx.save();
  if (shaking) ctx.translate((rnd(now | 0) - 0.5) * 4 * (1 - since / 220), (rnd(now | 0, 1) - 0.5) * 4 * (1 - since / 220));
  // tilt angle: tips over for 380ms, rights itself while falling
  let ang = 0;
  if (tilt) {
    const t = now - tilt.start;
    ang = t < 380 ? -0.05 * ease(t / 380) : t < 1250 ? -0.05 * (1 - easeIn(Math.min(1, (t - 380) / 870))) : 0;
  }
  const ca = Math.cos(ang), sa = Math.sin(ang);
  for (const d of dots) {
    if (!d.t) continue;
    const p = (d.ez || ease)(Math.min(1, Math.max(0, (now - animStart - d.delay) / (d.dur || DUR))));
    d.x = lerp(d.f.x, d.t.x, p); d.y = lerp(d.f.y, d.t.y, p); d.s = lerp(d.f.s, d.t.s, p);
    d.a = lerp(d.f.a, d.t.a, p);
    d.c = [0, 1, 2].map(k => lerp(d.f.c[k], d.t.c[k], p));
    if (d.a <= 0.01) continue;
    const c = flashing && flashIds.has(d.i) && !d.e.left ? COL.text : d.c;
    let x = d.x, y = d.y;
    if (ang && !d.e.left) { const dx = x - tilt.px, dy = y - tilt.py; x = tilt.px + dx * ca - dy * sa; y = tilt.py + dx * sa + dy * ca; }
    if (hollowSet.has(d.i)) {
      ctx.strokeStyle = rgb(COL.gold, d.a); ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, d.s - 1, d.s - 1);
      continue;
    }
    ctx.fillStyle = rgb(c, d.a);
    ctx.fillRect(x, y, d.s, d.s);
  }
  ctx.restore();
  // scene 7: staircase blocks drawn as squares, popping in one block after another
  for (const b of overlay.stair || []) {
    const a = Math.min(1, Math.max(0, (now - animStart - 350 - b.delay) / 450));
    if (a <= 0) continue;
    for (let k = 0; k < b.n; k++) {
      const col = k % b.cols, row = Math.floor(k / b.cols);
      ctx.fillStyle = rgb(k < b.l ? COL.gold : (b.hi ? COL.sub : COL.stay), a);
      ctx.fillRect(b.x + col * b.step, b.base - (row + 1) * b.step, b.size, b.size);
    }
  }
  // hollow squares (scenario scale) — drawn on top
  const ho = overlay.hollow || [];
  ctx.strokeStyle = rgb(COL.gold, 1); ctx.lineWidth = 1;
  for (const h of ho) ctx.strokeRect(h.x + 0.5, h.y + 0.5, h.s - 1, h.s - 1);
  // hover frame
  if (hover) { ctx.strokeStyle = rgb(COL.gold, 1); ctx.strokeRect(hover.x - 2.5, hover.y - 2.5, hover.w + 5, hover.h + 5); }
  requestAnimationFrame(frame);
}

function drawOverlay(o, alpha) {
  if (alpha <= 0) return;
  ctx.save(); ctx.globalAlpha = alpha;
  for (const fr of o.frames) {
    ctx.strokeStyle = rgb(fr.color || COL.frame); ctx.lineWidth = 1;
    if (fr.type === 'line') { ctx.beginPath(); ctx.moveTo(fr.x1, fr.y1 + .5); ctx.lineTo(fr.x2, fr.y2 + .5); ctx.stroke(); }
    else ctx.strokeRect(fr.x + .5, fr.y + .5, fr.w, fr.h);
  }
  for (const l of o.labels) {
    ctx.font = `${l.weight || 400} ${l.size || 11}px "Geist Mono", ui-monospace, monospace`;
    ctx.fillStyle = rgb(l.color || COL.sub);
    ctx.textAlign = l.align || 'left'; ctx.textBaseline = l.base || 'alphabetic';
    ctx.fillText(l.text, l.x, l.y);
  }
  ctx.restore();
}

/* ───────────────────────── 3. LAYOUTS ───────────────────────── */
// fill a block bottom-up: leavers first so gold rises from the floor
function sortForBlock(list) { return [...list].sort((a, b) => (b.e.left - a.e.left) || (a.i - b.i)); }

function fillBlock(targets, list, cols, x0, yBottom, step, size, style) {
  const sorted = sortForBlock(list);
  sorted.forEach((d, k) => {
    const col = k % cols, row = Math.floor(k / cols);
    const st = style(d);
    targets.set(d.i, { x: x0 + col * step, y: yBottom - (row + 1) * step, s: size, c: st.c, a: st.a });
  });
  return Math.ceil(sorted.length / cols);
}

const baseStyle = d => ({ c: d.e.left ? COL.gold : COL.stay, a: 1 });

function heapGeom() {
  const cols = Math.max(30, Math.round(Math.sqrt(dots.length * (W / H)) * 0.9));
  const rows = Math.ceil(dots.length / cols);
  const step = Math.min((W * 0.78) / cols, (H * 0.7) / rows);
  return { cols, rows, step, size: step * 0.72, x0: (W - cols * step) / 2, yB: (H + rows * step) / 2 };
}
const emptyOverlay = () => ({ labels: [], frames: [], hits: [], hollow: [] });

// mode 'all': everyone in one block, leavers lit gold at the bottom
// mode 'scatter': leavers drift off to the left one by one, fading
// mode 'collapse': stayers drop down to fill the gaps; leavers stay gone
function layoutHeap(mode = 'all') {
  const g = heapGeom(), targets = new Map();
  fillBlock(targets, dots, g.cols, g.x0, g.yB, g.step, g.size, baseStyle);
  if (mode === 'all') return { targets, overlay: emptyOverlay() };
  for (const d of dots) {
    if (!d.e.left) continue;
    const t = targets.get(d.i);
    targets.set(d.i, { ...t, x: -40 - rnd(d.i, 1) * W * 0.35, y: t.y + (rnd(d.i, 2) - 0.5) * H * 0.45, a: 0 });
  }
  if (mode === 'scatter') {
    return { targets, overlay: emptyOverlay(),
      timing: d => d.e.left ? { delay: rnd(d.i, 3) * 2200, dur: 1500 + rnd(d.i, 4) * 1100, ez: easeIn } : { delay: 0, dur: 1 } };
  }
  // collapse: each column falls straight down under gravity, filling the holes the leavers left
  const byCol = new Map();
  for (const d of dots) {
    if (d.e.left) continue;
    const t = targets.get(d.i), col = Math.round((t.x - g.x0) / g.step);
    (byCol.get(col) || byCol.set(col, []).get(col)).push([d, t]);
  }
  for (const list of byCol.values()) {
    list.sort((a, b) => b[1].y - a[1].y);                       // bottom first
    list.forEach(([d, t], k) => targets.set(d.i, { ...t, y: g.yB - (k + 1) * g.step, c: COL.stay, a: 1 }));
  }
  return { targets, overlay: emptyOverlay(), geom: g,
    timing: d => d.e.left ? { delay: 0, dur: 1 } : { delay: 260 + rnd(d.i, 5) * 40, dur: 900, ez: dropEase } };
}

// groups: [{key, label, sub, items:[dot], hi:bool, pairStart:bool}]
function layoutBars(groups, cols, { pair = false } = {}) {
  const targets = new Map(), labels = [], frames = [], hits = [];
  const gapCols = pair ? 1 : 3, pairGap = 4;
  let totalCols = groups.length * cols;
  groups.forEach((g, i) => { if (i) totalCols += pair ? (i % 2 ? gapCols : pairGap) : gapCols; });
  const maxRows = Math.max(...groups.map(g => Math.ceil(g.items.length / cols)));
  const top = 56, bottom = 108, side = 28;
  const step = Math.min((W - side * 2) / totalCols, (H - top - bottom) / maxRows);
  const size = step * 0.72;
  const baseline = H - bottom;
  let x = (W - totalCols * step) / 2;
  groups.forEach((g, i) => {
    if (i) x += (pair ? (i % 2 ? gapCols : pairGap) : gapCols) * step;
    const rows = fillBlock(targets, g.items, cols, x, baseline, step, size, baseStyle);
    const s = stat(g.items.map(d => d.e));
    const cx = x + (cols * step) / 2 - (step - size) / 2;
    labels.push({ x: cx, y: baseline + 18, text: g.label, align: 'center', color: COL.text, size: 11.5 });
    labels.push({ x: cx, y: baseline + 34, text: g.sub ?? `${fmt(s.n)}명`, align: 'center', size: 10.5 });
    labels.push({ x: cx, y: baseline + 50, text: pct(s.r), align: 'center', color: g.hi ? COL.gold : COL.sub, size: 12, weight: 500 });
    hits.push({ x, y: baseline - rows * step, w: cols * step - (step - size), h: rows * step - (step - size),
      text: `${g.tipTitle || g.label}\n인원 ${fmt(s.n)}명 · 이직 ${fmt(s.l)}명\n이직률 ${pct(s.r)}` });
    if (pair && i % 2 === 0) labels.push({ x: x + cols * step + (gapCols * step) / 2, y: baseline + 66, text: g.pairLabel, align: 'center', color: COL.text, size: 11.5 });
    x += cols * step;
  });
  frames.push({ type: 'line', x1: side, x2: W - side, y1: baseline + 4, y2: baseline + 4, color: COL.frame });
  return { targets, overlay: { labels, frames, hits, hollow: [] } };
}

const DIM_KEY = { grade: 'grade', dept: 'dept', job: 'job' };

// building: floors stacked; each floor = two "tanks" of equal height
// left = overtime, right = no overtime. Width shows headcount, the gold level shows the attrition rate.
function layoutBuilding(dim = 'grade', { styleFn = baseStyle } = {}) {
  const key = DIM_KEY[dim];
  let floors = uniq(dots.map(d => d.e), key).map(k => ({ k, items: dots.filter(d => d.e[key] === k) }));
  if (dim === 'grade') floors.sort((a, b) => a.k.localeCompare(b.k));          // G1 first = bottom
  else floors.sort((a, b) => b.items.length - a.items.length);                 // largest at bottom
  floors.forEach(f => { f.ot = f.items.filter(d => d.e.ot); f.no = f.items.filter(d => !d.e.ot); });

  const gutter = dim === 'grade' ? 56 : 186, band = 22, top = 78, bottom = 52, right = 58, gapCols = 7;
  let best = null;
  for (let R = 4; R <= 30; R++) {
    const otC = Math.max(...floors.map(f => Math.max(1, Math.ceil(f.ot.length / R))));
    const noC = Math.max(...floors.map(f => Math.max(1, Math.ceil(f.no.length / R))));
    const step = Math.min((W - gutter - right) / (otC + gapCols + noC), (H - top - bottom - floors.length * band) / (floors.length * R));
    if (!best || step > best.step) best = { R, otC, step };
  }
  const { R, otC, step } = best; const size = step * 0.72;
  const targets = new Map(), labels = [], frames = [], hits = [];
  const xL = gutter, xR = gutter + (otC + gapCols) * step;
  let y = H - bottom;
  const buildingBottom = y;
  floors.forEach(f => {
    const tankTop = y - R * step;
    const wings = [
      { list: f.ot, x: xL, name: '야근', color: COL.gold },
      { list: f.no, x: xR, name: '야근 안 함', color: COL.sub },
    ];
    for (const w of wings) {
      const cols = Math.max(1, Math.ceil(w.list.length / R));
      fillBlock(targets, w.list, cols, w.x, y, step, size, styleFn);
      const s = stat(w.list.map(d => d.e)), wingW = cols * step - (step - size);
      // gold level = leavers / columns rows = rate × tank height
      const ly = y - (s.l / cols) * step;
      frames.push({ type: 'line', x1: w.x - 2, x2: w.x + wingW + 2, y1: ly, y2: ly, color: w.color });
      labels.push({ x: w.x + wingW + 6, y: ly, text: pct(s.r), base: 'middle', color: w.color, size: 12, weight: 500 });
      labels.push({ x: w.x, y: tankTop - 6, text: `${w.name} ${fmt(s.n)}명`, color: COL.sub, size: 10 });
      hits.push({ x: w.x, y: tankTop, w: wingW, h: R * step, text: `${f.k} · ${w.name}\n인원 ${fmt(s.n)}명 · 이직 ${fmt(s.l)}명\n이직률 ${pct(s.r)}` });
    }
    labels.push({ x: gutter - 12, y: y - (R * step) / 2, text: f.k, align: 'right', base: 'middle', color: COL.text, size: dim === 'grade' ? 12 : 10.5 });
    frames.push({ type: 'line', x1: gutter - 6, x2: W - 8, y1: y + 2, y2: y + 2, color: COL.frame });
    y = tankTop - band;
  });
  labels.push({ x: xL, y: y + band - 22, text: '야근', color: COL.gold, size: 12, weight: 500 });
  labels.push({ x: xR, y: y + band - 22, text: '야근 안 함', color: COL.sub, size: 12, weight: 500 });
  labels.push({ x: W - 8, y: y + band - 22, text: '골드 수위 = 이직률', align: 'right', color: COL.sub, size: 10 });
  return { targets, overlay: { labels, frames, hits, hollow: [] }, floors, buildingBottom };
}

// scene 7: narrowing staircase. Block 0 = every employee (real dots); each later block adds one condition.
const FILTER_ORDER = ['grade', 'ot', 'tenureBand', 'ageBand', 'dept'];
const otLabel = v => v === 'Yes' ? '야근함' : '야근 안 함';
function stairSteps() {
  const steps = [{ label: '전체', emps: D.emps }];
  let cur = D.emps;
  for (const k of FILTER_ORDER) {
    const v = state.filters[k];
    if (v === '전체') continue;
    cur = cur.filter(e => k === 'ot' ? (v === 'Yes') === e.ot : e[k] === v);
    steps.push({ label: `+ ${k === 'ot' ? otLabel(v) : v}`, emps: cur });
  }
  return steps;
}
function layoutStair() {
  const steps = stairSteps();
  const blocks = steps.map(st => { const s = stat(st.emps); const cols = Math.max(2, Math.ceil(Math.sqrt(s.n * 1.15))); return { ...s, label: st.label, cols, rows: Math.ceil(s.n / cols) }; });
  const gapCols = 5, top = 300, bottom = 110, side = 28;
  const totalCols = blocks.reduce((a, b) => a + b.cols, 0) + gapCols * (blocks.length - 1);
  const step = Math.min((W - side * 2) / totalCols, (H - top - bottom) / blocks[0].rows, 14);
  const size = step * 0.72, base = H - bottom;
  const targets = new Map(), labels = [], frames = [], hits = [], stair = [];
  let x = (W - totalCols * step) / 2;
  blocks.forEach((b, i) => {
    const last = i === blocks.length - 1 && i > 0;
    if (i === 0) fillBlock(targets, dots, b.cols, x, base, step, size, d => ({ c: d.e.left ? COL.gold : COL.stay, a: 1 }));
    else stair.push({ x, base, cols: b.cols, n: b.n, l: b.l, step, size, delay: (i - 1) * 420, hi: last });
    const w = b.cols * step - (step - size), cx = x + w / 2;
    labels.push({ x: cx, y: base + 20, text: b.label, align: 'center', color: COL.text, size: 11.5 });
    labels.push({ x: cx, y: base + 37, text: `${fmt(b.n)}명`, align: 'center', size: 10.5 });
    labels.push({ x: cx, y: base + 58, text: b.n ? pct(b.r) : '–', align: 'center', color: last || i === 0 ? (last ? COL.gold : COL.sub) : COL.text, size: last ? 16 : 13, weight: 500 });
    if (i > 0) labels.push({ x: x - (gapCols * step) / 2, y: base + 58, text: '→', align: 'center', size: 12 });
    hits.push({ x, y: base - b.rows * step, w, h: b.rows * step, text: `${steps[i].label}\n인원 ${fmt(b.n)}명 · 이직 ${fmt(b.l)}명\n이직률 ${b.n ? pct(b.r) : '–'}` });
    x += (b.cols + gapCols) * step;
  });
  frames.push({ type: 'line', x1: side, x2: W - side, y1: base + 4, y2: base + 4, color: COL.frame });
  labels.push({ x: side, y: 66, text: '조건을 하나씩 더할수록', color: COL.sub, size: 11 });
  labels.push({ x: side, y: 82, text: '블록은 작아지고 골드는 짙어진다', color: COL.sub, size: 11 });
  return { targets, overlay: { labels, frames, hits, hollow: [], stair } };
}

// CHRO "where first": segments ranked by excess leavers over the company rate (n ≥ 30)
function topSegments(limit = 5) {
  const dims = ['grade', 'ot', 'tenureBand', 'ageBand', 'dept'];
  const combos = [];
  for (let a = 0; a < dims.length; a++) for (let b = a + 1; b < dims.length; b++) {
    combos.push([dims[a], dims[b]]);
    for (let c = b + 1; c < dims.length; c++) combos.push([dims[a], dims[b], dims[c]]);
  }
  const out = [];
  for (const cmb of combos) {
    const groups = new Map();
    for (const e of D.emps) {
      const key = cmb.map(k => k === 'ot' ? (e.ot ? 'Yes' : 'No') : e[k]).join('|');
      (groups.get(key) || groups.set(key, []).get(key)).push(e);
    }
    for (const [key, list] of groups) {
      if (list.length < 30) continue;
      const s = stat(list), vals = key.split('|');
      const f = { grade: '전체', ot: '전체', ageBand: '전체', dept: '전체', tenureBand: '전체' };
      cmb.forEach((k, i) => { f[k] = vals[i]; });
      out.push({ f, ...s, excess: s.l - s.n * S.rate, label: cmb.map((k, i) => k === 'ot' ? otLabel(vals[i]) : vals[i]).join(' · ') });
    }
  }
  out.sort((a, b) => b.excess - a.excess);
  return out.slice(0, limit);
}

/* ───────────────────────── 4. STATE & SCENES ───────────────────────── */
let D = null, S = null;
const state = { scene: 0, dim: 'grade', salaryMode: 'dept', ratio: 0.5, cost: 1, budget: null,
  filters: { grade: 'G1', ot: 'Yes', ageBand: '전체', dept: '전체', tenureBand: '2년 이하' } };
let leaveTimer = null;

function isFocus(e) { return e.grade === 'G1' && e.ot; }
function filterMatch(e) {
  const f = state.filters;
  return (f.grade === '전체' || e.grade === f.grade) && (f.ot === '전체' || (f.ot === 'Yes') === e.ot)
    && (f.ageBand === '전체' || e.ageBand === f.ageBand) && (f.dept === '전체' || e.dept === f.dept)
    && (f.tenureBand === '전체' || e.tenureBand === f.tenureBand);
}

function scenarioNumbers() {
  const n = S.g1ot.n, saved = n * state.ratio * (S.g1ot.r - S.g1no.r);
  const costSaved = saved * S.g1otPay * 12 * state.cost;
  return { target: n * state.ratio, saved, costSaved, rateAfter: (S.L - saved) / S.N,
    net: state.budget != null ? costSaved - state.budget : null };
}

function scenarioLayout() {
  return layoutBuilding('grade', {
    styleFn: d => isFocus(d.e) ? { c: d.e.left ? COL.gold : COL.sub, a: 1 } : { c: d.e.left ? COL.gold : COL.stay, a: 0.4 },
  });
}
// the top-most gold squares of the G1 overtime tank become outlines: the solid gold level drops
function scenarioHollow() {
  const n = Math.round(scenarioNumbers().saved);
  const leavers = dots.filter(d => isFocus(d.e) && d.e.left).sort((a, b) => a.i - b.i);   // fill order
  return new Set(n > 0 ? leavers.slice(-n).map(d => d.i) : []);
}

function render(scene, opts = {}) {
  clearTimeout(leaveTimer);
  hollowSet = new Set(); tilt = null; shakeAt = 0;
  document.getElementById('stage').classList.toggle('dim', scene === 9);
  let L;
  switch (scene) {
    case 1: {
      // 1) everyone in one block, leavers light up gold
      applyLayout(layoutHeap('all'), opts);
      if (reduceMotion) { leaveTimer = setTimeout(() => state.scene === 1 && applyLayout(layoutHeap('collapse')), 600); return; }
      // 2) leavers scatter out to the left, slowly and one by one
      leaveTimer = setTimeout(() => {
        if (state.scene !== 1) return;
        applyLayout(layoutHeap('scatter'));
        // 3) the stayers tip over, then drop and land with a thud
        leaveTimer = setTimeout(() => {
          if (state.scene !== 1) return;
          const L3 = layoutHeap('collapse');
          applyLayout(L3);
          const now = performance.now();
          tilt = { start: now, px: L3.geom.x0 + L3.geom.cols * L3.geom.step, py: L3.geom.yB };
          shakeAt = now + 260 + 0.72 * 900 + 40;
          leaveTimer = setTimeout(() => { tilt = null; }, 1400);
        }, 3300);
      }, 1300);
      return;
    }
    case 2: {
      const groups = uniq(D.emps, 'grade').sort().map(g => ({ label: g, items: dots.filter(d => d.e.grade === g), hi: g === 'G1' }));
      L = layoutBars(groups, 12); break;
    }
    case 3: L = layoutBuilding(state.dim); break;
    case 4: {
      if (state.salaryMode === 'dept') {
        L = layoutBars(['평균 미만', '평균 이상'].map(k => ({ label: `부서 ${k}`, items: dots.filter(d => d.e.payDept === k), hi: k === '평균 미만' })), 24);
      } else {
        const groups = [];
        for (const g of uniq(D.emps, 'grade').sort()) for (const k of ['평균 미만', '평균 이상'])
          groups.push({ label: k === '평균 미만' ? '미만' : '이상', pairLabel: g, tipTitle: `${g} · 직급 ${k}`, items: dots.filter(d => d.e.grade === g && d.e.payGrade === k), hi: g === 'G1' && k === '평균 미만' });
        L = layoutBars(groups, 8, { pair: true });
      }
      break;
    }
    case 5:
      L = layoutBuilding('grade', { styleFn: d => isFocus(d.e) ? { c: d.e.left ? COL.gold : COL.sub, a: 1 } : { c: d.e.left ? COL.gold : COL.stay, a: 0.4 } });
      break;
    case 6: L = scenarioLayout(); hollowSet = scenarioHollow(); break;
    case 7: L = layoutStair(); break;
    case 8: case 9:
      L = layoutBuilding('grade'); break;
    default: return;
  }
  applyLayout(L, opts);
}

/* ───────────────────────── 5. TEXT / UI ───────────────────────── */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
function setV(key, val) { $$(`[data-v="${key}"]`).forEach(el => { el.textContent = val; }); }

function computeStats() {
  const E = D.emps, all = stat(E);
  const g1 = stat(E.filter(e => e.grade === 'G1'));
  const g1ot = stat(E.filter(isFocus)), g1no = stat(E.filter(e => e.grade === 'G1' && !e.ot));
  const g1otPay = E.filter(isFocus).reduce((s, e) => s + e.pay, 0) / g1ot.n;
  const gradeNum = E.map(e => +e.grade.replace(/\D/g, '')), pays = E.map(e => e.pay);
  return { N: all.n, L: all.l, rate: all.r, g1, g1ot, g1no, g1otPay, corr: pearson(gradeNum, pays) };
}

function fillText() {
  const E = D.emps;
  setV('N', fmt(S.N)); setV('L', fmt(S.L));
  setV('oneOf', String(Math.round(1 / S.rate)));
  setV('g1LeaverShare', pct(S.g1.l / S.L, 0));
  setV('note2', `NOTE  G1은 직원의 ${pct(S.g1.n / S.N)}인데 이직자의 ${pct(S.g1.l / S.L)}다. 이직률 ${pct(S.g1.r)} (전체 ${pct(S.rate)})`);
  setV('focusStaff', pct(S.g1ot.n / S.N)); setV('focusLeave', pct(S.g1ot.l / S.L));
  setV('focusN', fmt(S.g1ot.n)); setV('focusL', fmt(S.g1ot.l));
  setV('note5', `NOTE  이 그룹의 이직률은 ${pct(S.g1ot.r)}로, 직원 비중 대비 이직자 비중이 ${(S.g1ot.l / S.L / (S.g1ot.n / S.N)).toFixed(2)}배다.`);
  $$('[data-w="focusStaff"]').forEach(el => el.dataset.target = (S.g1ot.n / S.N) * 100 / 0.5);
  $$('[data-w="focusLeave"]').forEach(el => el.dataset.target = (S.g1ot.l / S.L) * 100 / 0.5);
  setV('corr', S.corr.toFixed(2));
  const t2 = stat(E.filter(e => isFocus(e) && e.tenureBand === '2년 이하'));
  setV('t2rate', pct(t2.r));
  updateNote3(); updateSalaryText(); updateScenario(); buildFilters(); buildTopSegments();
  const t = D.loadedAt;
  const stamp = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  $('#dataMeta').textContent = `DATA LOADED ${stamp} · GOOGLE SHEETS LIVE · ${fmt(S.N)} ROWS · ${D.cols} COLUMNS · 중복 ${D.dup} · 결측 ${D.missing}`;
  $('#footMeta').textContent = `DATA · GOOGLE SHEETS LIVE · LOADED ${stamp}`;
  $('#badgeN').textContent = fmt(S.N);
}

function updateNote3() {
  const key = DIM_KEY[state.dim];
  const groups = uniq(D.emps, key);
  let higher = 0;
  for (const g of groups) {
    const ot = stat(D.emps.filter(e => e.ot && e[key] === g)), no = stat(D.emps.filter(e => !e.ot && e[key] === g));
    if (ot.n && no.n && ot.r > no.r) higher++;
  }
  const name = { grade: '직급', dept: '부서', job: '직무' }[state.dim];
  setV('note3', `NOTE  ${name} ${groups.length}개 중 ${higher}개 그룹에서 야근자 이직률이 더 높다. G1: 야근 ${pct(S.g1ot.r)} vs 비야근 ${pct(S.g1no.r)} (${(S.g1ot.r / S.g1no.r).toFixed(1)}배)`);
}

function updateSalaryText() {
  const E = D.emps;
  const dl = stat(E.filter(e => e.payDept === '평균 미만')), dh = stat(E.filter(e => e.payDept === '평균 이상'));
  const gl = stat(E.filter(e => e.grade === 'G1' && e.payGrade === '평균 미만')), gh = stat(E.filter(e => e.grade === 'G1' && e.payGrade === '평균 이상'));
  const g1AllLow = E.filter(e => e.grade === 'G1').every(e => e.payDept === '평균 미만');
  if (state.salaryMode === 'dept') {
    $('#salaryBody').textContent = `부서 평균 급여보다 적게 받는 직원의 이직률은 ${pct(dl.r)}, 많이 받는 직원은 ${pct(dh.r)}입니다. 그런데 ${g1AllLow ? 'G1 직원은 전원이 부서 평균 미만이라' : 'G1 직원 대부분이 부서 평균 미만이라'}, 이 차이에는 직급 차이가 섞여 있습니다. 급여와 직급의 상관계수는 ${S.corr.toFixed(2)}입니다.`;
    $('#salaryBasis').textContent = 'BASIS: 부서 평균 급여';
    $('#salaryBtn').classList.remove('on'); $('#salaryBtn').textContent = '직급 고정하기';
  } else {
    $('#salaryBody').textContent = `같은 직급의 평균 급여로 다시 나누면, G2·G3에서는 차이가 거의 없습니다. 하지만 G1에서는 평균 미만 ${pct(gl.r)} vs 이상 ${pct(gh.r)}로 ${((gl.r - gh.r) * 100).toFixed(1)}%p 차이가 남습니다. 야근만큼 모든 직급에서 일관되지는 않지만, G1에서는 급여도 함께 봐야 합니다.`;
    $('#salaryBasis').textContent = 'BASIS: 직급 내 평균 급여';
    $('#salaryBtn').classList.add('on'); $('#salaryBtn').textContent = '부서 기준으로 되돌리기';
  }
}

function updateScenario() {
  const sc = scenarioNumbers();
  $('#ratioV').textContent = `${Math.round(state.ratio * 100)}%`;
  $('#costV').textContent = `${Math.round(state.cost * 100)}%`;
  $('#ratioN').textContent = `정책 적용 대상 약 ${fmt(sc.target)}명 / ${fmt(S.g1ot.n)}명 · G1 야근 이직률 ${pct(S.g1ot.r)} → 적용 대상 ${pct(S.g1no.r)} 가정`;
  $('#outSaved').textContent = `${sc.saved.toFixed(1)}명`;
  $('#outCost').textContent = fmt(sc.costSaved);
  $('#outRate').textContent = `${pct(S.rate)} → ${pct(sc.rateAfter)}`;
  $('#netWrap').hidden = sc.net == null;
  if (sc.net != null) $('#outNet').textContent = fmt(sc.net);
}

const FILTERS = [
  ['grade', '직급'], ['ot', '야근'], ['tenureBand', '근속'], ['ageBand', '나이대'], ['dept', '부서'],
];
function buildFilters() {
  const box = $('#filters'); box.innerHTML = '';
  const opts = {
    grade: uniq(D.emps, 'grade').sort(), ot: ['Yes', 'No'], ageBand: ['30세 미만', '30대', '40세 이상'],
    dept: uniq(D.emps, 'dept').sort(), tenureBand: ['2년 이하', '2년 초과'],
  };
  for (const [k, name] of FILTERS) {
    const lab = document.createElement('label'); lab.textContent = name;
    const sel = document.createElement('select');
    for (const v of ['전체', ...opts[k]]) {
      const o = document.createElement('option'); o.value = v; o.textContent = k === 'ot' && v !== '전체' ? (v === 'Yes' ? '야근함' : '야근 안 함') : v;
      sel.appendChild(o);
    }
    sel.value = state.filters[k];
    sel.dataset.k = k;
    sel.addEventListener('change', () => { state.filters[k] = sel.value; updateDrill(); if (state.scene === 7) render(7); });
    lab.appendChild(sel); box.appendChild(lab);
  }
  updateDrill();
}
let drillShown = null;
function updateDrill() {
  const g = D.emps.filter(filterMatch), s = stat(g);
  const avg = k => g.length ? (g.reduce((a, e) => a + e[k], 0) / g.length) : 0;
  const names = FILTERS.filter(([k]) => state.filters[k] !== '전체')
    .map(([k]) => k === 'ot' ? (state.filters[k] === 'Yes' ? '야근함' : '야근 안 함') : state.filters[k]);
  $('#drillName').textContent = names.length ? names.join(' · ') : '전체';
  const r = s.n ? s.r : 0, ratio = s.n && S.rate ? r / S.rate : 0;
  $('#drillX').innerHTML = s.n ? `평균의 <b>${ratio.toFixed(1)}배</b>` : '';
  $('#drillFill').style.width = `${Math.min(100, r * 100)}%`;
  $('#drillAvg').style.left = `${S.rate * 100}%`;
  $('#drillMeta').textContent = `${fmt(s.n)}명 중 ${fmt(s.l)}명 이직 · 전체 이직자의 ${pct(s.l / S.L)} · 평균 근속 ${avg('tenure').toFixed(1)}년`;
  $('#drillWarn').textContent = s.n < 30 ? `주의: 표본이 ${s.n}명으로 적어 해석에 주의가 필요합니다.` : '';
  $('#drillWarn').classList.toggle('gold', s.n < 30);
  // count-up from previous value + pulse
  const el = $('#drillNum'), from = drillShown ?? r, t0 = performance.now(), dur = reduceMotion ? 0 : 650;
  drillShown = r;
  if (!s.n) { el.textContent = '–'; return; }
  const tick = now => { const p = dur ? Math.min(1, (now - t0) / dur) : 1; el.textContent = pct(from + (r - from) * ease(p)); if (p < 1) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  if (from !== r && !reduceMotion) {
    const c = $('#drillCard'); c.classList.add('pulse');
    clearTimeout(updateDrill.t); updateDrill.t = setTimeout(() => c.classList.remove('pulse'), 60);
  }
}

function buildTopSegments() {
  const box = $('#topSeg'); box.innerHTML = '';
  for (const t of topSegments()) {
    const b = document.createElement('button');
    b.className = 'seg-row';
    b.innerHTML = `<span class="seg-name"></span><span class="mono gold">${pct(t.r)}</span><span class="mono small">${fmt(t.n)}명 · 초과 +${Math.round(t.excess)}</span>`;
    b.querySelector('.seg-name').textContent = t.label;
    b.addEventListener('click', () => {
      state.filters = { ...t.f };
      $$('#filters select').forEach(sel => { sel.value = state.filters[sel.dataset.k]; });
      $$('#topSeg .seg-row').forEach(x => x.classList.toggle('on', x === b));
      updateDrill(); if (state.scene === 7) render(7);
    });
    box.appendChild(b);
  }
}

function countUp() {
  $$('[data-count]').forEach(el => {
    const key = el.dataset.count, isPct = el.dataset.pct;
    const target = key === 'g1otRate' ? S.g1ot.r : S[key];
    const t0 = performance.now(), dur = reduceMotion ? 0 : 800;
    const tick = now => {
      const p = dur ? Math.min(1, (now - t0) / dur) : 1, v = target * ease(p);
      el.textContent = isPct ? pct(v) : fmt(v);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/* ───────────────────────── 6. SCROLL / PRESENTATION ───────────────────────── */
const steps = $$('.step');
function setScene(n) {
  if (n === state.scene) return;
  state.scene = n;
  $('#progress').textContent = `${String(n).padStart(2, '0')} / 09`;
  steps.forEach(s => s.classList.toggle('active', +s.dataset.scene === n));
  if (n === 1) countUp();
  if (n === 5) $$('[data-w]').forEach(el => { el.style.width = `${Math.min(100, +el.dataset.target)}%`; });
  hover = null; $('#tip').hidden = true;
  $('#drillCard').classList.toggle('show', n === 7);
  render(n);
}
function initScroll() {
  const io = new IntersectionObserver(entries => {
    for (const en of entries) if (en.isIntersecting) setScene(+en.target.dataset.scene);
  }, { rootMargin: '-45% 0px -45% 0px' });
  steps.forEach(s => io.observe(s));
  addEventListener('keydown', ev => {
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    if (['input', 'textarea', 'select'].includes(tag)) return;
    const next = ['ArrowRight', 'ArrowDown', 'PageDown'].includes(ev.key) ? 1 : ['ArrowLeft', 'ArrowUp', 'PageUp'].includes(ev.key) ? -1 : 0;
    if (!next) return;
    ev.preventDefault();
    const target = Math.min(9, Math.max(1, (state.scene || 1) + next));
    steps[target - 1].scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  });
}

function initControls() {
  $$('#dimSeg button').forEach(b => b.addEventListener('click', () => {
    state.dim = b.dataset.dim; $$('#dimSeg button').forEach(x => x.classList.toggle('on', x === b));
    updateNote3(); if (state.scene === 3) render(3);
  }));
  $('#salaryBtn').addEventListener('click', () => {
    state.salaryMode = state.salaryMode === 'dept' ? 'grade' : 'dept';
    updateSalaryText(); if (state.scene === 4) render(4);
  });
  // slider moves only the hollow squares; dots stay put
  const onScenario = () => {
    updateScenario();
    if (state.scene === 6) hollowSet = scenarioHollow();
  };
  $('#ratio').addEventListener('input', e => { state.ratio = +e.target.value / 100; onScenario(); });
  $('#cost').addEventListener('input', e => { state.cost = +e.target.value / 100; onScenario(); });
  $('#budget').addEventListener('input', e => { const v = e.target.value.trim(); state.budget = v === '' ? null : Math.max(0, +v); onScenario(); });

  cv.addEventListener('mousemove', ev => {
    const r = cv.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    const h = overlay.hits.find(h => x >= h.x - 3 && x <= h.x + h.w + 3 && y >= h.y - 3 && y <= h.y + h.h + 3);
    hover = h || null;
    const tip = $('#tip');
    if (h) { tip.hidden = false; tip.textContent = h.text; tip.style.left = `${Math.min(x + 14, W - 200)}px`; tip.style.top = `${y + 14}px`; }
    else tip.hidden = true;
  });
  cv.addEventListener('mouseleave', () => { hover = null; $('#tip').hidden = true; });
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { resize(); render(state.scene, { instant: true }); }, 120); });
}

/* ───────────────────────── 7. Q&A (Supabase REST) ───────────────────────── */
const QA_ON = !!(SUPABASE_URL && SUPABASE_ANON_KEY);
const qaHeaders = { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}`, 'Content-Type': 'application/json' };
let lastPost = 0;

async function loadQA() {
  const list = $('#qaList');
  if (!QA_ON) { list.innerHTML = '<li class="mono small">게시판 설정 전입니다.</li>'; return; }
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/comments?select=id,name,content,created_at&order=created_at.desc&limit=200`, { headers: qaHeaders, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    list.innerHTML = '';
    if (!rows.length) { list.innerHTML = '<li class="mono small">아직 등록된 의견이 없습니다.</li>'; return; }
    for (const r of rows) {
      const li = document.createElement('li');
      const meta = document.createElement('div'); meta.className = 'meta';
      const d = new Date(r.created_at);
      meta.textContent = `${r.name || '익명'} · ${d.toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`;
      const body = document.createElement('div'); body.textContent = r.content;   // text only, never HTML
      li.append(meta, body); list.appendChild(li);
    }
  } catch (e) { list.innerHTML = `<li class="mono small">목록을 불러오지 못했습니다 (${e.message}).</li>`; }
}

function initQA() {
  const content = $('#qaContent'), status = $('#qaStatus'), btn = $('#qaSubmit');
  content.addEventListener('input', () => { $('#qaCount').textContent = `${content.value.length} / 500`; });
  $('#qaForm').addEventListener('submit', async ev => {
    ev.preventDefault();
    if (!QA_ON) { status.textContent = '게시판 설정 전입니다.'; return; }
    const text = content.value.trim(), name = $('#qaName').value.trim().slice(0, 20);
    if (!text) { status.textContent = '내용을 입력해 주세요.'; return; }
    const wait = 10000 - (Date.now() - lastPost);
    if (wait > 0) { status.textContent = `${Math.ceil(wait / 1000)}초 후에 다시 등록할 수 있습니다.`; return; }
    btn.disabled = true; status.textContent = '저장 중…';
    try {
      const res = await fetch(`${SUPABASE_URL}/rest/v1/comments`, { method: 'POST', headers: { ...qaHeaders, Prefer: 'return=minimal' },
        body: JSON.stringify({ name: name || null, content: text.slice(0, 500) }) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      lastPost = Date.now(); content.value = ''; $('#qaCount').textContent = '0 / 500';
      status.textContent = '등록되었습니다.';
      await loadQA();                       // re-read from the DB after a successful save
    } catch (e) { status.textContent = `저장하지 못했습니다 (${e.message}). 입력한 내용은 그대로 남아 있습니다.`; }
    finally { btn.disabled = false; }
  });
  loadQA();
}

/* ───────────────────────── 8. BOOT ───────────────────────── */
async function boot() {
  const loader = $('#loader'), msg = $('#loaderMsg'), retry = $('#retryBtn');
  retry.hidden = true; msg.textContent = '교수 제공 시트에서 직원 데이터를 불러오는 중입니다.';
  try {
    D = buildData(await fetchSheet());
    if (!D.emps.length) throw new Error('불러온 직원 행이 없습니다');
  } catch (e) {
    msg.textContent = `데이터를 불러오지 못했습니다: ${e.message}`;
    retry.hidden = false; return;
  }
  S = computeStats();
  resize();
  // every dot starts at the centre, warm grey
  dots = D.emps.map((e, i) => ({ e, i, x: W / 2, y: H / 2, s: 2, c: COL.stay.slice(), a: 0 }));
  fillText();
  initControls(); initScroll(); initQA();
  if (document.fonts?.ready) await document.fonts.ready;
  loader.classList.add('done');
  requestAnimationFrame(frame);
  setScene(1);
}
$('#retryBtn').addEventListener('click', boot);
boot();
