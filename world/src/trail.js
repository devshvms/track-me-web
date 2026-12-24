import * as THREE from 'three';
import { CHECKPOINT_COORDS, EXTRA, H, lerp, u_ } from './math.js';

export function catmull(P, n) {
  const out = [];
  const Q = [P[0], ...P, P[P.length - 1]];
  for (let i = 1; i < Q.length - 2; i++) {
    const [p0, p1, p2, p3] = [Q[i - 1], Q[i], Q[i + 1], Q[i + 2]];
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push(
        [0, 1].map(
          (c) =>
            0.5 *
            (2 * p1[c] +
              (-p0[c] + p2[c]) * t +
              (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t2 +
              (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t3)
        )
      );
    }
  }
  out.push(P[P.length - 1]);
  return out;
}

export function densify(P, step) {
  const c = catmull(P, 12);
  const out = [c[0]];
  let acc = 0;
  for (let i = 1; i < c.length; i++) {
    const d = Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]);
    acc += d;
    if (acc >= step) {
      out.push(c[i]);
      acc = 0;
    }
  }
  out.push(c[c.length - 1]);
  return out;
}

export function buildCheckpointsWithCoords(data) {
  const list = data.checkpoints.map((c) => {
    const xy = CHECKPOINT_COORDS[c.id];
    return {
      ...c,
      x: xy[0],
      z: xy[1],
    };
  });
  const launch = data.launchStation || { id: 'launch', unlocksAtMinutes: 9000 };
  const lxy = CHECKPOINT_COORDS[launch.id] || [140, -1610];
  list.push({
    id: launch.id,
    index: list.length,
    minutes: 9600,
    region: 'summit',
    isLaunch: true,
    x: lxy[0],
    z: lxy[1],
  });
  return list;
}

export function createTrailSystem(scene, data) {
  const cps = buildCheckpointsWithCoords(data);
  const way = [];
  const cpw = [];
  cps.forEach((c, i) => {
    cpw.push(way.length);
    way.push([c.x, c.z]);
    (EXTRA[i] || []).forEach((p) => way.push(p));
  });

  const c = catmull(way, 16);
  const TR = c;
  const TRA = [0];
  for (let i = 1; i < c.length; i++) {
    TRA.push(TRA[i - 1] + Math.hypot(c[i][0] - c[i - 1][0], c[i][1] - c[i - 1][1]));
  }
  const cpAlong = cpw.map((w) => TRA[w * 16]);

  const P = [];
  const A = [];
  const Sd = [];
  const I = [];
  for (let i = 0; i < c.length; i++) {
    const [x, z] = c[i];
    const [x2, z2] = c[Math.min(i + 1, c.length - 1)];
    const [x0, z0] = c[Math.max(i - 1, 0)];
    let tx = x2 - x0;
    let tz = z2 - z0;
    const l = Math.hypot(tx, tz) || 1;
    tx /= l;
    tz /= l;
    const w = u_(z) > 0.66 ? 2.4 : 3.2;
    const yc = Math.max(H(x, z), 0.9);
    for (const s of [1, -1]) {
      const px = x - tz * w * s;
      const pz = z + tx * w * s;
      const ys = Math.max(H(px, pz), 0.9);
      P.push(px, (Math.abs(ys - yc) > 1.5 ? yc : ys) + 1.45, pz);
      A.push(TRA[i]);
      Sd.push(s);
    }
    if (i) {
      const b = (i - 1) * 2;
      I.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
    }
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('along', new THREE.Float32BufferAttribute(A, 1));
  g.setAttribute('side', new THREE.Float32BufferAttribute(Sd, 1));
  g.setIndex(I);

  const fogU = THREE.UniformsUtils.clone(THREE.UniformsLib.fog);
  const trailMat = new THREE.ShaderMaterial({
    fog: true,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    uniforms: Object.assign(fogU, {
      uDone: { value: 0 },
      uGlow: { value: -1 },
      uTime: { value: 0 },
      uGold: { value: new THREE.Color('#e9b44c') },
      uWhite: { value: new THREE.Color('#ffffff') },
    }),
    vertexShader: `#include <common>
    #include <fog_pars_vertex>
    attribute float along;
    attribute float side;
    varying float vA;
    varying float vS;
    void main() {
      vA = along;
      vS = side;
      vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`,
    fragmentShader: `#include <common>
    #include <fog_pars_fragment>
    uniform float uDone, uGlow, uTime;
    uniform vec3 uGold, uWhite;
    varying float vA;
    varying float vS;
    void main() {
      vec3 c;
      if (vA < uDone) {
        c = uGold;
        if (uGlow >= 0.0 && vA > uGlow) {
          c = mix(uGold, vec3(1.0, 0.97, 0.85), 0.35 + 0.25 * sin(uTime * 5.0 - vA * 0.15));
        }
      } else {
        if (fract((vA - uDone) / 10.0) > 0.56) discard;
        c = uWhite;
      }
      c *= mix(1.0, 0.72, smoothstep(0.55, 1.0, abs(vS)));
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
      #include <fog_fragment>
    }`,
  });

  if (scene) {
    const m = new THREE.Mesh(g, trailMat);
    m.renderOrder = 3;
    scene.add(m);
  }

  function alongForMinutes(m) {
    if (m <= 0) return 0;
    for (let i = 0; i < cps.length - 1; i++) {
      const a = cps[i].minutes;
      const b = cps[i + 1].minutes;
      if (m <= b) return lerp(cpAlong[i], cpAlong[i + 1], (m - a) / (b - a));
    }
    return cpAlong[cpAlong.length - 1];
  }

  function pointAt(al) {
    let lo = 0;
    let hi = TRA.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (TRA[mid] < al) lo = mid;
      else hi = mid;
    }
    const t = (al - TRA[lo]) / (TRA[hi] - TRA[lo] || 1);
    const x = lerp(TR[lo][0], TR[hi][0], t);
    const z = lerp(TR[lo][1], TR[hi][1], t);
    return new THREE.Vector3(x, Math.max(H(x, z), 0.9) + 0.6, z);
  }

  return {
    cps,
    TR,
    TRA,
    cpAlong,
    trailMat,
    alongForMinutes,
    pointAt,
  };
}
