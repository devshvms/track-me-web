import * as THREE from 'three';
import { H, PLATEAU } from './math.js';
import { makeTransform, mergeColoredParts } from './geometry-merge.js';
import { getGlowTexture } from './textures.js';

export function createLandmarksSystem(scene) {
  const C = (h) => new THREE.Color(h);
  const vtxMat = new THREE.MeshLambertMaterial({ vertexColors: true });

  function put(obj, x, z, dy = 0) {
    obj.position.set(x, H(x, z) + dy, z);
    scene.add(obj);
    return obj;
  }

  // 1. Lighthouse (merged static body + cap + lantern = 1 draw call; rotating beam = 1 draw call)
  const lhParts = [];
  for (let k = 0; k < 6; k++) {
    const r0 = 5.2 - k * 0.22;
    const r1 = 5.2 - (k + 1) * 0.22;
    lhParts.push({
      geometry: new THREE.CylinderGeometry(r1, r0, 6, 16),
      color: k % 2 ? '#d8433a' : '#fafaf7',
      matrix: makeTransform({ pos: [0, 3 + k * 6, 0] }),
    });
  }
  lhParts.push({
    geometry: new THREE.CylinderGeometry(3.4, 3.4, 4, 12),
    color: '#ffe9a6',
    matrix: makeTransform({ pos: [0, 38, 0] }),
  });
  lhParts.push({
    geometry: new THREE.ConeGeometry(4.2, 4, 12),
    color: '#2b3440',
    matrix: makeTransform({ pos: [0, 42, 0] }),
  });
  const lhGeo = mergeColoredParts(lhParts);
  lhParts.forEach((p) => p.geometry.dispose());
  const lhMesh = new THREE.Mesh(lhGeo, vtxMat);
  lhMesh.castShadow = true;

  const beam = new THREE.Mesh(
    new THREE.ConeGeometry(14, 320, 24, 1, true),
    new THREE.MeshBasicMaterial({
      color: C('#fff3c4'),
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    })
  );
  beam.geometry.translate(0, -160, 0);
  beam.geometry.rotateZ(Math.PI / 2);
  beam.visible = false;
  const beamPivot = new THREE.Group();
  beamPivot.position.y = 38;
  beamPivot.add(beam);

  const lhGroup = new THREE.Group();
  lhGroup.add(lhMesh);
  lhGroup.add(beamPivot);
  put(lhGroup, 292, 300);

  // 2. Windmill (merged tower + cap = 1 draw call; merged 4 blades = 1 draw call)
  const wmParts = [
    { geometry: new THREE.CylinderGeometry(2.4, 3.4, 17, 10), color: '#ede3cf', matrix: makeTransform({ pos: [0, 8.5, 0] }) },
    { geometry: new THREE.ConeGeometry(3, 4, 10), color: '#8e4b32', matrix: makeTransform({ pos: [0, 19, 0] }) },
  ];
  const wmGeo = mergeColoredParts(wmParts);
  wmParts.forEach((p) => p.geometry.dispose());
  const wmMesh = new THREE.Mesh(wmGeo, vtxMat);
  wmMesh.castShadow = true;

  const bladeParts = [];
  for (let k = 0; k < 4; k++) {
    const angle = (k * Math.PI) / 2;
    const m = new THREE.Matrix4()
      .makeRotationZ(angle)
      .multiply(makeTransform({ pos: [0, 6.5, 0] }));
    bladeParts.push({
      geometry: new THREE.BoxGeometry(1.6, 12, 0.3),
      color: '#f7f1e3',
      matrix: m,
    });
  }
  const bladesGeo = mergeColoredParts(bladeParts);
  bladeParts.forEach((p) => p.geometry.dispose());
  const blades = new THREE.Mesh(bladesGeo, vtxMat);
  blades.position.set(0, 16, 3.2);

  const wmGroup = new THREE.Group();
  wmGroup.add(wmMesh);
  wmGroup.add(blades);
  wmGroup.rotation.y = 0.6;
  put(wmGroup, -312, -276);

  // 3. Fort (merged keep + 4 corner towers = 1 draw call)
  const ftParts = [
    { geometry: new THREE.BoxGeometry(18, 10, 18), color: '#b9ae9c', matrix: makeTransform({ pos: [0, 5, 0] }) },
  ];
  [[-9, -9], [9, -9], [-9, 9], [9, 9]].forEach(([a, b]) => {
    ftParts.push({
      geometry: new THREE.CylinderGeometry(3, 3, 14, 8),
      color: '#a89d8b',
      matrix: makeTransform({ pos: [a, 7, b] }),
    });
  });
  const ftGeo = mergeColoredParts(ftParts);
  ftParts.forEach((p) => p.geometry.dispose());
  const fort = new THREE.Mesh(ftGeo, vtxMat);
  fort.castShadow = true;
  put(fort, 105, -812);

  // 4. Bridge (1 draw call)
  const br = new THREE.Mesh(new THREE.BoxGeometry(40, 1.6, 7), new THREE.MeshLambertMaterial({ color: C('#b8a88e') }));
  br.rotation.y = -Math.atan2(-90, 120);
  br.castShadow = true;
  put(br, 75, -445, 1.6);

  // 5. Camp tents (1 InstancedMesh = 1 draw call) + fire (1 Sprite = 1 draw call)
  const tentColors = ['#f0a23b', '#e9b44c', '#d9573e', '#29b6f6', '#f0a23b'];
  const tents = new THREE.InstancedMesh(
    new THREE.ConeGeometry(3.6, 5, 4),
    new THREE.MeshLambertMaterial({ color: 0xffffff }),
    tentColors.length
  );
  const tm = new THREE.Matrix4();
  tentColors.forEach((c, k) => {
    const x = 232 + k * 9;
    const z = -1080 + (k % 2) * 9;
    tm.makeTranslation(x, H(x, z) + 2.4, z);
    tents.setMatrixAt(k, tm);
    tents.setColorAt(k, C(c));
  });
  tents.castShadow = true;
  scene.add(tents);

  const fire = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: getGlowTexture(),
      color: C('#ff9a3c'),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    })
  );
  fire.scale.set(14, 14, 1);
  put(fire, 252, -1070, 3);

  // 6. Oasis palms (merged 1-tree geometry + 1 InstancedMesh of 9 = 1 draw call)
  const palmParts = [
    { geometry: new THREE.CylinderGeometry(0.5, 0.7, 10, 5), color: '#7a5a3a', matrix: makeTransform({ pos: [0, 5, 0] }) },
  ];
  for (let f = 0; f < 6; f++) {
    palmParts.push({
      geometry: new THREE.BoxGeometry(7, 0.3, 1.6),
      color: '#3e8a4a',
      matrix: makeTransform({ pos: [Math.cos(f) * 3, 10, Math.sin(f) * 3], rot: [0, -f, -0.35] }),
    });
  }
  const palmGeo = mergeColoredParts(palmParts);
  palmParts.forEach((p) => p.geometry.dispose());
  const palms = new THREE.InstancedMesh(palmGeo, vtxMat, 9);
  for (let k = 0; k < 9; k++) {
    const a = (k / 9) * 6.28;
    const x = 435 + Math.cos(a) * 22;
    const z = -910 + Math.sin(a) * 15;
    tm.makeTranslation(x, H(x, z), z);
    palms.setMatrixAt(k, tm);
  }
  scene.add(palms);

  // 7. Launch station (static merged = 1 draw call, rocket merged = 1 draw call, beacons Points = 1 draw call)
  const lsParts = [
    { geometry: new THREE.CylinderGeometry(30, 32, 3, 32), color: '#8d939b', matrix: makeTransform({ pos: [0, 1.5, 0] }) },
    { geometry: new THREE.TorusGeometry(24, 0.6, 6, 48), color: '#29b6f6', matrix: makeTransform({ pos: [0, 3.1, 0], rot: [Math.PI / 2, 0, 0] }) },
    { geometry: new THREE.SphereGeometry(10, 24, 12, 0, 6.29, 0, Math.PI / 2), color: '#f1f3f5', matrix: makeTransform({ pos: [-4, 3, -24] }) },
    { geometry: new THREE.BoxGeometry(26, 9, 12), color: '#e3e7eb', matrix: makeTransform({ pos: [18, 7.5, -20] }) },
    { geometry: new THREE.SphereGeometry(6, 20, 10, 0, 6.29, 0, Math.PI / 3.2), color: '#ffffff', matrix: makeTransform({ pos: [26, 16, 4], rot: [-1.1, 0, 0] }) },
  ];
  // Launch tower parts
  [[-3, -3], [3, -3], [-3, 3], [3, 3]].forEach(([a, b]) => {
    lsParts.push({
      geometry: new THREE.BoxGeometry(0.8, 58, 0.8),
      color: '#c9532f',
      matrix: makeTransform({ pos: [-12 + a, 3 + 29, b] }),
    });
  });
  for (let y = 6; y < 58; y += 7) {
    lsParts.push({
      geometry: new THREE.BoxGeometry(7, 0.6, 7),
      color: '#c9532f',
      matrix: makeTransform({ pos: [-12, 3 + y, 0] }),
    });
  }
  lsParts.push({
    geometry: new THREE.BoxGeometry(9, 1, 1.5),
    color: '#c9532f',
    matrix: makeTransform({ pos: [-12 + 6, 3 + 44, 0] }),
  });

  const lsGeo = mergeColoredParts(lsParts);
  lsParts.forEach((p) => p.geometry.dispose());
  const lsStatic = new THREE.Mesh(lsGeo, vtxMat);
  lsStatic.castShadow = true;
  lsStatic.receiveShadow = true;

  // Rocket (1 merged mesh)
  const rkParts = [
    { geometry: new THREE.CylinderGeometry(4.2, 4.2, 40, 20), color: '#f4f6f8', matrix: makeTransform({ pos: [0, 23, 0] }) },
    { geometry: new THREE.CylinderGeometry(4.3, 4.3, 4, 20), color: '#29b6f6', matrix: makeTransform({ pos: [0, 33, 0] }) },
    { geometry: new THREE.ConeGeometry(4.2, 13, 20), color: '#e9b44c', matrix: makeTransform({ pos: [0, 49.5, 0] }) },
  ];
  for (let k = 0; k < 4; k++) {
    rkParts.push({
      geometry: new THREE.BoxGeometry(0.6, 9, 6),
      color: '#12161c',
      matrix: makeTransform({
        pos: [Math.cos((k * Math.PI) / 2) * 4.6, 7, Math.sin((k * Math.PI) / 2) * 4.6],
        rot: [0, (-k * Math.PI) / 2, 0],
      }),
    });
  }
  [-1, 1].forEach((sd) => {
    rkParts.push({ geometry: new THREE.CylinderGeometry(1.8, 1.8, 24, 12), color: '#dfe4ea', matrix: makeTransform({ pos: [sd * 6.2, 15, 0] }) });
    rkParts.push({ geometry: new THREE.ConeGeometry(1.8, 4, 12), color: '#dfe4ea', matrix: makeTransform({ pos: [sd * 6.2, 29, 0] }) });
  });
  const rkGeo = mergeColoredParts(rkParts);
  rkParts.forEach((p) => p.geometry.dispose());
  const rocket = new THREE.Mesh(rkGeo, vtxMat);
  rocket.castShadow = true;
  rocket.position.set(4, 3, 0);

  // 3 red beacons in 1 Points draw call
  const beaconGeo = new THREE.BufferGeometry();
  beaconGeo.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-12, 62, 0, 18, 13, -20, -4, 14, -24], 3)
  );
  const beaconMat = new THREE.PointsMaterial({
    map: getGlowTexture(),
    color: C('#ff3b30'),
    size: 10,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const beacons = new THREE.Points(beaconGeo, beaconMat);

  const lsGroup = new THREE.Group();
  lsGroup.add(lsStatic);
  lsGroup.add(rocket);
  lsGroup.add(beacons);
  put(lsGroup, PLATEAU.x, PLATEAU.z - 2);

  let launchT = -1;

  function triggerLaunch() {
    launchT = 0;
  }

  function update(t, dt, wind, night, reduceMotion) {
    if (!reduceMotion) {
      blades.rotation.z = t * (0.6 + wind * 1.6);
      beamPivot.rotation.y = t * 0.9;
      fire.scale.setScalar(12 + Math.sin(t * 13) * 1.5 + Math.sin(t * 7) * 1);
      beacons.visible = night > 0.1 || Math.sin(t * 4) > -0.2;
      if (launchT >= 0) {
        launchT += dt;
        const y = launchT < 1.2 ? 0 : Math.pow(launchT - 1.2, 2.2) * 14;
        rocket.position.y = 3 + y;
        if (y > 2600) {
          launchT = -1;
          rocket.position.y = 3;
        }
      }
    } else {
      beacons.visible = night > 0.25;
    }

    const beamOp = Math.max(0, Math.min(1, (night - 0.5) / 0.4)) * 0.16;
    beam.material.opacity = beamOp;
    beam.visible = beamOp > 0.01;

    const fireOp = 0.2 + 0.8 * night;
    fire.material.opacity = fireOp;
    fire.visible = fireOp > 0.02;

    beaconMat.opacity = 0.35 + 0.65 * night;
  }

  return {
    update,
    triggerLaunch,
    isLaunching: () => launchT >= 0,
  };
}
