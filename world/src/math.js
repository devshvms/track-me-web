// Deterministic noise, math utilities, world coordinates, and seasonal palettes.

const perm = new Uint8Array(512);
{
  const p = [...Array(256).keys()];
  let s = 1337;
  for (let i = 255; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
}

const GR = [
  [1, 1], [-1, 1], [1, -1], [-1, -1],
  [1, 0], [-1, 0], [0, 1], [0, -1],
];

export function sn(x, y) {
  const F2 = 0.36602540378;
  const G2 = 0.2113248654;
  const s = (x + y) * F2;
  const i = Math.floor(x + s);
  const j = Math.floor(y + s);
  const t = (i + j) * G2;
  const x0 = x - (i - t);
  const y0 = y - (j - t);
  const i1 = x0 > y0 ? 1 : 0;
  const j1 = 1 - i1;
  const x1 = x0 - i1 + G2;
  const y1 = y0 - j1 + G2;
  const x2 = x0 - 1 + 2 * G2;
  const y2 = y0 - 1 + 2 * G2;
  const ii = i & 255;
  const jj = j & 255;
  let n = 0;
  let q;
  let g;

  q = 0.5 - x0 * x0 - y0 * y0;
  if (q > 0) {
    q *= q;
    g = GR[perm[ii + perm[jj]] & 7];
    n += q * q * (g[0] * x0 + g[1] * y0);
  }
  q = 0.5 - x1 * x1 - y1 * y1;
  if (q > 0) {
    q *= q;
    g = GR[perm[ii + i1 + perm[jj + j1]] & 7];
    n += q * q * (g[0] * x1 + g[1] * y1);
  }
  q = 0.5 - x2 * x2 - y2 * y2;
  if (q > 0) {
    q *= q;
    g = GR[perm[ii + 1 + perm[jj + 1]] & 7];
    n += q * q * (g[0] * x2 + g[1] * y2);
  }
  return 70 * n;
}

export function fbm(x, y, o = 4) {
  let a = 1;
  let f = 1;
  let s = 0;
  let n = 0;
  for (let i = 0; i < o; i++) {
    s += a * sn(x * f, y * f);
    n += a;
    a *= 0.5;
    f *= 2.03;
  }
  return 0.5 + (0.5 * s) / n;
}

export function ridged(x, y, o = 5) {
  let a = 1;
  let f = 1;
  let s = 0;
  let n = 0;
  for (let i = 0; i < o; i++) {
    s += a * (1 - Math.abs(sn(x * f + i * 17.3, y * f - i * 9.1)));
    n += a;
    a *= 0.5;
    f *= 2.1;
  }
  return s / n;
}

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const ss = (e0, e1, v) => {
  const t = clamp((v - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};
export const gauss = (dx, dz, r) => Math.exp(-(dx * dx + dz * dz) / (2 * r * r));
export const hash = (a, b) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
export function mulberry(a) {
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const CHECKPOINT_COORDS = {
  marina: [-120, 235],
  lighthouse: [250, 240],
  park: [-40, 70],
  oldtown: [-260, 20],
  gate: [-160, -70],
  sunflower: [-360, -160],
  windmill: [-290, -260],
  orchard: [-60, -330],
  bridge: [75, -445],
  millpond: [190, -540],
  pines: [70, -620],
  waterfall: [-40, -690],
  fort: [70, -790],
  canyon: [250, -840],
  desertgate: [410, -890],
  mesa: [530, -970],
  dryfalls: [390, -1040],
  camp: [210, -1090],
  switchback: [120, -1170],
  eagle: [260, -1270],
  glacier: [10, -1335],
  ridge: [160, -1450],
  summit: [40, -1565],
  launch: [140, -1610],
};

export const EXTRA = {
  0: [[0, 250], [130, 255]],
  1: [[200, 180], [90, 110]],
  2: [[-130, 60]],
  3: [[-240, -30]],
  4: [[-250, -110]],
  5: [[-350, -215]],
  6: [[-180, -300]],
  7: [[20, -390]],
  8: [[140, -480]],
  9: [[150, -600]],
  10: [[10, -650]],
  11: [[0, -740]],
  12: [[160, -820]],
  13: [[330, -860]],
  14: [[500, -920]],
  15: [[470, -1020]],
  16: [[300, -1070]],
  17: [[150, -1110], [250, -1130], [120, -1150]],
  18: [[230, -1195], [150, -1220], [270, -1245]],
  19: [[180, -1300], [70, -1320]],
  20: [[90, -1380], [190, -1410]],
  21: [[90, -1490], [130, -1530]],
  22: [[95, -1595]],
};

export const RIVER = [
  [-60, -1330], [-110, -1240], [-190, -1110], [-230, -960],
  [-200, -830], [-120, -730], [-70, -700], [-20, -600],
  [40, -500], [75, -445], [170, -340], [290, -190],
  [400, -20], [480, 140], [540, 300], [600, 420],
];

export const LAKES = [
  { x: -60, z: -1330, r: 62 },
  { x: 205, z: -560, r: 26 },
  { x: 435, z: -910, r: 16 },
];

export const PLATEAU = { x: 140, z: -1612, r: 52 };

export function coastZ(x) {
  return (
    262 +
    22 * Math.sin(x * 0.0055) +
    10 * Math.sin(x * 0.019 + 1.3) +
    26 * Math.exp(-(((x - 285) / 70) ** 2))
  );
}

export function segDist(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const l = dx * dx + dz * dz;
  let t = l ? ((px - ax) * dx + (pz - az) * dz) / l : 0;
  t = clamp(t, 0, 1);
  const qx = ax + t * dx - px;
  const qz = az + t * dz - pz;
  return Math.sqrt(qx * qx + qz * qz);
}

export function riverDist(x, z) {
  let d = 1e9;
  for (let i = 0; i < RIVER.length - 1; i++) {
    const a = RIVER[i];
    const b = RIVER[i + 1];
    if (z < Math.min(a[1], b[1]) - 200 || z > Math.max(a[1], b[1]) + 200) continue;
    d = Math.min(d, segDist(x, z, a[0], a[1], b[0], b[1]));
  }
  return d;
}

export function cityMask(x, z) {
  return (
    ss(-455, -425, x) *
    (1 - ss(150, 180, x)) *
    ss(-110, -82, z) *
    (1 - ss(coastZ(x) - 22, coastZ(x) - 10, z))
  );
}

export const u_ = (z) => (250 - z) / 1815;

export function desertMask(x, z) {
  const u = u_(z);
  return ss(130, 230, x) * (1 - ss(760, 900, x)) * ss(0.52, 0.575, u) * (1 - ss(0.735, 0.79, u));
}

export function H0(x, z) {
  const u = u_(z);
  let h =
    2 +
    9 * ss(0.1, 0.32, u) +
    26 * ss(0.3, 0.55, u) +
    40 * ss(0.52, 0.7, u) +
    260 * Math.pow(ss(0.66, 1, u), 1.4) +
    150 * ss(0.92, 1.15, u);
  const r = ridged(x * 0.0031, z * 0.0031);
  const mt = ss(0.66, 0.82, u);
  h += mt * (r - 0.35) * (120 + 230 * ss(0.72, 1.05, u));
  const side = ss(520, 920, Math.abs(x)) * ss(0.26, 0.6, u);
  h += side * (130 + 260 * r);
  const hz = ss(0.3, 0.4, u) * (1 - ss(0.62, 0.72, u));
  h += hz * (fbm(x * 0.006, z * 0.006) - 0.5) * 48;
  const dm = desertMask(x, z);
  if (dm > 0) {
    const mn = fbm(x * 0.008 + 7, z * 0.008 - 3);
    h += dm * ss(0.56, 0.61, mn) * 30;
  }
  const dr = riverDist(x, z);
  h -= (1 - ss(0, 45 + 60 * mt, dr)) * (5 + 70 * mt);
  h += 150 * gauss(x - 40, z + 1565, 85);
  const zc = coastZ(x);
  if (z > zc - 40) {
    const t = ss(zc - 40, zc, z);
    h = h * (1 - t) + 0.8 * t;
  }
  if (z > zc) h = 0.8 - (z - zc) * 0.22;
  const cm = cityMask(x, z);
  if (cm > 0) h = h * (1 - cm) + 2.4 * cm;
  return h;
}

export const LAKE_LEVEL = LAKES.map((L) => H0(L.x, L.z) - 2);
export const PLATEAU_H = H0(40, -1565) - 70;

export function H(x, z) {
  let h = H0(x, z);
  for (let i = 0; i < LAKES.length; i++) {
    const L = LAKES[i];
    const d = Math.hypot(x - L.x, z - L.z);
    if (d < L.r + 20) {
      const lv = LAKE_LEVEL[i];
      const inside = lv - 4 * (1 - Math.min(1, d / L.r));
      const t = ss(L.r + 20, L.r, d);
      h = lerp(h, Math.min(h, inside), t);
    }
  }
  const dp = Math.hypot(x - PLATEAU.x, z - PLATEAU.z);
  if (dp < PLATEAU.r + 40) {
    const t = ss(PLATEAU.r + 40, PLATEAU.r, dp);
    h = lerp(h, PLATEAU_H, t);
  }
  return h;
}

export const SEASON = {
  winterSnow: { grass: '#e4eaee', gm: 0.62, snow: 120, fog: [300, 3000], mood: 'cold', fx: 'snow', trees: 'bare', wind: 0.25 },
  winterMild: { grass: '#aab37c', gm: 0.22, snow: 290, fog: [480, 4300], mood: 'mist', fx: null, trees: 'green', wind: 0.15 },
  spring: { grass: '#8fcf63', gm: 0.25, snow: 330, fog: [700, 5200], mood: 'clear', fx: 'petals', trees: 'blossom', wind: 0.3 },
  summer: { grass: '#8cc35a', gm: 0.1, snow: 430, fog: [800, 5600], mood: 'clear', fx: null, trees: 'green', wind: 0.2 },
  heat: { grass: '#cdb46a', gm: 0.6, snow: 480, fog: [420, 3900], mood: 'hot', fx: 'dust', trees: 'dry', wind: 0.2 },
  monsoon: { grass: '#5fae45', gm: 0.35, snow: 380, fog: [260, 2700], mood: 'storm', fx: 'rain', trees: 'lush', wind: 0.45 },
  autumn: { grass: '#c2a85e', gm: 0.3, snow: 360, fog: [600, 4800], mood: 'clear', fx: 'leaves', trees: 'autumn', wind: 0.4 },
  autumnDry: { grass: '#a9bf6a', gm: 0.15, snow: 340, fog: [650, 5000], mood: 'clear', fx: null, trees: 'green', wind: 0.2 },
};

export function seasonKey(country, month, weather = 'auto') {
  const m = month;
  const c = String(country || 'IN').toUpperCase();
  const auto =
    c === 'IN'
      ? (m === 11 || m <= 1 ? 'winterMild' : m <= 4 ? 'heat' : m <= 8 ? 'monsoon' : 'autumnDry')
      : c === 'BR'
        ? (m === 11 || m <= 1 ? 'monsoon' : m <= 4 ? 'autumn' : m <= 7 ? 'winterMild' : 'spring')
        : c === 'PH'
          ? (m === 11 || m <= 1 ? 'winterMild' : m <= 4 ? 'heat' : 'monsoon')
          : c === 'ID'
            ? (m >= 4 && m <= 8 ? 'summer' : 'monsoon')
            : (m === 11 || m <= 1 ? 'winterSnow' : m <= 4 ? 'spring' : m <= 7 ? 'summer' : 'autumn');
  return {
    auto,
    clear: auto === 'monsoon' ? 'autumnDry' : auto,
    snow: 'winterSnow',
    heat: 'heat',
    wind: auto,
    rain: 'monsoon',
  }[weather] || auto;
}
