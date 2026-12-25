import * as THREE from 'three';
import { H, clamp, lerp } from './math.js';

const MAX_HOME_YAW = (70 * Math.PI) / 180;

export const CAMERA_PRESETS = {
  home: { pitch: 0.145, dist: 550, yaw: 0, follow: true },
  bird: { pitch: 1.36, dist: 620, yaw: 0, follow: true },
  world: { pitch: 0.5, dist: 2450, yaw: 0, follow: false, t: [60, 120, -640] },
  summit: { pitch: 0.3, dist: 470, yaw: -0.55, follow: false, t: [70, 0, -1580] },
};

export function createCameraSystem(canvas, camera, trailSystem, progressFn, callbacks = {}) {
  const { alongForMinutes, cpAlong, pointAt } = trailSystem;
  const cam = {
    preset: 'home',
    target: new THREE.Vector3(),
    yaw: 0,
    pitch: 0.145,
    dist: 550,
    ty: 0,
    tp: 0.145,
    td: 550,
    tt: new THREE.Vector3(),
    follow: true,
    user: false,
  };

  let reduceMotion = false;
  let dragging = false;

  function setReduceMotion(rm) {
    reduceMotion = Boolean(rm);
  }

  function setPreset(name, instant = false) {
    const P = CAMERA_PRESETS[name];
    if (!P) throw new RangeError(`Unknown camera preset: ${name}`);
    cam.preset = name;
    cam.user = false;
    cam.tp = P.pitch;
    cam.td = P.dist;
    cam.ty = P.yaw;
    cam.follow = P.follow;
    if (P.t) {
      cam.tt.set(P.t[0], P.t[1] || H(P.t[0], P.t[2]), P.t[2]);
      if (name === 'summit') cam.tt.y = H(P.t[0], P.t[2]) + 20;
    }
    if (instant || reduceMotion) {
      cam.pitch = cam.tp;
      cam.dist = cam.td;
      cam.yaw = cam.ty;
      if (!cam.follow) cam.target.copy(cam.tt);
      const currentProg = progressFn();
      update(1, typeof currentProg === 'number' ? currentProg : (currentProg?.minutes ?? 0));
    }
    callbacks.onActivity?.(1500);
  }

  function update(dt, dispMin) {
    const k = reduceMotion ? 1 : 1 - Math.exp(-dt * 5);
    if (cam.follow) {
      const al = alongForMinutes(dispMin);
      const p = pointAt(al);
      const prog = progressFn(dispMin);
      const nextIndex = prog && prog.nextIndex >= 0 ? prog.nextIndex : -1;
      const na = nextIndex >= 0 ? cpAlong[nextIndex] : al;
      const a = pointAt(Math.min(na, al + 260));
      if (cam.preset === 'home' && !cam.user) {
        const dx = a.x - p.x;
        const dz = a.z - p.z;
        if (dx * dx + dz * dz > 100) {
          cam.ty = clamp(Math.atan2(-dx, -dz), -MAX_HOME_YAW, MAX_HOME_YAW);
        }
      }
      // Update yaw before computing follow-target offset so instant/reduceMotion frames use the aligned view vector
      cam.yaw = lerp(cam.yaw, cam.ty, k);
      const isHome = cam.preset === 'home' && !cam.user && cam.tp <= 1;
      const f = cam.tp > 1 ? 0.15 : 0.3;
      const fx = Math.sin(cam.yaw);
      const fz = Math.cos(cam.yaw);
      const ah = cam.tp > 1 ? 0 : isHome ? -34 : 40;
      const ty = isHome ? lerp(p.y, a.y, 0.25) : p.y;
      cam.tt.set(lerp(p.x, a.x, f) - fx * ah, ty, lerp(p.z, a.z, f) - fz * ah);
    } else {
      cam.yaw = lerp(cam.yaw, cam.ty, k);
    }

    cam.target.lerp(cam.tt, k);
    cam.pitch = lerp(cam.pitch, cam.tp, k);
    cam.dist = lerp(cam.dist, cam.td, k);

    const cp = Math.cos(cam.pitch);
    camera.position.set(
      cam.target.x + Math.sin(cam.yaw) * cp * cam.dist,
      cam.target.y + Math.sin(cam.pitch) * cam.dist,
      cam.target.z + Math.cos(cam.yaw) * cp * cam.dist
    );
    const gh = H(camera.position.x, camera.position.z) + 14;
    if (camera.position.y < gh) camera.position.y = gh;
    const lookY = cam.preset === 'home' && !cam.user && cam.tp <= 1 ? -7 : 6;
    camera.lookAt(cam.target.x, cam.target.y + lookY, cam.target.z);
  }

  function isSettled() {
    if (dragging) return false;
    return (
      Math.abs(cam.yaw - cam.ty) < 0.002 &&
      Math.abs(cam.pitch - cam.tp) < 0.002 &&
      Math.abs(cam.dist - cam.td) < 0.5 &&
      cam.target.distanceTo(cam.tt) < 0.25
    );
  }

  // Pointer & wheel interaction
  if (canvas) {
    const ptrs = new Map();
    let pinch = 0;
    let lastTap = 0;
    let downInfo = null;

    canvas.addEventListener('pointerdown', (e) => {
      canvas.setPointerCapture?.(e.pointerId);
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      dragging = true;
      const now = performance.now();
      if (ptrs.size === 1) {
        downInfo = { x: e.clientX, y: e.clientY, t: now, moved: 0 };
      } else {
        downInfo = null;
      }
      if (now - lastTap < 300) {
        setPreset('home');
        downInfo = null;
      }
      lastTap = now;
      callbacks.onActivity?.(1500);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!ptrs.has(e.pointerId)) return;
      const [px, py] = ptrs.get(e.pointerId);
      const dx = e.clientX - px;
      const dy = e.clientY - py;
      ptrs.set(e.pointerId, [e.clientX, e.clientY]);
      if (downInfo) {
        downInfo.moved += Math.hypot(dx, dy);
      }
      if (ptrs.size === 1) {
        cam.user = true;
        cam.ty -= dx * 0.006;
        cam.tp = clamp(cam.tp + dy * 0.005, 0.14, 1.5);
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch && d > 0) cam.td = clamp((cam.td * pinch) / d, 45, 3200);
        pinch = d;
      }
      callbacks.onActivity?.(1500);
    });

    const onUp = (e) => {
      if (downInfo && ptrs.size === 1 && downInfo.moved < 8 && performance.now() - downInfo.t < 320) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          callbacks.onTap?.(
            (e.clientX - rect.left) / rect.width,
            (e.clientY - rect.top) / rect.height
          );
        }
      }
      downInfo = null;
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = 0;
      if (ptrs.size === 0) dragging = false;
      callbacks.onActivity?.(1000);
    };
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);

    canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        cam.td = clamp(cam.td * Math.exp(e.deltaY * 0.0012), 45, 3200);
        callbacks.onActivity?.(1200);
      },
      { passive: false }
    );
  }

  return {
    cam,
    setPreset,
    setReduceMotion,
    update,
    isSettled,
    isDragging: () => dragging,
  };
}
