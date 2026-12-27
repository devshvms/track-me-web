import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { evaluateProgress, computeCrossings, computeCairnMinutes } from '../src/progress.js';
import { createTrailSystem } from '../src/trail.js';
import { createCameraSystem } from '../src/camera.js';
import { buildSeaGeometry } from '../src/terrain.js';
import { H, SEASON, coastZ, seasonKey } from '../src/math.js';
import {
  validateInitArgs,
  validateProgressArgs,
  validateSeasonArgs,
  validateTimeArgs,
  validatePeersArgs,
  validateCameraArgs,
  validateSnapshotArgs,
  validateReplayArgs,
  createWorldBridge,
} from '../src/bridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '../data');
const checkpointsData = JSON.parse(fs.readFileSync(path.join(dataDir, 'checkpoints.json'), 'utf8'));
const testVectors = JSON.parse(fs.readFileSync(path.join(dataDir, 'test-vectors.json'), 'utf8'));

test('evaluateProgress matches all test-vectors.json progress expectations', () => {
  assert.ok(Array.isArray(testVectors.progress) && testVectors.progress.length > 0);
  for (const vec of testVectors.progress) {
    const actual = evaluateProgress(checkpointsData, vec.minutes);
    assert.deepEqual(
      actual,
      vec,
      `Mismatch at test vector minutes=${vec.minutes}`
    );
  }
});

test('computeCrossings matches all test-vectors.json crossings expectations', () => {
  assert.ok(Array.isArray(testVectors.crossings) && testVectors.crossings.length > 0);
  for (const vec of testVectors.crossings) {
    const actual = computeCrossings(checkpointsData, vec.from, vec.to);
    assert.deepEqual(
      actual,
      vec.crossed,
      `Mismatch at crossings vector from=${vec.from} to=${vec.to}`
    );
  }
  assert.deepEqual(computeCrossings(checkpointsData, 180, 150), []);
});

test('computeCairnMinutes generates hourly cairns only on gaps > 180 minutes', () => {
  const cairns = computeCairnMinutes(checkpointsData);
  assert.ok(cairns.length > 0);
  assert.equal(cairns[0], 450);
  assert.ok(cairns.includes(450) && cairns.includes(510) && cairns.includes(570));
  assert.ok(!cairns.includes(390) && !cairns.includes(600));
});

test('trail system maps minutes monotonically to 3D world positions aligned with checkpoints', () => {
  const trail = createTrailSystem(null, checkpointsData);
  assert.equal(trail.cps.length, checkpointsData.checkpoints.length + 1);

  let prevAlong = -1;
  for (const cp of trail.cps) {
    const along = trail.alongForMinutes(cp.minutes);
    assert.ok(along >= prevAlong, `alongForMinutes not monotonic at ${cp.id}`);
    prevAlong = along;

    const pt = trail.pointAt(along);
    assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z));
    assert.ok(Math.hypot(pt.x - cp.x, pt.z - cp.z) < 0.01, `Point mismatch at checkpoint ${cp.id}`);
  }

  assert.equal(trail.alongForMinutes(-50), 0);
  assert.equal(trail.alongForMinutes(0), 0);
  assert.equal(trail.alongForMinutes(99999), trail.alongForMinutes(9600));
});

