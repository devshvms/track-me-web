import * as THREE from 'three';
import {
  H,
  H0,
  LAKES,
  LAKE_LEVEL,
  RIVER,
  SEASON,
  cityMask,
  coastZ,
  desertMask,
  fbm,
  hash,
  lerp,
  mulberry,
  riverDist,
  ss,
  u_,
} from './math.js';
import { mergeColoredParts, makeTransform } from './geometry-merge.js';
import { densify } from './trail.js';

const X0 = -1100;
const X1 = 1100;
const Z0 = -1950;
const Z1 = 420;
const PX0 = -560;
const PX1 = 560;
const PZ0 = -480;
const PZ1 = 300;

const C = (h) => new THREE.Color(h);
const PAL = {
  sand: C('#e6d6a6'),
  bed: C('#d6cc9c'),
  city: C('#c9c3b6'),
  grassA: C('#97c266'),
  grassB: C('#79a956'),
  field: C('#b7c776'),
  forest: C('#3d7444'),
  pineF: C('#35603f'),
  desert: C('#e3b97c'),
  desert2: C('#d6a463'),
  cliff: C('#b65f39'),
  meadow: C('#9caf72'),
  rock: C('#a39b8f'),
  rock2: C('#827b72'),
  snow: C('#f3f6fa'),
};

function buildTerrainGeometry(nx, nz) {
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(nx * nz * 3);
  const idx = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = lerp(X0, X1, i / (nx - 1));
      const z = lerp(Z0, Z1, j / (nz - 1));
      const k = (j * nx + i) * 3;
      pos[k] = x;
      pos[k + 1] = H(x, z);
      pos[k + 2] = z;
    }
  }
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      const b = a + 1;
      const c = a + nx;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nx * nz * 3), 3));
  return g;
}

export function forestAt(x, z, h, snowline) {
  const u = u_(z);
  const f = fbm(x * 0.0045 + 11, z * 0.0045 - 5) + 0.18 * (1 - ss(0, 120, riverDist(x, z)));
  const val =
    ss(0.36, 0.4, u) * (1 - ss(0.6, 0.64, u)) * ss(0.52, 0.56, f) +
    ss(0.17, 0.2, u) * (1 - ss(0.34, 0.37, u)) * ss(0.66, 0.69, f) +
    ss(0.62, 0.66, u) * (1 - ss(0.84, 0.88, u)) * ss(0.45, 0.49, f) * ss(snowline - 40, snowline - 110, h);
  return clamp01(val) * (1 - desertMask(x, z)) * (1 - cityMask(x, z)) * ss(coastZ(x) - 30, coastZ(x) - 55, z);
}

