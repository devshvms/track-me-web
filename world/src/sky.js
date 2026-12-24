import * as THREE from 'three';
import { SEASON, clamp, lerp, mulberry, seasonKey, ss } from './math.js';
import { makeTransform, mergeColoredParts } from './geometry-merge.js';
import { createCloudTexture, getGlowTexture } from './textures.js';

const SKYP = {
  clear: { z: '#4f8fd6', h: '#cfe3f2' },
  mist: { z: '#7fa3c7', h: '#e3e8ea' },
  storm: { z: '#5d6c7d', h: '#a6b0b9' },
  hot: { z: '#5f97d0', h: '#f0dfbd' },
  cold: { z: '#6f9cc9', h: '#e6edf2' },
};

const C = (h) => new THREE.Color(h);
const E = new THREE.Vector3(-1, 0, -1).normalize();
const N = new THREE.Vector3(-1, 0, 1).normalize();

export function createSkySystem(scene) {
  const fog = new THREE.Fog(0xcfe0ee, 800, 5200);
  scene.fog = fog;

  const hemi = new THREE.HemisphereLight(0xbcd8ff, 0x5b5a44, 1.0);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff2dc, 2.6);
  scene.add(sun);
  scene.add(sun.target);
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -420;
  sc.right = 420;
  sc.top = 420;
  sc.bottom = -420;
  sc.near = 10;
  sc.far = 3000;
  sun.shadow.bias = -0.0006;

  // Sky dome (1 draw call)
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZ: { value: C('#4f8fd6') },
      uH: { value: C('#cfe3f2') },
      uS: { value: new THREE.Vector3(0, 1, 0) },
      uSC: { value: C('#fff1d0') },
      uSV: { value: 1 },
    },
    vertexShader: `varying vec3 vD;
    void main() {
      vD = position;
      vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      gl_Position = p.xyww;
    }`,
    fragmentShader: `uniform vec3 uZ, uH, uSC, uS;
    uniform float uSV;
    varying vec3 vD;
    void main() {
      vec3 d = normalize(vD);
      float t = max(d.y, 0.0);
      vec3 c = mix(uH, uZ, pow(t, 0.5));
      float s = max(dot(d, normalize(uS)), 0.0);
      c += uSC * (pow(s, 1500.0) * 8.0 + pow(s, 10.0) * 0.28) * uSV;
      if (d.y < 0.0) c = uH * 0.92;
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
    }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(6000, 32, 16), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  scene.add(sky);

  // Stars (1 draw call, hidden during day)
  const sp = [];
  const r = mulberry(3);
  for (let i = 0; i < 1400; i++) {
    const a = r() * 6.28;
    const b = Math.acos(r() * 0.95);
    sp.push(Math.sin(b) * Math.cos(a) * 5000, Math.cos(b) * 5000, Math.sin(b) * Math.sin(a) * 5000);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
  const stars = new THREE.Points(
    sg,
    new THREE.PointsMaterial({ color: 0xffffff, size: 2.1, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false })
  );
  stars.frustumCulled = false;
  stars.visible = false;
  scene.add(stars);

  // Moon (1 draw call, hidden during day)
  const mc = document.createElement('canvas');
  mc.width = mc.height = 128;
  const mg = mc.getContext('2d');
  const mr = mg.createRadialGradient(64, 64, 20, 64, 64, 64);
  mr.addColorStop(0, 'rgba(255,250,235,1)');
  mr.addColorStop(0.42, 'rgba(255,250,235,1)');
  mr.addColorStop(0.5, 'rgba(255,250,235,0.25)');
  mr.addColorStop(1, 'rgba(255,250,235,0)');
  mg.fillStyle = mr;
  mg.fillRect(0, 0, 128, 128);
  const mt = new THREE.CanvasTexture(mc);
  mt.colorSpace = THREE.SRGBColorSpace;
  const moon = new THREE.Sprite(new THREE.SpriteMaterial({ map: mt, transparent: true, opacity: 0, fog: false, depthWrite: false }));
  moon.scale.set(420, 420, 1);
  moon.visible = false;
  scene.add(moon);

  // Clouds: 1 InstancedMesh of 26 billboarded textured quads (1 draw call instead of 26!)
  const CLOUD_COUNT = 26;
  const cloudData = [];
  for (let i = 0; i < CLOUD_COUNT; i++) {
    const w = 220 + r() * 380;
    cloudData.push({
      x: lerp(-1600, 1600, r()),
      y: lerp(420, 820, r()),
      z: lerp(-2200, 300, r()),
      w,
      h: w * 0.42,
      v: 0.4 + r() * 0.6,
    });
  }
  const cloudTex = createCloudTexture();
  const cloudsMat = new THREE.MeshBasicMaterial({
    map: cloudTex,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    color: 0xffffff,
  });
  const cloudsMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), cloudsMat, CLOUD_COUNT);
  cloudsMesh.frustumCulled = false;
  scene.add(cloudsMesh);

  // Birds (1 draw call)
  const bp = [];
  for (let f = 0; f < 3; f++) {
    for (let k = 0; k < 6; k++) {
      const ox = (k % 3) * 7 * (k < 3 ? 1 : -1);
      const oz = Math.abs(k % 3) * 6 + k * 2;
      bp.push(ox - 2.4, 0, oz, ox, 1, oz - 1.2, ox, 1, oz - 1.2, ox + 2.4, 0, oz);
    }
  }
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3));
  const birds = new THREE.LineSegments(bg, new THREE.LineBasicMaterial({ color: 0x2b3440 }));
  birds.position.set(0, 190, -500);
  scene.add(birds);

  // Plane: merged body+wing+tail (1 draw call), contrail (1 draw call), wingtip lights Points (1 draw call)
  const vtxMat = new THREE.MeshLambertMaterial({ vertexColors: true });
  const planeParts = [
    { geometry: new THREE.CylinderGeometry(2, 2, 26, 8), color: '#f5f7fa', matrix: makeTransform({ rot: [0, 0, Math.PI / 2] }) },
    { geometry: new THREE.BoxGeometry(6, 0.5, 30), color: '#e1e6ec', matrix: makeTransform() },
    { geometry: new THREE.BoxGeometry(4, 7, 0.5), color: '#29b6f6', matrix: makeTransform({ pos: [-12, 3.5, 0] }) },
  ];
  const planeGeo = mergeColoredParts(planeParts);
  planeParts.forEach((p) => p.geometry.dispose());
  const plane = new THREE.Group();
  plane.add(new THREE.Mesh(planeGeo, vtxMat));

  const contrail = new THREE.Mesh(
    new THREE.BoxGeometry(600, 1.6, 1.6),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, fog: false, depthWrite: false })
  );
  contrail.position.x = -314;
  plane.add(contrail);

  const wingGeo = new THREE.BufferGeometry();
  wingGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, -15, 0, 0, 15], 3));
  wingGeo.setAttribute('color', new THREE.Float32BufferAttribute([1, 0.23, 0.19, 0.2, 0.78, 0.35], 3));
  const wingLights = new THREE.Points(
    wingGeo,
    new THREE.PointsMaterial({
      size: 16,
      map: getGlowTexture(),
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    })
  );
  plane.add(wingLights);
  scene.add(plane);

  // Hot-air balloon: merged envelope + stripe + basket (1 draw call)
  const balParts = [
    { geometry: new THREE.SphereGeometry(10, 20, 14), color: '#e9b44c', matrix: makeTransform({ scale: [1, 1.2, 1] }) },
    { geometry: new THREE.SphereGeometry(10.1, 20, 14, 0, 6.29, 1.0, 0.5), color: '#d9573e', matrix: makeTransform({ scale: [1, 1.2, 1] }) },
    { geometry: new THREE.BoxGeometry(4, 3, 4), color: '#7a5a3a', matrix: makeTransform({ pos: [0, -17, 0] }) },
  ];
  const balGeo = mergeColoredParts(balParts);
  balParts.forEach((p) => p.geometry.dispose());
  const balloon = new THREE.Mesh(balGeo, vtxMat);
  balloon.position.set(-170, 150, -230);
  scene.add(balloon);

  const state = {
    fogN: 800,
    fogF: 5200,
    wind: 0.2,
    day: 1,
    night: 0,
    lightDir: new THREE.Vector3(0, 1, 0),
    moonDir: new THREE.Vector3(0, 1, 0),
    planeT: 0,
    visibleClouds: 18,
  };

  function applyTime({ country, month, weather, hour, camTarget, waterU, citySystem, landmarksSystem }) {
    const sk = seasonKey(country, month, weather);
    const P = SEASON[sk];
    const hemiSign = String(country || 'IN').toUpperCase() === 'BR' ? -1 : 1;
    const winter = /winter/.test(sk);
    const rise = winter ? 6.8 : 5.8;
    const set = winter ? 17.6 : 18.7;
    const upperC = String(country || 'IN').toUpperCase();
    const maxE = upperC === 'IN' || upperC === 'PH' || upperC === 'ID' ? (winter ? 52 : 78) : winter ? 28 : 66;
    const th = clamp((hour - rise) / (set - rise), -0.25, 1.25);
    const elev = (Math.sin(th * Math.PI) * maxE * Math.PI) / 180;
    const dirH = E.clone()
      .multiplyScalar(Math.cos(th * Math.PI))
      .add(N.clone().multiplyScalar(-hemiSign * Math.sin(th * Math.PI)))
      .normalize();
    const sd = dirH.multiplyScalar(Math.cos(elev)).add(new THREE.Vector3(0, Math.sin(elev), 0)).normalize();
    const day = ss(-0.06, 0.14, sd.y);
    const twi = ss(-0.1, 0.05, sd.y) * (1 - ss(0.1, 0.32, sd.y));
    const mood = SKYP[P.mood];

    const Z = C(mood.z).lerp(C('#0b1430'), 1 - day).lerp(C('#5a6fa8'), twi * 0.5);
    const Hh = C(mood.h).lerp(C('#17213a'), 1 - day).lerp(C('#f2a46c'), twi * 0.75);
    skyMat.uniforms.uZ.value.copy(Z);
    skyMat.uniforms.uH.value.copy(Hh);
    skyMat.uniforms.uS.value.copy(sd);
    skyMat.uniforms.uSV.value = day * (P.mood === 'storm' ? 0.35 : 1);
    const sunC = C('#fff2dc').lerp(C('#ff9a55'), twi);
    skyMat.uniforms.uSC.value.copy(sunC);

    const moonD = new THREE.Vector3(-sd.x, Math.abs(sd.y) * 0.8 + 0.25, -sd.z).normalize();
    const night = 1 - day;
    sun.color.copy(day > 0 ? sunC : C('#9fb4ff'));
    sun.intensity = day > 0 ? 2.7 * day * (P.mood === 'storm' ? 0.5 : 1) + 0.1 : 0.32;
    const ld = day > 0 ? sd : moonD;
    state.lightDir.copy(ld);
    state.moonDir.copy(moonD);
    state.day = day;
    state.night = night;

    sun.position.copy(camTarget).addScaledVector(ld, 1500);
    sun.target.position.copy(camTarget);
    hemi.color.copy(Z).lerp(C('#ffffff'), 0.35);
    hemi.groundColor.set(day > 0.5 ? '#5b5a44' : '#1b1f2a');
    hemi.intensity = 0.35 + 0.85 * day;

    fog.color.copy(Hh);
    state.fogN = P.fog[0] * (1 - 0.3 * night);
    state.fogF = P.fog[1];

    waterU.uSky.value.copy(Hh);
    waterU.uSun.value.copy(ld);
    waterU.uSunC.value.copy(day > 0 ? sunC : C('#6a7fb8')).multiplyScalar(day > 0 ? 1 : 0.4);
    waterU.uDeep.value.set(day > 0.3 ? '#0f5a8a' : '#0a2a45');
    waterU.uShallow.value.set(day > 0.3 ? '#36a6b6' : '#1d4f63');

    citySystem.setLighting({
      lightDir: ld,
      sunColor: sun.color,
      sunIntensity: sun.intensity,
      hemiColor: hemi.color,
      day,
      night,
    });

    const starOp = ss(0.55, 0.95, night) * (P.mood === 'storm' ? 0.2 : 1);
    stars.material.opacity = starOp;
    stars.visible = starOp > 0.02;

    const moonOp = ss(0.4, 0.9, night);
    moon.material.opacity = moonOp;
    moon.visible = moonOp > 0.02;

    const cTint = C('#ffffff').lerp(C('#ffc08a'), twi * 0.8).lerp(C('#3a4560'), night * 0.85);
    if (P.mood === 'storm') cTint.lerp(C('#7a8592'), 0.6);
    cloudsMat.color.copy(cTint);
    cloudsMat.opacity = P.mood === 'storm' ? 0.92 : 0.78;
    state.visibleClouds = P.mood === 'storm' ? CLOUD_COUNT : P.mood === 'hot' ? 8 : 18;
    cloudsMesh.count = state.visibleClouds;

    birds.visible = day > 0.5 && P.mood !== 'storm';
    balloon.visible = day > 0.6 && P.mood !== 'storm' && !winter;
    contrail.visible = day > 0.4;
    wingLights.visible = night > 0.3;

    if (landmarksSystem) {
      landmarksSystem.update(0, 0, state.wind, night, true);
    }
  }

  const cm = new THREE.Matrix4();
  const cp = new THREE.Vector3();
  const cs = new THREE.Vector3();

  function update(t, dt, camera, camTarget, camDist, reduceMotion) {
    if (!reduceMotion) {
      cloudData.forEach((c) => {
        c.x += dt * (6 + state.wind * 30) * c.v;
        if (c.x > 1800) c.x = -1800;
      });
      birds.position.set(
        Math.cos(t * 0.12) * 260 - 60,
        180 + Math.sin(t * 0.7) * 6,
        -520 + Math.sin(t * 0.12) * 200
      );
      birds.rotation.y = -t * 0.12;
      state.planeT = (state.planeT + dt / 45) % 1;
      plane.position.set(lerp(-2600, 2600, state.planeT), 980, -900 + state.planeT * 500);
      plane.rotation.y = -0.1;
      wingLights.material.opacity = Math.sin(t * 6) > 0 ? 1 : 0.15;
      balloon.position.y = 150 + Math.sin(t * 0.5) * 6;
      balloon.position.x = -170 + Math.sin(t * 0.05) * 40;
    }

    for (let i = 0; i < state.visibleClouds; i++) {
      const c = cloudData[i];
      cp.set(c.x, c.y, c.z);
      cs.set(c.w, c.h, 1);
      cm.compose(cp, camera.quaternion, cs);
      cloudsMesh.setMatrixAt(i, cm);
    }
    cloudsMesh.instanceMatrix.needsUpdate = true;

    fog.near = state.fogN + camDist * 0.5;
    fog.far = state.fogF + camDist * 1.15;
    sky.position.copy(camera.position);
    stars.position.copy(camera.position);
    moon.position.copy(camera.position).addScaledVector(state.moonDir, 4500);
    if (sun.castShadow) {
      sun.target.position.copy(camTarget);
      sun.position.copy(camTarget).addScaledVector(state.lightDir, 1500);
    }
  }

  return {
    sun,
    getNight: () => state.night,
    setWind: (w) => { state.wind = w; },
    applyTime,
    update,
  };
}