test('bridge argument validators accept valid inputs and reject invalid arguments', () => {
  assert.deepEqual(validateInitArgs({}), {
    dpr: undefined,
    quality: 'auto',
    reduceMotion: false,
    lang: 'en',
    strings: {},
    data: undefined,
  });
  assert.throws(() => validateInitArgs(null), TypeError);
  assert.throws(() => validateInitArgs({ dpr: 0 }), RangeError);
  assert.throws(() => validateInitArgs({ quality: 'ultra' }), RangeError);
  assert.throws(() => validateInitArgs({ reduceMotion: 'yes' }), TypeError);

  assert.deepEqual(validateProgressArgs({ minutes: 42 }), { minutes: 42, glowFromMinutes: null });
  assert.throws(() => validateProgressArgs({ minutes: -1 }), RangeError);
  assert.throws(() => validateProgressArgs({ minutes: NaN }), RangeError);

  assert.deepEqual(validateSeasonArgs({ country: 'in', month: 6 }), {
    country: 'IN',
    month: 6,
    weather: 'auto',
  });
  assert.throws(() => validateSeasonArgs({ country: 'IND', month: 6 }), RangeError);
  assert.throws(() => validateSeasonArgs({ country: 'US', month: 12 }), RangeError);

  assert.deepEqual(validateTimeArgs({ hour: 13.5 }), { hour: 13.5 });
  assert.throws(() => validateTimeArgs({ hour: 25 }), RangeError);

  assert.deepEqual(validatePeersArgs([{ minutes: 100 }]), [{ minutes: 100 }]);
  assert.throws(() => validatePeersArgs('not-array'), TypeError);
  assert.throws(() => validatePeersArgs([{ minutes: -5 }]), RangeError);

  assert.deepEqual(validateCameraArgs({ preset: 'bird' }), { preset: 'bird' });
  assert.throws(() => validateCameraArgs({ preset: 'orbit' }), RangeError);

  assert.deepEqual(validateSnapshotArgs({ w: 800, h: 600 }), { w: 800, h: 600, checkpoint: undefined });
  assert.deepEqual(validateSnapshotArgs({ w: 720, h: 900, checkpoint: null }), { w: 720, h: 900, checkpoint: undefined });
  assert.deepEqual(validateSnapshotArgs({ w: 720, h: 900, checkpoint: ' lighthouse ' }), { w: 720, h: 900, checkpoint: 'lighthouse' });
  assert.deepEqual(validateSnapshotArgs({ w: 720, h: 900, checkpoint: 5 }), { w: 720, h: 900, checkpoint: 5 });
  assert.throws(() => validateSnapshotArgs({ w: 0, h: 600 }), RangeError);
  assert.throws(() => validateSnapshotArgs({ w: 720, h: 900, checkpoint: '   ' }), RangeError);
  assert.throws(() => validateSnapshotArgs({ w: 720, h: 900, checkpoint: -1 }), RangeError);
  assert.throws(() => validateSnapshotArgs({ w: 720, h: 900, checkpoint: 1.5 }), RangeError);
  assert.throws(() => validateSnapshotArgs({ w: 720, h: 900, checkpoint: true }), TypeError);

  assert.deepEqual(validateReplayArgs({ fromMinutes: 10, toMinutes: 60 }), {
    fromMinutes: 10,
    toMinutes: 60,
  });
  assert.throws(() => validateReplayArgs({ fromMinutes: 60, toMinutes: 10 }), RangeError);
});

test('createWorldBridge handles idempotent init and forwards host calls', async () => {
  const calls = [];
  const runtime = {
    init: (opts) => calls.push(['init', opts]),
    updateInit: (opts) => calls.push(['updateInit', opts]),
    setProgress: (args) => calls.push(['setProgress', args]),
    setSeason: (args) => calls.push(['setSeason', args]),
    setTime: (args) => calls.push(['setTime', args]),
    setPeers: (args) => calls.push(['setPeers', args]),
    camera: (args) => calls.push(['camera', args]),
    pause: () => calls.push(['pause']),
    resume: () => calls.push(['resume']),
    snapshot: (args) => `data:image/png;base64,${args.w || 0}x${args.h || 0}`,
    replayTrip: (args) => calls.push(['replayTrip', args]),
  };

  const bridge = createWorldBridge(runtime);
  bridge.init({ quality: 'high' });
  bridge.init({ quality: 'low', reduceMotion: true });
  bridge.setProgress({ minutes: 300 });
  bridge.setSeason({ country: 'JP', month: 3 });
  bridge.setTime({ hour: 19 });
  bridge.setPeers([{ minutes: 120 }]);
  bridge.camera({ preset: 'summit' });
  bridge.pause();
  bridge.resume();
  const png = await bridge.snapshot({ w: 640, h: 360 });
  bridge.replayTrip({ fromMinutes: 100, toMinutes: 300 });

  assert.equal(calls[0][0], 'init');
  assert.equal(calls[1][0], 'updateInit');
  assert.equal(calls[1][1].quality, 'low');
  assert.equal(calls[1][1].reduceMotion, true);
  assert.equal(png, 'data:image/png;base64,640x360');
  assert.equal(calls.length, 10);
});

test('camera setPreset(..., true) unwraps object progressFn().minutes instead of passing object to alongForMinutes', () => {
  const trail = createTrailSystem(null, checkpointsData);
  const fakeCamera = {
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    lookAt() {},
  };
  const camSys = createCameraSystem(null, fakeCamera, trail, (m = 0) => ({ minutes: m, nextIndex: 1 }));
  camSys.setPreset('home', true);
  const marina = trail.pointAt(trail.alongForMinutes(0));
  assert.ok(Math.abs(camSys.cam.target.x - marina.x) < 120, `expected target near marina x=${marina.x}, got ${camSys.cam.target.x}`);
  assert.ok(Math.abs(camSys.cam.target.z - marina.z) < 120, `expected target near marina z=${marina.z}, got ${camSys.cam.target.z}`);
});

