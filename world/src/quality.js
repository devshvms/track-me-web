// Quality management, 30 fps render-on-demand scheduler, idle/pause gating, and context-loss restore.

const TARGET_FPS = 30;
const MIN_FRAME_MS = 1000 / TARGET_FPS;
const STEP_DOWN_FPS_THRESHOLD = 26;

export function createQualityController({
  renderer,
  scene,
  camera,
  sun,
  canvas,
  terrainSystem,
  isTouch,
  onTierChanged,
  onContextLost,
  onContextRestored,
  renderFrame,
  hasActiveMotion,
  canRender = () => true,
}) {
  let qualityMode = 'auto';
  let currentTier = isTouch ? 'medium' : 'high';
  let maxDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  let reduceMotion = false;
  let paused = false;
  let contextIsLost = false;

  let rafId = null;
  let lastRenderAt = 0;
  let activeUntil = 0;

  let fpsWindowStart = 0;
  let fpsFrameCount = 0;
  let lowFpsSeconds = 0;
  let stepDownDone = false;

  function applyTier(tier, reason = null) {
    currentTier = tier;
    const tierCap = tier === 'high' ? 2 : tier === 'medium' ? 1.5 : 1;
    const dpr = Math.min(maxDpr, tierCap);
    renderer.setPixelRatio(dpr);

    const shadows = tier === 'high';
    if (renderer.shadowMap.enabled !== shadows) {
      renderer.shadowMap.enabled = shadows;
      sun.castShadow = shadows;
      scene.traverse((o) => {
        if (o.material) o.material.needsUpdate = true;
      });
    }

    const density = tier === 'low' ? 0.45 : tier === 'medium' ? 0.75 : 1;
    terrainSystem.applyTreeDensity(density);
    resize();

    if (reason) {
      onTierChanged?.({ tier: currentTier, fpsMedian: 0, reason });
    }
  }

  function resize() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width || canvas.clientWidth || 390));
    const h = Math.max(1, Math.round(rect.height || canvas.clientHeight || 844));
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.fov = camera.aspect < 0.8 ? 58 : 42;
    camera.updateProjectionMatrix();
  }

  function setOptions({ dpr, quality, reduceMotion: rm }) {
    if (typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0) {
      maxDpr = dpr;
    }
    if (typeof rm === 'boolean') {
      reduceMotion = rm;
    }
    if (quality) {
      qualityMode = quality;
      const targetTier = quality === 'auto' ? (isTouch ? 'medium' : 'high') : quality;
      applyTier(targetTier, null);
    } else {
      applyTier(currentTier, null);
    }
  }

  function shouldContinueLoop(now) {
    if (paused || contextIsLost) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    if (hasActiveMotion?.()) return true;
    if (!reduceMotion && now < activeUntil) return true;
    return false;
  }

  function tick(now) {
    rafId = null;
    if (paused || contextIsLost || !canRender()) return;
    if (typeof document !== 'undefined' && document.hidden) return;

    const elapsed = now - lastRenderAt;
    if (elapsed >= MIN_FRAME_MS - 1 || lastRenderAt === 0) {
      const dt = lastRenderAt === 0 ? 1 / 30 : Math.min(0.05, elapsed / 1000);
      lastRenderAt = now;
      renderFrame(dt);

      // Auto quality step-down after 3 s below 30 fps (using 26 fps threshold so 30 fps cap doesn't false-trigger)
      if (!fpsWindowStart) fpsWindowStart = now;
      fpsFrameCount++;
      const winMs = now - fpsWindowStart;
      if (winMs >= 1000) {
        const fps = (fpsFrameCount * 1000) / winMs;
        if (qualityMode === 'auto' && !stepDownDone && currentTier !== 'low') {
          if (fps < STEP_DOWN_FPS_THRESHOLD) {
            lowFpsSeconds++;
            if (lowFpsSeconds >= 3) {
              const nextTier = currentTier === 'high' ? 'medium' : 'low';
              applyTier(nextTier, null);
              onTierChanged?.({ tier: nextTier, fpsMedian: +fps.toFixed(1), reason: 'low_fps' });
              lowFpsSeconds = 0;
              if (nextTier === 'low') stepDownDone = true;
            }
          } else {
            lowFpsSeconds = 0;
          }
        }
        fpsWindowStart = now;
        fpsFrameCount = 0;
      }
    }

    if (shouldContinueLoop(now)) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function requestRender(activeMs = 0) {
    if (paused || contextIsLost || !canRender()) return;
    const now = performance.now();
    if (!reduceMotion && activeMs > 0) {
      activeUntil = Math.max(activeUntil, now + activeMs);
    }
    if (rafId == null) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function renderImmediately() {
    if (paused || contextIsLost || !canRender()) return;
    lastRenderAt = performance.now();
    renderFrame(0);
  }

  function pause() {
    paused = true;
    activeUntil = 0;
    if (rafId != null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  function resume() {
    paused = false;
    lastRenderAt = 0;
    fpsWindowStart = 0;
    fpsFrameCount = 0;
    requestRender(reduceMotion ? 0 : 1200);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (rafId != null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else if (!paused) {
        requestRender(reduceMotion ? 0 : 1200);
      }
    });
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('resize', () => {
      resize();
      requestRender(0);
    });
  }

  if (canvas) {
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      contextIsLost = true;
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      onContextLost?.();
    });
    canvas.addEventListener('webglcontextrestored', () => {
      contextIsLost = false;
      applyTier(currentTier, null);
      onContextRestored?.();
      requestRender(reduceMotion ? 0 : 1200);
    });
  }

  return {
    setOptions,
    resize,
    requestRender,
    renderImmediately,
    pause,
    resume,
    getTier: () => currentTier,
    isPaused: () => paused,
    isContextLost: () => contextIsLost,
  };
}
