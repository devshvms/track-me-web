import * as THREE from 'three';
import defaultCheckpoints from '../data/checkpoints.json';
import { SEASON, lerp, seasonKey } from './math.js';
import { computeCrossings, evaluateProgress } from './progress.js';
import { createTerrainSystem } from './terrain.js';
import { createTrailSystem } from './trail.js';
import { createFlagsAndCairnsSystem } from './flags-and-cairns.js';
import { createCitySystem } from './city.js';
import { createLandmarksSystem } from './landmarks.js';
import { createSkySystem } from './sky.js';
import { createWeatherSystem } from './weather.js';
import { createCameraSystem } from './camera.js';
import { createQualityController } from './quality.js';
import { createWorldBridge, postHostMessage } from './bridge.js';

function bootWorld() {
  const canvas = document.getElementById('world-canvas');
  if (!canvas) {
    postHostMessage({ type: 'error', code: 'MISSING_CANVAS' });
    return;
  }

  const isTouch =
    (typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches) ||
    (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0);
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: !isTouch,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
  } catch (_err) {
    postHostMessage({ type: 'error', code: 'NO_WEBGL' });
    return;
  }

  if (!renderer.getContext()) {
    postHostMessage({ type: 'error', code: 'NO_WEBGL' });
    return;
  }

  renderer.shadowMap.enabled = false;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 1, 12000);
  let hostInitialized = false;

  const now = new Date();
  const S = {
    country: 'IN',
    month: now.getMonth(),
    weather: 'auto',
    hour: now.getHours() + now.getMinutes() / 60,
    minutes: 0,
    dispMin: 0,
    glowFrom: null,
    reduceMotion: false,
    data: defaultCheckpoints,
    strings: {},
    lang: 'en',
  };

  let lastSeason = null;
  let anim = null;
  let clock = 0;
  let readySent = false;
  const tStart = performance.now();

  const terrainSystem = createTerrainSystem(scene, isTouch);
  const trailSystem = createTrailSystem(scene, S.data);
  terrainSystem.buildTrees(trailSystem.TR);
  const flagsSystem = createFlagsAndCairnsSystem(scene, trailSystem, S.data);
  const citySystem = createCitySystem(scene, trailSystem.TR);
  const landmarksSystem = createLandmarksSystem(scene);
  const skySystem = createSkySystem(scene);
  const weatherSystem = createWeatherSystem(scene);

  const progressHelper = (m = S.dispMin) => {
    const info = evaluateProgress(S.data, m);
    const nextIndex = S.data.checkpoints.findIndex((c) => c.minutes > m);
    return { ...info, nextIndex };
  };

  let qualityCtrl;
  const cameraSystem = createCameraSystem(canvas, camera, trailSystem, progressHelper, {
    onActivity: (ms) => qualityCtrl?.requestRender(ms),
    onTap: (nx, ny) => {
      const id = flagsSystem.hitTestCheckpoint(nx, ny, camera);
      if (id) {
        postHostMessage({ type: 'checkpointTap', id });
      }
    },
  });

  function applySeasonAndTime() {
    const sk = seasonKey(S.country, S.month, S.weather);
    if (sk !== lastSeason) {
      terrainSystem.applySeason(sk);
      lastSeason = sk;
    }
    const P = SEASON[sk];
    const fx = S.weather === 'wind' ? 'leaves' : S.weather === 'clear' ? null : P.fx;
    weatherSystem.setWeather(fx);
    const wind = S.weather === 'wind' ? 1 : P.wind;
    skySystem.setWind(wind);
    skySystem.applyTime({
      country: S.country,
      month: S.month,
      weather: S.weather,
      hour: S.hour,
      camTarget: cameraSystem.cam.target,
      waterU: terrainSystem.waterU,
      citySystem,
      landmarksSystem,
    });
  }

  function renderFrame(dt) {
    clock += dt;
    const t = clock;

    if (anim) {
      if (S.reduceMotion) {
        const crossed = computeCrossings(S.data, anim.from, anim.to);
        S.minutes = S.dispMin = anim.to;
        anim = null;
        flagsSystem.applyProgress(S.dispMin, S.glowFrom);
        if (crossed.length > 0) postHostMessage({ type: 'crossed', ids: crossed });
      } else {
        anim.t += dt / 2.6;
        const e = anim.t >= 1 ? 1 : 1 - Math.pow(1 - anim.t, 3);
        S.dispMin = lerp(anim.from, anim.to, e);
        flagsSystem.applyProgress(S.dispMin, S.glowFrom);
        if (anim.t >= 1) {
          const crossed = computeCrossings(S.data, anim.from, anim.to);
          S.minutes = S.dispMin = anim.to;
          anim = null;
          if (crossed.length > 0) postHostMessage({ type: 'crossed', ids: crossed });
        }
      }
    }

    trailSystem.trailMat.uniforms.uTime.value = t;
    terrainSystem.waterU.uTime.value = t;
    flagsSystem.updatePulse(t, S.reduceMotion);
    landmarksSystem.update(t, dt, SEASON[seasonKey(S.country, S.month, S.weather)].wind, skySystem.getNight(), S.reduceMotion);
    weatherSystem.update(t, dt, cameraSystem.cam.target, SEASON[seasonKey(S.country, S.month, S.weather)].wind);
    cameraSystem.update(dt, S.dispMin);
    skySystem.update(t, dt, camera, cameraSystem.cam.target, cameraSystem.cam.dist, S.reduceMotion);
    flagsSystem.updatePeerBillboards(camera);

    renderer.render(scene, camera);
    if (!readySent) {
      readySent = true;
      postHostMessage({
        type: 'ready',
        firstFrameMs: Math.round(performance.now() - tStart),
        tier: qualityCtrl.getTier(),
      });
    }
  }

  qualityCtrl = createQualityController({
    renderer,
    scene,
    camera,
    sun: skySystem.sun,
    canvas,
    terrainSystem,
    isTouch,
    onTierChanged: (info) => postHostMessage({ type: 'tier', ...info }),
    onContextLost: () => postHostMessage({ type: 'contextLost' }),
    onContextRestored: () => {
      lastSeason = null;
      applySeasonAndTime();
      flagsSystem.applyProgress(S.dispMin, S.glowFrom);
      postHostMessage({ type: 'contextRestored' });
    },
    renderFrame,
    canRender: () => hostInitialized,
    hasActiveMotion: () =>
      Boolean(anim) ||
      !cameraSystem.isSettled() ||
      cameraSystem.isDragging() ||
      landmarksSystem.isLaunching() ||
      weatherSystem.isActive(),
  });

  const runtime = {
    init(opts) {
      hostInitialized = true;
      if (opts.data) S.data = opts.data;
      S.lang = opts.lang;
      S.strings = opts.strings;
      S.reduceMotion = opts.reduceMotion;
      cameraSystem.setReduceMotion(S.reduceMotion);
      weatherSystem.setReduceMotion(S.reduceMotion);
      qualityCtrl.setOptions({ dpr: opts.dpr, quality: opts.quality, reduceMotion: S.reduceMotion });
      applySeasonAndTime();
      flagsSystem.applyProgress(S.dispMin, S.glowFrom);
      cameraSystem.setPreset('home', true);
      qualityCtrl.requestRender(S.reduceMotion ? 0 : 1200);
    },
    updateInit(opts) {
      S.lang = opts.lang;
      S.strings = opts.strings;
      S.reduceMotion = opts.reduceMotion;
      cameraSystem.setReduceMotion(S.reduceMotion);
      weatherSystem.setReduceMotion(S.reduceMotion);
      qualityCtrl.setOptions({ dpr: opts.dpr, quality: opts.quality, reduceMotion: S.reduceMotion });
      qualityCtrl.requestRender(S.reduceMotion ? 0 : 600);
    },
    setProgress({ minutes, glowFromMinutes }) {
      if (anim) {
        const skippedFrom = anim.from;
        anim = null;
        const crossed = computeCrossings(S.data, skippedFrom, minutes);
        if (crossed.length > 0) postHostMessage({ type: 'crossed', ids: crossed });
      }
      S.minutes = S.dispMin = minutes;
      S.glowFrom = glowFromMinutes;
      flagsSystem.applyProgress(S.dispMin, S.glowFrom);
      qualityCtrl.requestRender(S.reduceMotion ? 0 : 1200);
    },
    setSeason({ country, month, weather }) {
      S.country = country;
      S.month = month;
      S.weather = weather || 'auto';
      applySeasonAndTime();
      qualityCtrl.requestRender(S.reduceMotion ? 0 : 1000);
    },
    setTime({ hour }) {
      S.hour = hour;
      applySeasonAndTime();
      qualityCtrl.requestRender(S.reduceMotion ? 0 : 600);
    },
    setPeers(peers) {
      flagsSystem.setPeers(peers);
      qualityCtrl.requestRender(0);
    },
    camera({ preset }) {
      cameraSystem.setPreset(preset);
      qualityCtrl.requestRender(S.reduceMotion ? 0 : 1500);
    },
    pause() {
      qualityCtrl.pause();
    },
    resume() {
      qualityCtrl.resume();
    },
    async snapshot({ w, h, checkpoint }) {
      let targetCp = null;
      if (checkpoint !== undefined) {
        targetCp = trailSystem.cps.find((c) =>
          typeof checkpoint === 'number' ? c.index === checkpoint : c.id === checkpoint
        );
        if (!targetCp) {
          throw new RangeError(`Unknown checkpoint: ${checkpoint}`);
        }
      }
      const prevW = canvas.width;
      const prevH = canvas.height;
      const prevPr = renderer.getPixelRatio();
      const prevAspect = camera.aspect;
      const prevFov = camera.fov;
      const prevCamState = targetCp ? cameraSystem.getState() : null;
      const prevDotVisible = flagsSystem.dot.visible;
      try {
        if (w && h) {
          renderer.setPixelRatio(1);
          renderer.setSize(w, h, false);
          camera.aspect = w / h;
          camera.fov = camera.aspect < 0.8 ? 58 : 42;
          camera.updateProjectionMatrix();
        }
        if (targetCp) {
          flagsSystem.dot.visible = false;
          const framed = cameraSystem.frameCheckpoint(targetCp, camera.fov);
          skySystem.update(clock, 0, camera, framed.target, framed.dist, true);
          flagsSystem.updatePeerBillboards(camera);
        }
        renderer.render(scene, camera);
        return canvas.toDataURL('image/png');
      } finally {
        if (prevCamState) {
          cameraSystem.restoreState(prevCamState);
          flagsSystem.dot.visible = prevDotVisible;
          skySystem.update(clock, 0, camera, cameraSystem.cam.target, cameraSystem.cam.dist, true);
          flagsSystem.updatePeerBillboards(camera);
        }
        if (w && h) {
          renderer.setPixelRatio(prevPr);
          renderer.setSize(prevW / prevPr, prevH / prevPr, false);
          camera.aspect = prevAspect;
          camera.fov = prevFov;
          camera.updateProjectionMatrix();
        }
        renderer.render(scene, camera);
      }
    },
    replayTrip({ fromMinutes, toMinutes }) {
      S.glowFrom = fromMinutes;
      S.dispMin = fromMinutes;
      anim = { from: fromMinutes, to: toMinutes, t: 0 };
      cameraSystem.setPreset('home');
      flagsSystem.applyProgress(S.dispMin, S.glowFrom);
      qualityCtrl.requestRender(2800);
    },
  };

  const bridge = createWorldBridge(runtime);
  window.TrackMeWorld = bridge;
  window.__TrackMeWorldDebug = {
    getRenderInfo: () => ({
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      tier: qualityCtrl.getTier(),
      paused: qualityCtrl.isPaused(),
      contextLost: qualityCtrl.isContextLost(),
    }),
    getCameraState: () => {
      const st = cameraSystem.getState();
      return {
        preset: st.preset,
        follow: st.follow,
        yaw: st.yaw,
        pitch: st.pitch,
        dist: st.dist,
        target: [st.target.x, st.target.y, st.target.z],
        position: [st.position.x, st.position.y, st.position.z],
      };
    },
    triggerLaunch: () => {
      landmarksSystem.triggerLaunch();
      qualityCtrl.requestRender(3000);
    },
    setWeather: (wx) => {
      S.weather = wx;
      applySeasonAndTime();
      qualityCtrl.requestRender(S.reduceMotion ? 0 : 1200);
    },
    renderNow: () => qualityCtrl.renderImmediately(),
  };

  // Wait strictly for host TrackMeWorld.init(...) before rendering or emitting `ready` (§3),
  // allowing standalone browser preview only with #demo or ?autostart=1.
  const hash = typeof window !== 'undefined' ? window.location.hash : '';
  const search = typeof window !== 'undefined' ? window.location.search : '';
  if (hash === '#demo' || /(?:^\?|&)autostart=1(?:&|$)/.test(search)) {
    bridge.init({ quality: 'auto', reduceMotion: false, lang: 'en', strings: {} });
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootWorld, { once: true });
  } else {
    bootWorld();
  }
}
