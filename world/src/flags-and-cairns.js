import * as THREE from 'three';
import { H } from './math.js';
import { computeCairnMinutes } from './progress.js';
import { makeTransform, mergeColoredParts } from './geometry-merge.js';

export function createFlagsAndCairnsSystem(scene, trailSystem, data) {
  const C = (h) => new THREE.Color(h);
  const { cps, cpAlong, alongForMinutes, pointAt } = trailSystem;

  // Flags: 1 InstancedMesh for poles + 1 InstancedMesh for pennants (2 draw calls total for all 23 flags)
  const flagEntries = cps.filter((c) => !c.isLaunch);
  const poleGeo = new THREE.CylinderGeometry(0.35, 0.35, 12, 5);
  poleGeo.translate(0, 6, 0);
  const penGeo = new THREE.BufferGeometry();
  penGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 12, 0, 7, 10.2, 0, 0, 8, 0], 3));

  const polesMesh = new THREE.InstancedMesh(poleGeo, new THREE.MeshLambertMaterial({ color: 0x2b3440 }), flagEntries.length);
  const pennantsMesh = new THREE.InstancedMesh(
    penGeo,
    new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, fog: false }),
    flagEntries.length
  );

  const flagPositions = [];
  const flagIndices = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const pVec = new THREE.Vector3();

  flagEntries.forEach((c, idx) => {
    const al = cpAlong[c.index];
    const p = pointAt(al);
    const p2 = pointAt(al + 4);
    let tx = p2.x - p.x;
    let tz = p2.z - p.z;
    const l = Math.hypot(tx, tz) || 1;
    const ox = (-tz / l) * 6;
    const oz = (tx / l) * 6;
    const fx = p.x + ox;
    const fz = p.z + oz;
    const fy = H(fx, fz);
    const sc = c.gateLevel !== undefined ? 1.45 : 1;

    pVec.set(fx, fy, fz);
    s.setScalar(sc);
    m.compose(pVec, q, s);
    polesMesh.setMatrixAt(idx, m);
    pennantsMesh.setMatrixAt(idx, m);
    pennantsMesh.setColorAt(idx, C('#ffffff'));

    flagPositions.push(pVec.clone());
    flagIndices.push(c.index);
  });
  scene.add(polesMesh);
  scene.add(pennantsMesh);

  // Invisible tap-target spheres merged or raycasted against flagPositions (0 draw calls)
  // Using math ray-distance test against flagPositions avoids adding extra meshes/draw calls.

  // Cairns (1 InstancedMesh)
  const cairnMins = computeCairnMinutes(data);
  const cg1 = new THREE.CylinderGeometry(0.6, 1.6, 3.2, 6);
  cg1.translate(0, 1.6, 0);
  const cg2 = new THREE.CylinderGeometry(0.3, 1.0, 2.2, 6);
  cg2.translate(0, 4.0, 0);
  const cairnGeo = mergeColoredParts([
    { geometry: cg1, color: '#ffffff' },
    { geometry: cg2, color: '#ffffff' },
  ]);
  cg1.dispose();
  cg2.dispose();
  const cairns = new THREE.InstancedMesh(
    cairnGeo,
    new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false }),
    Math.max(1, cairnMins.length)
  );
  cairns.count = cairnMins.length;
  cairnMins.forEach((cm, i) => {
    const al = alongForMinutes(cm);
    const p = pointAt(al);
    const p2 = pointAt(al + 3);
    const nx = -(p2.z - p.z);
    const nz = p2.x - p.x;
    const l = Math.hypot(nx, nz) || 1;
    const x = p.x + (nx / l) * 5;
    const z = p.z + (nz / l) * 5;
    m.makeTranslation(x, H(x, z), z);
    cairns.setMatrixAt(i, m);
    cairns.setColorAt(i, C('#ffffff'));
  });
  if (cairnMins.length === 0) cairns.visible = false;
  scene.add(cairns);

  // Player dot: merged core (sphere + ring = 1 mesh), pulse ring (1 mesh), vertical beam (1 mesh) -> 3 draw calls
  const dot = new THREE.Group();
  const coreParts = [
    { geometry: new THREE.SphereGeometry(2.8, 20, 14), color: '#29b6f6', matrix: makeTransform() },
    { geometry: new THREE.TorusGeometry(3.9, 0.6, 8, 32), color: '#ffffff', matrix: makeTransform({ rot: [0, 0, 0] }) },
  ];
  const coreGeo = mergeColoredParts(coreParts);
  coreParts.forEach((pt) => pt.geometry.dispose());
  const coreMesh = new THREE.Mesh(coreGeo, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }));
  coreMesh.scale.setScalar(1.24);
  coreMesh.position.y = 5.4;
  dot.add(coreMesh);

  const pulse = new THREE.Mesh(
    new THREE.RingGeometry(4.5, 6.2, 40),
    new THREE.MeshBasicMaterial({
      color: C('#29b6f6'),
      transparent: true,
      opacity: 0.5,
      side: THREE.DoubleSide,
      fog: false,
      depthWrite: false,
    })
  );
  pulse.rotation.x = -Math.PI / 2;
  dot.add(pulse);

  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(0.5, 0.9, 90, 8, 1, true),
    new THREE.MeshBasicMaterial({
      color: C('#29b6f6'),
      transparent: true,
      opacity: 0.22,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    })
  );
  beam.position.y = 45;
  dot.add(beam);
  scene.add(dot);

  // Peers: 1 InstancedMesh of billboarded avatar discs (0 draw calls when peers = [])
  const MAX_PEERS = 16;
  const peerAtlas = document.createElement('canvas');
  peerAtlas.width = 384;
  peerAtlas.height = 384;
  const peerTex = new THREE.CanvasTexture(peerAtlas);
  peerTex.colorSpace = THREE.SRGBColorSpace;
  const peerGeo = new THREE.PlaneGeometry(9, 9);
  const tileAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PEERS * 2), 2);
  peerGeo.setAttribute('aTile', tileAttr);

  const peerMat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    fog: false,
    uniforms: { uMap: { value: peerTex } },
    vertexShader: `attribute vec2 aTile;
    varying vec2 vUv;
    void main() {
      vUv = (uv + aTile) / 4.0;
      vec4 lp = instanceMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * modelViewMatrix * lp;
    }`,
    fragmentShader: `uniform sampler2D uMap;
    varying vec2 vUv;
    void main() {
      vec4 tex = texture2D(uMap, vUv);
      if (tex.a < 0.05) discard;
      gl_FragColor = tex;
      #include <colorspace_fragment>
    }`,
  });
  const peerMesh = new THREE.InstancedMesh(peerGeo, peerMat, MAX_PEERS);
  peerMesh.count = 0;
  peerMesh.visible = false;
  peerMesh.frustumCulled = false;
  scene.add(peerMesh);

  let currentPeers = [];

  function setPeers(peers) {
    const list = Array.isArray(peers) ? peers.slice(0, MAX_PEERS) : [];
    currentPeers = list;
    if (list.length === 0) {
      peerMesh.count = 0;
      peerMesh.visible = false;
      return;
    }

    const g = peerAtlas.getContext('2d');
    g.clearRect(0, 0, 384, 384);
    list.forEach((peer, i) => {
      const col = i % 4;
      const row = 3 - Math.floor(i / 4); // flip Y for CanvasTexture UV
      const cx = col * 96 + 48;
      const cy = (3 - row) * 96 + 48;
      const label = String(peer.initial || peer.name || '?').slice(0, 1).toUpperCase();
      const fill = peer.color || '#f08a5d';
      g.fillStyle = '#fff';
      g.beginPath();
      g.arc(cx, cy, 44, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = fill;
      g.beginPath();
      g.arc(cx, cy, 37, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#12161c';
      g.font = '800 38px system-ui, sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(label, cx, cy + 2);
      tileAttr.setXY(i, col, row);
    });
    peerTex.needsUpdate = true;
    tileAttr.needsUpdate = true;
    peerMesh.count = list.length;
    peerMesh.visible = true;
  }

  function updatePeerBillboards(camera) {
    coreMesh.quaternion.copy(camera.quaternion);
    if (!peerMesh.visible || currentPeers.length === 0) return;
    currentPeers.forEach((peer, i) => {
      const mins = typeof peer.minutes === 'number' ? peer.minutes : 0;
      const al = alongForMinutes(mins);
      const p = pointAt(al);
      const p2 = pointAt(al + 3);
      const nx = -(p2.z - p.z);
      const nz = p2.x - p.x;
      const l = Math.hypot(nx, nz) || 1;
      const off = (i % 2 ? 1 : -1) * 9;
      const px = p.x + (nx / l) * off;
      const pz = p.z + (nz / l) * off;
      pVec.set(px, H(px, pz) + 7, pz);
      s.set(1, 1, 1);
      m.compose(pVec, camera.quaternion, s);
      peerMesh.setMatrixAt(i, m);
    });
    peerMesh.instanceMatrix.needsUpdate = true;
  }

  const doneC = C('#e9b44c');
  const nextC = C('#29b6f6');
  const todoC = C('#ffffff');

  function applyProgress(minutes, glowFromMinutes) {
    trailSystem.trailMat.uniforms.uDone.value = alongForMinutes(minutes);
    trailSystem.trailMat.uniforms.uGlow.value =
      glowFromMinutes == null ? -1 : alongForMinutes(glowFromMinutes);

    let nextIdx = -1;
    for (let i = 0; i < cps.length; i++) {
      if (cps[i].minutes > minutes) {
        nextIdx = i;
        break;
      }
    }

    flagEntries.forEach((c, idx) => {
      const col = c.minutes <= minutes ? doneC : c.index === nextIdx ? nextC : todoC;
      pennantsMesh.setColorAt(idx, col);
    });
    if (pennantsMesh.instanceColor) pennantsMesh.instanceColor.needsUpdate = true;

    if (cairnMins.length > 0) {
      cairnMins.forEach((cm, i) => {
        cairns.setColorAt(i, cm <= minutes ? doneC : todoC);
      });
      if (cairns.instanceColor) cairns.instanceColor.needsUpdate = true;
    }

    const dp = pointAt(alongForMinutes(minutes));
    dot.position.copy(dp);
  }

  function updatePulse(t, reduceMotion) {
    if (reduceMotion) {
      pulse.scale.setScalar(1.2);
      pulse.material.opacity = 0.35;
      return;
    }
    const k = (t * 0.8) % 1;
    pulse.scale.setScalar(1 + k * 2.2);
    pulse.material.opacity = 0.55 * (1 - k);
  }

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  function hitTestCheckpoint(normX, normY, camera) {
    ndc.set(normX * 2 - 1, -(normY * 2 - 1));
    raycaster.setFromCamera(ndc, camera);
    const ray = raycaster.ray;
    let bestId = null;
    let bestDist = Infinity;
    for (let i = 0; i < flagEntries.length; i++) {
      const cp = flagEntries[i];
      const base = flagPositions[i];
      const center = new THREE.Vector3(base.x, base.y + 8, base.z);
      const distToRay = ray.distanceToPoint(center);
      const camDist = camera.position.distanceTo(center);
      const hitRadius = Math.max(10, camDist * 0.04);
      if (distToRay <= hitRadius && camDist < bestDist) {
        bestDist = camDist;
        bestId = cp.id;
      }
    }
    return bestId;
  }

  return {
    dot,
    applyProgress,
    updatePulse,
    setPeers,
    updatePeerBillboards,
    hitTestCheckpoint,
  };
}