export function buildSeaGeometry(nx = 128, xMin = -4000, xMax = 4000, zMax = 3800) {
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array(nx * 2 * 3);
  const idx = [];
  for (let i = 0; i < nx; i++) {
    const x = lerp(xMin, xMax, i / (nx - 1));
    const zNorth = coastZ(x) - 15;
    const k = i * 6;
    pos[k] = x;
    pos[k + 1] = 0;
    pos[k + 2] = zNorth;
    pos[k + 3] = x;
    pos[k + 4] = 0;
    pos[k + 5] = zMax;
  }
  for (let i = 0; i < nx - 1; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    idx.push(a, b, c, c, b, d);
  }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function createTerrainSystem(scene, isLowPower = false) {
  const [nx, nz] = isLowPower ? [150, 162] : [196, 210];
  const tGeo = buildTerrainGeometry(nx, nz);
  const terrain = new THREE.Mesh(tGeo, new THREE.MeshLambertMaterial({ vertexColors: true }));
  terrain.receiveShadow = true;
  scene.add(terrain);

  // Detail patch canvas
  const patchCanvas = document.createElement('canvas');
  patchCanvas.width = 1024;
  patchCanvas.height = Math.round((1024 * (PZ1 - PZ0)) / (PX1 - PX0));
  const pnx = 120;
  const pnz = 84;
  const pg = new THREE.PlaneGeometry(1, 1, pnx - 1, pnz - 1);
  const p = pg.attributes.position.array;
  const uv = pg.attributes.uv.array;
  for (let j = 0; j < pnz; j++) {
    for (let i = 0; i < pnx; i++) {
      const k = j * pnx + i;
      const x = lerp(PX0, PX1, i / (pnx - 1));
      const z = lerp(PZ0, PZ1, j / (pnz - 1));
      p[k * 3] = x;
      p[k * 3 + 1] = H(x, z) + 0.12;
      p[k * 3 + 2] = z;
      uv[k * 2] = i / (pnx - 1);
      uv[k * 2 + 1] = 1 - j / (pnz - 1);
    }
  }
  pg.computeVertexNormals();
  const patchTex = new THREE.CanvasTexture(patchCanvas);
  patchTex.colorSpace = THREE.SRGBColorSpace;
  patchTex.anisotropy = 4;
  const patch = new THREE.Mesh(
    pg,
    new THREE.MeshLambertMaterial({
      map: patchTex,
      transparent: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      depthWrite: false,
    })
  );
  patch.receiveShadow = true;
  patch.renderOrder = 1;
  scene.add(patch);

  // Water shader (sea, river, and merged lakes -> 3 draw calls total)
  const fogU = () => THREE.UniformsUtils.clone(THREE.UniformsLib.fog);
  const VS_FOG = `#include <common>\n#include <fog_pars_vertex>`;
  const waterU = {
    uTime: { value: 0 },
    uDeep: { value: C('#0f5a8a') },
    uShallow: { value: C('#4fc2c4') },
    uSky: { value: C('#cfe3f2') },
    uSun: { value: new THREE.Vector3(0, 1, 0) },
    uSunC: { value: C('#ffffff') },
    uFlat: { value: 0 },
  };
  const makeWaterMat = (flat) =>
    new THREE.ShaderMaterial({
      fog: true,
      transparent: !!flat,
      uniforms: Object.assign(fogU(), waterU, { uFlat: { value: flat ? 1 : 0 } }),
      vertexShader: `${VS_FOG}
      varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        vec4 mvPosition = viewMatrix * w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
      fragmentShader: `#include <common>
      #include <fog_pars_fragment>
      uniform float uTime, uFlat;
      uniform vec3 uDeep, uShallow, uSky, uSun, uSunC;
      varying vec3 vW;
      float coastZ(float x) {
        float dx = (x - 285.0) / 70.0;
        return 262.0 + 22.0 * sin(x * 0.0055) + 10.0 * sin(x * 0.019 + 1.3) + 26.0 * exp(-dx * dx);
      }
      void main() {
        if (uFlat < 0.5 && vW.z < coastZ(vW.x) - 15.0) discard;
        float camDist = length(cameraPosition - vW);
        float waveAtten = 1.0 - smoothstep(450.0, 2000.0, camDist);
        vec3 n = normalize(vec3(
          (sin(vW.x * 0.05 + uTime * 0.8) * 0.05 + sin((vW.x + vW.z) * 0.11 - uTime * 1.3) * 0.03) * waveAtten,
          1.0,
          (cos(vW.z * 0.045 + uTime * 0.6) * 0.05 + sin(vW.z * 0.13 + uTime) * 0.025) * waveAtten
        ));
        vec3 V = normalize(cameraPosition - vW);
        float frBase = clamp(1.0 - max(dot(n, V), 0.0), 0.0, 1.0);
        float fr = frBase * frBase * frBase;
        float d = mix(vW.z - coastZ(vW.x), 60.0, uFlat);
        vec3 base = mix(uShallow, uDeep, smoothstep(0.0, 240.0, d));
        vec3 c = mix(base, uSky, fr * 0.32);
        vec3 Hh = normalize(normalize(uSun) + V);
        c += uSunC * pow(max(dot(n, Hh), 1e-4), 140.0) * 1.4;
        float onBeach = step(-1100.0, vW.x) * step(vW.x, 1100.0);
        float foam = onBeach * (1.0 - smoothstep(0.0, 7.0, d)) * (0.55 + 0.45 * sin(uTime * 2.0 + vW.x * 0.2)) * (1.0 - uFlat);
        c = mix(c, vec3(1.0), foam * 0.4);
        gl_FragColor = vec4(c, mix(1.0, 0.92, uFlat));
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
    });

  const sea = new THREE.Mesh(buildSeaGeometry(), makeWaterMat(false));
  scene.add(sea);

  const rPts = densify(RIVER, 6);
  const rPos = [];
  const rIdx = [];
  for (let i = 0; i < rPts.length; i++) {
    const [x, z] = rPts[i];
    const [x2, z2] = rPts[Math.min(i + 1, rPts.length - 1)];
    const [x0, z0] = rPts[Math.max(i - 1, 0)];
    let tx = x2 - x0;
    let tz = z2 - z0;
    const l = Math.hypot(tx, tz) || 1;
    tx /= l;
    tz /= l;
    const w = lerp(4, 13, i / rPts.length);
    const y = Math.max(H(x, z), 0.4) + 0.45;
    rPos.push(x - tz * w, y, z + tx * w, x + tz * w, y, z - tx * w);
    if (i) {
      const b = (i - 1) * 2;
      rIdx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
  }
  const rg = new THREE.BufferGeometry();
  rg.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  rg.setIndex(rIdx);
  const rm = makeWaterMat(true);
  rm.polygonOffset = true;
  rm.polygonOffsetFactor = -3;
  rm.polygonOffsetUnits = -3;
  const river = new THREE.Mesh(rg, rm);
  river.renderOrder = 2;
  scene.add(river);

  // Merge all 3 lakes into 1 draw call
  const lakeParts = LAKES.map((L, i) => {
    const cg = new THREE.CircleGeometry(L.r + 3, 40);
    return {
      geometry: cg,
      color: '#ffffff',
      matrix: makeTransform({ pos: [L.x, LAKE_LEVEL[i] + 0.3, L.z], rot: [-Math.PI / 2, 0, 0] }),
    };
  });
  const lakesGeo = mergeColoredParts(lakeParts);
  lakeParts.forEach((p) => p.geometry.dispose());
  const lakesMesh = new THREE.Mesh(lakesGeo, makeWaterMat(true));
  lakesMesh.renderOrder = 2;
  scene.add(lakesMesh);

  // Trees (4 InstancedMeshes total)
  const treeData = { broad: [], pine: [] };
  let broad;
  let broadTr;
  let pines;
  let pineTr;

  function buildTrees(trailPoints) {
    const nBroad = isLowPower ? 1800 : 2600;
    const nPine = isLowPower ? 1400 : 2000;
    const rnd = mulberry(7);
    const isNearTrail = (x, z) => {
      for (let i = 0; i < trailPoints.length; i += 3) {
        const dx = trailPoints[i][0] - x;
        const dz = trailPoints[i][1] - z;
        if (dx * dx + dz * dz < 150) return true;
      }
      return false;
    };
    const P = SEASON.summer;
    let tries = 0;
    while ((treeData.broad.length < nBroad || treeData.pine.length < nPine) && tries < nBroad * 14) {
      tries++;
      const x = lerp(-1050, 1050, rnd());
      const z = lerp(-1500, 250, rnd());
      const h = H(x, z);
      if (h < 1.5 || riverDist(x, z) < 10) continue;
      const park = Math.hypot(x + 40, z - 70) < 50;
      const f = park ? 0.9 : forestAt(x, z, h, P.snow);
      const u = u_(z);
      const scatter = u > 0.15 && u < 0.4 && cityMask(x, z) < 0.1 && desertMask(x, z) < 0.1 ? 0.06 : 0;
      if (rnd() > Math.max(f * 0.9, scatter)) continue;
      if (isNearTrail(x, z)) continue;
      if (u > 0.6 && !park) {
        if (treeData.pine.length < nPine) treeData.pine.push([x, h, z, 0.8 + rnd() * 0.6]);
      } else if (treeData.broad.length < nBroad) {
        treeData.broad.push([x, h, z, 0.8 + rnd() * 0.7, rnd()]);
      }
    }
    for (let a = 0; a < 6; a++) {
      for (let b = 0; b < 10; b++) {
        const x = -110 + b * 11 + (a % 2) * 5;
        const z = -350 + a * 9;
        treeData.broad.push([x, H(x, z), z, 0.6, 2]);
      }
    }
    const canopy = new THREE.IcosahedronGeometry(4.4, 0);
    canopy.translate(0, 7.2, 0);
    const trunk = new THREE.CylinderGeometry(0.55, 0.8, 4.6, 4, 1, true);
    trunk.translate(0, 2.3, 0);
    const cone = new THREE.ConeGeometry(4, 13, 5, 1, true);
    cone.translate(0, 8.4, 0);

    broad = new THREE.InstancedMesh(canopy, new THREE.MeshLambertMaterial({ color: 0xffffff }), treeData.broad.length);
    broadTr = new THREE.InstancedMesh(trunk, new THREE.MeshLambertMaterial({ color: 0x6b4f36 }), treeData.broad.length);
    pines = new THREE.InstancedMesh(cone, new THREE.MeshLambertMaterial({ color: 0xffffff }), treeData.pine.length);
    pineTr = new THREE.InstancedMesh(trunk, new THREE.MeshLambertMaterial({ color: 0x5c4330 }), treeData.pine.length);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const posVec = new THREE.Vector3();
    const yAxis = new THREE.Vector3(0, 1, 0);

    treeData.broad.forEach((t, i) => {
      posVec.set(t[0], t[1] - 0.3, t[2]);
      q.setFromAxisAngle(yAxis, hash(t[0], t[2]) * 6.28);
      s.set(t[3], t[3] * (0.9 + hash(t[2], t[0]) * 0.3), t[3]);
      m.compose(posVec, q, s);
      broad.setMatrixAt(i, m);
      broadTr.setMatrixAt(i, m);
      broad.setColorAt(i, C('#3f7a3a'));
    });
    treeData.pine.forEach((t, i) => {
      posVec.set(t[0], t[1] - 0.3, t[2]);
      q.identity();
      s.set(t[3], t[3] * (1 + hash(t[0], t[2]) * 0.4), t[3]);
      m.compose(posVec, q, s);
      pines.setMatrixAt(i, m);
      pineTr.setMatrixAt(i, m);
      pines.setColorAt(i, C('#2f5d3b'));
    });
    [broad, broadTr, pines, pineTr].forEach((o) => {
      o.castShadow = true;
      o.receiveShadow = false;
      scene.add(o);
    });
  }

  const tmpC = new THREE.Color();
  const tmpC2 = new THREE.Color();

  function colorTerrain(sk) {
    const P = SEASON[sk];
    const grassT = C(P.grass);
    const pos = tGeo.attributes.position.array;
    const nor = tGeo.attributes.normal.array;
    const col = tGeo.attributes.color.array;
    for (let k = 0; k < pos.length; k += 3) {
      const x = pos[k];
      const h = pos[k + 1];
      const z = pos[k + 2];
      const ny = nor[k + 1];
      const slope = 1 - ny;
      const u = u_(z);
      const zc = coastZ(x);
      if (z > zc - 6 && h < 1.6) {
        tmpC.copy(PAL.bed);
      } else {
        tmpC.copy(PAL.grassA).lerp(PAL.grassB, fbm(x * 0.01, z * 0.01, 3));
        tmpC.lerp(grassT, P.gm);
        const plain = ss(0.15, 0.19, u) * (1 - ss(0.37, 0.41, u));
        if (plain > 0) tmpC.lerp(tmpC2.copy(PAL.field).lerp(grassT, P.gm * 0.6), plain * 0.7);
        const cm = cityMask(x, z);
        if (cm > 0) tmpC.lerp(PAL.city, cm);
        const f = forestAt(x, z, h, P.snow);
        if (f > 0) tmpC.lerp(u > 0.6 ? PAL.pineF : PAL.forest, f * 0.85);
        const dm = desertMask(x, z);
        if (dm > 0) {
          tmpC2.copy(PAL.desert).lerp(PAL.desert2, fbm(x * 0.02, z * 0.02, 2));
          tmpC2.lerp(PAL.cliff, ss(0.25, 0.55, slope));
          tmpC.lerp(tmpC2, dm);
        }
        const alp =
          Math.max(ss(0.62, 0.78, u), ss(520, 900, Math.abs(x)) * ss(0.26, 0.6, u)) * ss(70, 150, h);
        if (alp > 0) {
          tmpC2.copy(PAL.meadow).lerp(PAL.rock, ss(150, 330, h)).lerp(PAL.rock2, ss(0.35, 0.7, slope));
          tmpC.lerp(tmpC2, alp);
        }
        const sl = P.snow + (fbm(x * 0.01 + 3, z * 0.01, 2) - 0.5) * 80;
        const sn = Math.max(ss(sl, sl + 40, h) * ss(0.8, 0.5, slope), ss(sl + 160, sl + 240, h) * ss(0.97, 0.8, slope));
        if (sn > 0) tmpC.lerp(PAL.snow, sn);
        if (z > zc - 28 && cm < 0.5) tmpC.lerp(PAL.sand, ss(zc - 28, zc - 14, z));
      }
      col[k] = tmpC.r;
      col[k + 1] = tmpC.g;
      col[k + 2] = tmpC.b;
    }
    tGeo.attributes.color.needsUpdate = true;
  }

  function drawPatch(sk) {
    const P = SEASON[sk];
    const cv = patchCanvas;
    const W = cv.width;
    const Hh = cv.height;
    const g = cv.getContext('2d');
    const X = (x) => ((x - PX0) / (PX1 - PX0)) * W;
    const Y = (z) => ((z - PZ0) / (PZ1 - PZ0)) * Hh;
    const s = W / (PX1 - PX0);
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, W, Hh);
    const gr = new THREE.Color('#8fbd60').lerp(C(P.grass), P.gm);
    g.fillStyle = '#' + gr.getHexString();
    g.fillRect(0, 0, W, Hh);

    const FC = ['#bcd67c', '#98c15e', '#d9c56f', '#c7b06c', '#a9c76a', '#e4d07d', '#8db85a', '#d7b96a'].map(
      (h) => '#' + C(h).lerp(C(P.grass), P.gm * 0.6).getHexString()
    );
    const a = 0.12;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const cw = 38;
    const ch = 26;
    g.lineWidth = 1.3 * s;
    g.strokeStyle = 'rgba(60,90,45,.85)';
    for (let i = -30; i < 30; i++) {
      for (let j = -30; j < 30; j++) {
        const lx = i * cw;
        const lz = j * ch;
        const cx = lx * ca - lz * sa;
        const cz = lx * sa + lz * ca;
        if (cz < -450 || cz > -85 || cx < -540 || cx > 540) continue;
        if (forestAt(cx, cz, H0(cx, cz), P.snow) > 0.4 || riverDist(cx, cz) < 16) continue;
        const near = Math.hypot(cx + 360, cz + 160) < 95 && hash(i, j) > 0.35;
        let col = near ? '#f0c93a' : FC[Math.floor(hash(i * 3.1, j * 7.7) * FC.length)];
        if (sk === 'winterSnow') col = '#e9eef0';
        const pts = [[0, 0], [cw, 0], [cw, ch], [0, ch]].map(([px, pz]) => {
          const qx = lx + px;
          const qz = lz + pz;
          return [X(qx * ca - qz * sa), Y(qx * sa + qz * ca)];
        });
        g.beginPath();
        pts.forEach((pt, k) => (k ? g.lineTo(pt[0], pt[1]) : g.moveTo(pt[0], pt[1])));
        g.closePath();
        g.fillStyle = col;
        g.fill();
        g.stroke();
      }
    }

    g.fillStyle = sk === 'winterSnow' ? '#dfe3e6' : '#cec8bb';
    g.beginPath();
    for (let x = -440; x <= 165; x += 5) g.lineTo(X(x), Y(coastZ(x) - 14));
    g.lineTo(X(165), Y(-95));
    g.lineTo(X(-440), Y(-95));
    g.closePath();
    g.fill();

    g.save();
    g.beginPath();
    for (let x = -440; x <= 165; x += 5) g.lineTo(X(x), Y(coastZ(x) - 14));
    g.lineTo(X(165), Y(-95));
    g.lineTo(X(-440), Y(-95));
    g.closePath();
    g.clip();
    g.strokeStyle = '#8d8a83';
    g.lineWidth = 5 * s;
    const ra = 0.09;
    const rc = Math.cos(ra);
    const rs = Math.sin(ra);
    for (let k = -12; k <= 12; k++) {
      const o = k * 42;
      g.beginPath();
      g.moveTo(X(-700 * rc - o * rs), Y(-700 * rs + o * rc));
      g.lineTo(X(700 * rc - o * rs), Y(700 * rs + o * rc));
      g.stroke();
      g.beginPath();
      g.moveTo(X(o * rc + 700 * rs), Y(o * rs - 700 * rc));
      g.lineTo(X(o * rc - 700 * rs), Y(o * rs + 700 * rc));
      g.stroke();
    }
    g.restore();

    g.fillStyle = '#78b257';
    g.beginPath();
    g.arc(X(-40), Y(70), 54 * s, 0, 7);
    g.fill();
    g.strokeStyle = '#e3dccb';
    g.lineWidth = 2.5 * s;
    g.beginPath();
    g.arc(X(-40), Y(70), 30 * s, 0, 7);
    g.stroke();
    g.fillStyle = '#4aa7cf';
    g.beginPath();
    g.arc(X(-28), Y(62), 9 * s, 0, 7);
    g.fill();

    for (let x = PX0; x <= PX1; x += 4) {
      const zc = coastZ(x);
      const inCity = x > -440 && x < 165;
      g.fillStyle = inCity ? '#ddd5c6' : '#e6d6a6';
      g.fillRect(X(x), Y(zc - (inCity ? 14 : 28)), 4 * s + 1, (inCity ? 14 : 34) * s);
      g.fillStyle = '#d6cc9c';
      g.fillRect(X(x), Y(zc + 6), 4 * s + 1, 60 * s);
    }

    g.globalCompositeOperation = 'destination-in';
    const fx = g.createLinearGradient(0, 0, W, 0);
    fx.addColorStop(0, 'rgba(0,0,0,0)');
    fx.addColorStop(0.06, '#000');
    fx.addColorStop(0.94, '#000');
    fx.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = fx;
    g.fillRect(0, 0, W, Hh);

    const fz = g.createLinearGradient(0, 0, 0, Hh);
    fz.addColorStop(0, 'rgba(0,0,0,0)');
    fz.addColorStop(0.09, '#000');
    fz.addColorStop(1, '#000');
    g.fillStyle = fz;
    g.fillRect(0, 0, W, Hh);
    g.globalCompositeOperation = 'source-over';
    patchTex.needsUpdate = true;
  }

  function tintTrees(sk) {
    if (!broad) return;
    const tone = SEASON[sk].trees;
    const pal = {
      green: ['#3f7a3a', '#4b8a3f', '#2f6b35', '#558f43'],
      lush: ['#2f8a3a', '#3d9b41', '#2a7a33', '#47a34a'],
      autumn: ['#c8642c', '#d98a2b', '#b7442a', '#e0b13a', '#8f9a3a'],
      bare: ['#dfe6e3', '#c8d3cf', '#b9c7c0', '#a9b8b0'],
      blossom: ['#f2a7c3', '#f7c6d8', '#4b8a3f', '#e88fb3', '#3f7a3a'],
      dry: ['#7f8a3c', '#93913f', '#6f7a35', '#a39a4a'],
    }[tone];
    treeData.broad.forEach((t, i) => {
      let c = pal[Math.floor(hash(t[0] * 1.3, t[2] * 0.7) * pal.length)];
      if (t[4] === 2 && tone === 'green') c = '#5a9a3c';
      broad.setColorAt(i, tmpC.set(c));
    });
    broad.instanceColor.needsUpdate = true;
    const pc = tone === 'bare' ? ['#dfe8e6', '#c9d6d2'] : ['#2f5d3b', '#36673f', '#28533a'];
    treeData.pine.forEach((t, i) => pines.setColorAt(i, tmpC.set(pc[Math.floor(hash(t[2], t[0]) * pc.length)])));
    pines.instanceColor.needsUpdate = true;
  }

  function applyTreeDensity(factor) {
    if (!broad) return;
    broad.count = broadTr.count = Math.floor(treeData.broad.length * factor);
    pines.count = pineTr.count = Math.floor(treeData.pine.length * factor);
  }

  function applySeason(sk) {
    colorTerrain(sk);
    drawPatch(sk);
    tintTrees(sk);
  }

  return {
    waterU,
    buildTrees,
    applySeason,
    applyTreeDensity,
    getTreeCounts: () => ({ broad: treeData.broad.length, pine: treeData.pine.length }),
  };
}
