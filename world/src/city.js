import * as THREE from 'three';
import { cityMask, coastZ, hash, lerp, mulberry, ss } from './math.js';
import { getGlowTexture } from './textures.js';

export function createCitySystem(scene, trailPoints) {
  const C = (h) => new THREE.Color(h);
  const cityU = {
    uSun: { value: new THREE.Vector3(0, 1, 0) },
    uSunC: { value: C('#ffffff') },
    uAmb: { value: C('#555555') },
    uNight: { value: 0 },
  };

  const rnd = mulberry(11);
  const B = [];
  const R = [];
  const ra = 0.09;
  const rc = Math.cos(ra);
  const rs = Math.sin(ra);

  const nearTrail = (x, z, d) => {
    for (let i = 0; i < trailPoints.length; i += 2) {
      const dx = trailPoints[i][0] - x;
      const dz = trailPoints[i][1] - z;
      if (dx * dx + dz * dz < d * d) return true;
    }
    return false;
  };

  for (let i = -12; i <= 12; i++) {
    for (let j = -8; j <= 8; j++) {
      const bx = i * 42 + 21;
      const bz = j * 42 + 21;
      const x0 = bx * rc - bz * rs;
      const z0 = bx * rs + bz * rc;
      if (cityMask(x0, z0) < 0.95) continue;
      if (Math.hypot(x0 + 40, z0 - 70) < 62) continue;
      const zc = coastZ(x0);
      const front = ss(40, 170, z0);
      const old = Math.hypot(x0 + 260, z0 - 20) < 95;
      const n = old ? 4 : 2 + Math.floor(rnd() * 2);
      for (let k = 0; k < n; k++) {
        const ox = (k % 2 ? 1 : -1) * 9 + (rnd() - 0.5) * 4;
        const oz = (k < 2 ? -1 : 1) * 9 + (rnd() - 0.5) * 4;
        const x = x0 + ox * rc - oz * rs;
        const z = z0 + ox * rs + oz * rc;
        if (nearTrail(x, z, old ? 11 : 14) || z > zc - 22) continue;
        let w = 10 + rnd() * 6;
        let d = 10 + rnd() * 6;
        let h;
        if (old) {
          h = 6 + rnd() * 5;
          w = 8 + rnd() * 3;
          d = 8 + rnd() * 3;
          R.push([x, z, w, d, h]);
        } else {
          const cl = Math.max(
            Math.exp(-((x0 + 330) ** 2 + (z0 - 140) ** 2) / (2 * 115 * 115)),
            0.6 * Math.exp(-((x0 - 95) ** 2 + (z0 - 150) ** 2) / (2 * 55 * 55))
          );
          h = lerp(10, 26, rnd()) + front * cl * lerp(40, 150, rnd());
        }
        B.push([x, z, w, d, h, old]);
      }
    }
  }

  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0, 0.5, 0);
  const fogU = THREE.UniformsUtils.clone(THREE.UniformsLib.fog);
  const mat = new THREE.ShaderMaterial({
    fog: true,
    uniforms: Object.assign(fogU, cityU),
    vertexShader: `#include <common>
    #include <fog_pars_vertex>
    varying vec3 vW;
    varying vec3 vN;
    varying vec3 vT;
    void main() {
      vec4 lp = vec4(position, 1.0);
      vec3 n = normal;
      vT = vec3(0.8);
      #ifdef USE_INSTANCING
      lp = instanceMatrix * lp;
      n = mat3(instanceMatrix) * n;
      #endif
      #ifdef USE_INSTANCING_COLOR
      vT = instanceColor;
      #endif
      vec4 w = modelMatrix * lp;
      vW = w.xyz;
      vN = normalize(n);
      vec4 mvPosition = viewMatrix * w;
      gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`,
    fragmentShader: `#include <common>
    #include <fog_pars_fragment>
    uniform vec3 uSun, uSunC, uAmb;
    uniform float uNight;
    varying vec3 vW;
    varying vec3 vN;
    varying vec3 vT;
    float hs(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    void main() {
      vec3 n = normalize(vN);
      float dif = max(dot(n, normalize(uSun)), 0.0);
      vec3 lit = uAmb + uSunC * dif;
      float vert = 1.0 - step(0.5, abs(n.y));
      vec2 g = vec2((abs(n.x) > 0.5 ? vW.z : vW.x) / 3.4, (vW.y - 1.0) / 3.6);
      vec2 f = fract(g);
      float win = step(0.2, f.x) * step(f.x, 0.8) * step(0.28, f.y) * step(f.y, 0.78) * vert * step(2.2, vW.y);
      vec3 c = vT * lit;
      c = mix(c, mix(vT * 0.45, vec3(0.42, 0.56, 0.70), 0.6) * lit + vec3(0.03), win * (1.0 - uNight) * 0.9);
      float on = step(0.42, hs(floor(g) + floor(vW.xz * 0.05)));
      c = mix(c, vec3(1.0, 0.80, 0.48) * 1.25, win * on * uNight);
      c += vec3(0.02, 0.03, 0.05) * uNight;
      if (n.y > 0.5) c = vT * 0.82 * lit;
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
      #include <fog_fragment>
    }`,
  });

  const city = new THREE.InstancedMesh(geo, mat, B.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -ra);
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const tints = ['#d7dde3', '#b9c4cf', '#9fb0c0', '#e6e1d6', '#8ea3b6', '#c8ccd0', '#a7b7c7'];
  const oldT = ['#efe2c8', '#e6cfae', '#f3e9d6', '#e2c39e'];

  B.forEach((b, i) => {
    p.set(b[0], 2.2, b[1]);
    s.set(b[2], b[4], b[3]);
    m.compose(p, q, s);
    city.setMatrixAt(i, m);
    city.setColorAt(i, C(b[5] ? oldT[i % 4] : tints[i % tints.length]));
  });
  city.castShadow = true;
  city.receiveShadow = true;
  scene.add(city);

  const rg = new THREE.ConeGeometry(0.75, 0.55, 4);
  rg.rotateY(Math.PI / 4);
  rg.translate(0, 0.275, 0);
  const roofs = new THREE.InstancedMesh(rg, new THREE.MeshLambertMaterial({ color: 0xffffff }), R.length);
  R.forEach((r, i) => {
    p.set(r[0], 2.2 + r[4], r[1]);
    s.set(r[2], 4, r[3]);
    m.compose(p, q, s);
    roofs.setMatrixAt(i, m);
    roofs.setColorAt(i, C(['#c8553d', '#b4462f', '#d06a43', '#a5452e'][i % 4]));
  });
  roofs.castShadow = true;
  scene.add(roofs);

  const LP = [];
  for (let k = -12; k <= 12; k++) {
    for (let t = -16; t <= 16; t++) {
      const o = k * 42 + 21 - 21;
      const a = t * 18;
      for (const [lx, lz] of [[a, o], [o, a]]) {
        const x = lx * rc - lz * rs;
        const z = lx * rs + lz * rc;
        if (cityMask(x, z) > 0.9 && hash(x, z) > 0.35) LP.push(x, 7, z);
      }
    }
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(LP, 3));
  const lampsMat = new THREE.PointsMaterial({
    color: C('#ffd28a'),
    size: 7,
    map: getGlowTexture(),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    opacity: 0,
    fog: false,
  });
  const lamps = new THREE.Points(lg, lampsMat);
  lamps.visible = false;
  scene.add(lamps);

  function setLighting({ lightDir, sunColor, sunIntensity, hemiColor, day, night }) {
    cityU.uSun.value.copy(lightDir);
    cityU.uSunC.value.copy(sunColor).multiplyScalar(sunIntensity * 0.42);
    cityU.uAmb.value.copy(hemiColor).multiplyScalar(0.25 + 0.45 * day);
    cityU.uNight.value = ss(0.35, 0.85, night);
    const lampOpacity = ss(0.4, 0.85, night);
    lampsMat.opacity = lampOpacity;
    lamps.visible = lampOpacity > 0.02;
  }

  return {
    buildingCount: B.length,
    setLighting,
  };
}