test('buildSeaGeometry has no vertices north of coastZ(x) - 15 and faces +Y', () => {
  const geo = buildSeaGeometry();
  const pos = geo.attributes.position.array;
  const nor = geo.attributes.normal.array;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i];
    const y = pos[i + 1];
    const z = pos[i + 2];
    assert.equal(y, 0);
    assert.ok(z >= coastZ(x) - 15 - 1e-4, `sea vertex (${x}, ${z}) extends north of coastZ-15`);
    assert.ok(nor[i + 1] > 0.999, `expected +Y normal, got ${nor[i + 1]}`);
  }
});

function readWebpDimensions(buf) {
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP');
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8 ') {
    return {
      width: buf.readUInt16LE(26) & 0x3fff,
      height: buf.readUInt16LE(28) & 0x3fff,
    };
  }
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    };
  }
  if (chunk === 'VP8X') {
    return {
      width: 1 + buf.readUIntLE(24, 3),
      height: 1 + buf.readUIntLE(27, 3),
    };
  }
  throw new Error(`Unsupported WebP chunk: ${chunk}`);
}

test('world fallback frames and manifest match SEASON table, sizes, and bundle budget (TASK-459)', () => {
  const fallbackRoot = path.resolve(__dirname, '../fallback');
  const expectedSeasons = Object.keys(SEASON);
  const targets = [
    { name: 'android', width: 1080, height: 1920 },
    { name: 'ios', width: 1290, height: 2796 },
  ];

  for (const target of targets) {
    const dir = path.join(fallbackRoot, target.name);
    const manifestPath = path.join(dir, 'fallback-manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    assert.equal(manifest.version, 1);
    assert.equal(manifest.camera, 'home');
    assert.equal(manifest.defaultCountry, 'ZZ');
    assert.deepEqual(manifest.size, { width: target.width, height: target.height });
    assert.deepEqual(manifest.seasons, expectedSeasons);
    assert.deepEqual(manifest.dayBounds, {
      default: { sunriseHour: 5.8, sunsetHour: 18.7 },
      winter: { sunriseHour: 6.8, sunsetHour: 17.6 },
    });

    for (const country of ['IN', 'BR', 'PH', 'ID', 'ZZ']) {
      assert.equal(manifest.countries[country].length, 12);
      for (let m = 0; m < 12; m++) {
        assert.equal(manifest.countries[country][m], seasonKey(country, m, 'auto'));
      }
    }

    let totalBytes = fs.statSync(manifestPath).size;
    for (const seasonId of expectedSeasons) {
      for (const slot of ['day', 'night']) {
        const filename = manifest.frames[seasonId][slot];
        assert.equal(filename, `${seasonId}-${slot}.webp`);
        const filePath = path.join(dir, filename);
        const buf = fs.readFileSync(filePath);
        totalBytes += buf.length;
        const dims = readWebpDimensions(buf);
        assert.deepEqual(dims, { width: target.width, height: target.height });
      }
    }

    assert.ok(
      totalBytes <= 1_300_000,
      `${target.name} fallback total ${totalBytes} bytes exceeds 1,300,000 budget ceiling (must leave headroom for 146 KB world bundle within 1.5 MB)`
    );
  }
});

test('home camera frames You and next checkpoint flag clear of top HUD and bottom cards on phone viewports', () => {
  const trail = createTrailSystem(null, checkpointsData);
  const project = (vec, cam) => {
    const c = vec.clone().project(cam);
    return { xPct: (c.x + 1) * 50, yPct: (1 - c.y) * 50 };
  };

  for (const [w, h] of [[360, 640], [430, 932]]) {
    const cam = new THREE.PerspectiveCamera(58, w / h, 1, 12000);
    // Test both single-frame reduceMotion fallback (minutes=0) and steady-state live frames
    for (const m of [0, 15, 150, 1400]) {
      const camSys = createCameraSystem(null, cam, trail, (mm = m) => ({
        ...evaluateProgress(checkpointsData, mm),
        nextIndex: checkpointsData.checkpoints.findIndex((c) => c.minutes > mm),
      }));
      camSys.setReduceMotion(true);
      camSys.setPreset('home');
      camSys.update(0, m);
      cam.updateMatrixWorld();

      const youPos = trail.pointAt(trail.alongForMinutes(m));
      const youScr = project(youPos, cam);
      const nextIdx = checkpointsData.checkpoints.findIndex((c) => c.minutes > m);
      const fal = trail.cpAlong[nextIdx];
      const fp = trail.pointAt(fal);
      const fp2 = trail.pointAt(fal + 4);
      const fl = Math.hypot(fp2.x - fp.x, fp2.z - fp.z) || 1;
      const fx = fp.x + (-(fp2.z - fp.z) / fl) * 6;
      const fz = fp.z + ((fp2.x - fp.x) / fl) * 6;
      const nextFlagBase = new THREE.Vector3(fx, H(fx, fz), fz);
      const nextScr = project(nextFlagBase, cam);

      assert.ok(
        youScr.yPct >= 44 && youScr.yPct <= 51,
        `${w}x${h} m=${m} You y=${youScr.yPct.toFixed(1)}% outside 44–51% safe center band`
      );
      assert.ok(
        nextScr.yPct >= 24 && nextScr.yPct <= 52,
        `${w}x${h} m=${m} Next y=${nextScr.yPct.toFixed(1)}% outside 24–52% clear of bottom cards`
      );
      assert.ok(
        youScr.xPct >= 25 && youScr.xPct <= 75 && nextScr.xPct >= 25 && nextScr.xPct <= 92,
        `${w}x${h} m=${m} horizontal bounds out of safe zone: You=${youScr.xPct.toFixed(1)}% Next=${nextScr.xPct.toFixed(1)}%`
      );
    }
  }
});

test('camera frameCheckpoint centers the checkpoint with sky in the top fifth and restores exact state (TASK-458)', () => {
  const trail = createTrailSystem(null, checkpointsData);
  const project = (vec, cam) => {
    const c = vec.clone().project(cam);
    return { xPct: (c.x + 1) * 50, yPct: (1 - c.y) * 50 };
  };

  for (const [w, h, fov] of [[720, 900, 58], [640, 360, 42]]) {
    const cam = new THREE.PerspectiveCamera(fov, w / h, 1, 12000);
    const camSys = createCameraSystem(null, cam, trail, () => ({ minutes: 1400, nextIndex: 12 }));
    camSys.setReduceMotion(true);
    camSys.setPreset('home');
    camSys.update(0, 1400);
    cam.updateMatrixWorld();

    const saved = camSys.getState();
    for (const id of ['marina', 'lighthouse', 'sunflower', 'fort', 'summit']) {
      const cp = trail.cps.find((c) => c.id === id);
      assert.ok(cp, `Missing checkpoint ${id}`);
      const framed = camSys.frameCheckpoint(cp, fov);
      const cpScr = project(framed.target, cam);
      assert.ok(Math.abs(cpScr.xPct - 50) < 0.5, `${id} ${w}x${h} x=${cpScr.xPct.toFixed(2)}% not centered`);
      assert.ok(Math.abs(cpScr.yPct - 50) < 0.5, `${id} ${w}x${h} y=${cpScr.yPct.toFixed(2)}% not centered`);

      // Flat horizon ray at target elevation along camera horizontal forward should project near top 20%.
      const fwdX = -Math.sin(framed.yaw);
      const fwdZ = -Math.cos(framed.yaw);
      const horizonPt = new THREE.Vector3(
        cam.position.x + fwdX * 8000,
        cam.position.y,
        cam.position.z + fwdZ * 8000
      );
      const hScr = project(horizonPt, cam);
      assert.ok(
        hScr.yPct >= 14 && hScr.yPct <= 27,
        `${id} ${w}x${h} horizon y=${hScr.yPct.toFixed(1)}% outside sky-top-fifth band (14–27%)`
      );
    }

    camSys.restoreState(saved);
    assert.equal(camSys.cam.preset, saved.preset);
    assert.equal(camSys.cam.follow, saved.follow);
    assert.equal(camSys.cam.yaw, saved.yaw);
    assert.equal(camSys.cam.pitch, saved.pitch);
    assert.equal(camSys.cam.dist, saved.dist);
    assert.ok(cam.position.distanceTo(saved.position) < 1e-6);
    assert.ok(camSys.cam.target.distanceTo(saved.target) < 1e-6);
  }
});
