import * as THREE from 'three';
import { lerp, mulberry } from './math.js';
import { getGlowTexture, getStreakTexture } from './textures.js';

const WXN = 2600;

export function createWeatherSystem(scene) {
  const g = new THREE.BufferGeometry();
  const p = new Float32Array(WXN * 3);
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  const mat = new THREE.PointsMaterial({
    size: 2,
    map: getGlowTexture(),
    transparent: true,
    depthWrite: false,
    fog: true,
  });
  const wx = new THREE.Points(g, mat);
  wx.frustumCulled = false;
  wx.visible = false;
  scene.add(wx);

  let wxKind = null;
  let reduceMotion = false;

  function applyVisibility() {
    wx.visible = Boolean(wxKind) && !reduceMotion;
  }

  function setWeather(kind) {
    wxKind = kind || null;
    applyVisibility();
    if (!wxKind) return;
    const arr = wx.geometry.attributes.position.array;
    const r = mulberry(5);
    for (let i = 0; i < WXN; i++) {
      arr[i * 3] = lerp(-450, 450, r());
      arr[i * 3 + 1] = r() * 360;
      arr[i * 3 + 2] = lerp(-450, 450, r());
    }
    const cfg = {
      snow: ['#ffffff', 4.2, 0.95],
      rain: ['#d2deea', 9, 0.85],
      dust: ['#e8c890', 3, 0.5],
      petals: ['#f6b3cd', 3.4, 0.95],
      leaves: ['#d98a2b', 3.6, 0.95],
    }[wxKind];
    if (cfg) {
      mat.color.set(cfg[0]);
      mat.size = cfg[1];
      mat.opacity = cfg[2];
      mat.map = wxKind === 'rain' ? getStreakTexture() : getGlowTexture();
      mat.needsUpdate = true;
    }
    wx.geometry.attributes.position.needsUpdate = true;
  }

  function setReduceMotion(rm) {
    reduceMotion = Boolean(rm);
    applyVisibility();
  }

  function update(t, dt, camTarget, wind) {
    if (!wx.visible || !wxKind) return;
    wx.position.copy(camTarget);
    const arr = wx.geometry.attributes.position.array;
    const vy = { snow: -14, rain: -190, dust: -1.5, petals: -6, leaves: -9 }[wxKind] || -6;
    const vx = (wxKind === 'leaves' ? 60 : wxKind === 'dust' ? 18 : 8) * (0.3 + wind);
    for (let i = 0; i < WXN; i++) {
      const k = i * 3;
      arr[k] += vx * dt + (wxKind === 'snow' || wxKind === 'petals' ? Math.sin(t + i) * dt * 4 : 0);
      arr[k + 1] += vy * dt * (wxKind === 'rain' ? 1 : 0.6 + ((i % 7) / 7));
      if (arr[k + 1] < 0) arr[k + 1] += 360;
      if (arr[k] > 450) arr[k] -= 900;
    }
    wx.geometry.attributes.position.needsUpdate = true;
  }

  return {
    setWeather,
    setReduceMotion,
    update,
    isActive: () => wx.visible,
  };
}
