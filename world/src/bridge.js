// SCOPE_1.9.8 §4 Host <-> World Bridge + Argument Validation
// Note: to skip an in-flight replayTrip({ fromMinutes, toMinutes }), hosts call
// TrackMeWorld.setProgress({ minutes: toMinutes }), which cancels the animation and emits `crossed`.

export const VALID_QUALITIES = new Set(['auto', 'low', 'medium', 'high']);
export const VALID_PRESETS = new Set(['home', 'bird', 'world', 'summit']);

export function validateInitArgs(args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('init(args) expects an options object');
  }
  if (args.dpr !== undefined && (typeof args.dpr !== 'number' || !Number.isFinite(args.dpr) || args.dpr <= 0)) {
    throw new RangeError('init.dpr must be a positive finite number');
  }
  if (args.quality !== undefined && !VALID_QUALITIES.has(args.quality)) {
    throw new RangeError(`init.quality must be one of auto|low|medium|high, got ${args.quality}`);
  }
  if (args.reduceMotion !== undefined && typeof args.reduceMotion !== 'boolean') {
    throw new TypeError('init.reduceMotion must be a boolean');
  }
  if (args.lang !== undefined && (typeof args.lang !== 'string' || !args.lang.trim())) {
    throw new TypeError('init.lang must be a non-empty string');
  }
  if (args.strings !== undefined && (args.strings === null || typeof args.strings !== 'object' || Array.isArray(args.strings))) {
    throw new TypeError('init.strings must be an object');
  }
  if (args.data !== undefined) {
    if (!args.data || typeof args.data !== 'object' || !Array.isArray(args.data.checkpoints)) {
      throw new TypeError('init.data must contain checkpoints array');
    }
  }
  return {
    dpr: args.dpr,
    quality: args.quality ?? 'auto',
    reduceMotion: Boolean(args.reduceMotion),
    lang: args.lang ?? 'en',
    strings: args.strings ?? {},
    data: args.data,
  };
}

export function validateProgressArgs(args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('setProgress(args) expects an object');
  }
  if (typeof args.minutes !== 'number' || !Number.isFinite(args.minutes) || args.minutes < 0) {
    throw new RangeError('setProgress.minutes must be a non-negative finite number');
  }
  if (
    args.glowFromMinutes !== undefined &&
    args.glowFromMinutes !== null &&
    (typeof args.glowFromMinutes !== 'number' || !Number.isFinite(args.glowFromMinutes) || args.glowFromMinutes < 0)
  ) {
    throw new RangeError('setProgress.glowFromMinutes must be null/undefined or a non-negative finite number');
  }
  return {
    minutes: args.minutes,
    glowFromMinutes: args.glowFromMinutes ?? null,
  };
}

export function validateSeasonArgs(args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('setSeason(args) expects an object');
  }
  if (typeof args.country !== 'string' || !/^[A-Za-z]{2}$/.test(args.country.trim())) {
    throw new RangeError('setSeason.country must be a 2-letter ISO country code');
  }
  if (typeof args.month !== 'number' || !Number.isInteger(args.month) || args.month < 0 || args.month > 11) {
    throw new RangeError('setSeason.month must be an integer 0..11');
  }
  return {
    country: args.country.trim().toUpperCase(),
    month: args.month,
    weather: typeof args.weather === 'string' ? args.weather : 'auto',
  };
}

export function validateTimeArgs(args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('setTime(args) expects an object');
  }
  if (typeof args.hour !== 'number' || !Number.isFinite(args.hour) || args.hour < 0 || args.hour > 24) {
    throw new RangeError('setTime.hour must be a finite number in 0..24');
  }
  return { hour: args.hour };
}

export function validatePeersArgs(peers) {
  if (!Array.isArray(peers)) {
    throw new TypeError('setPeers(peers) expects an array');
  }
  for (const p of peers) {
    if (!p || typeof p !== 'object') throw new TypeError('Each peer must be an object');
    if (typeof p.minutes !== 'number' || !Number.isFinite(p.minutes) || p.minutes < 0) {
      throw new RangeError('peer.minutes must be a non-negative finite number');
    }
  }
  return peers;
}

export function validateCameraArgs(args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('camera(args) expects an object');
  }
  if (!VALID_PRESETS.has(args.preset)) {
    throw new RangeError(`camera.preset must be one of home|bird|world|summit, got ${args.preset}`);
  }
  return { preset: args.preset };
}

export function validateSnapshotArgs(args = {}) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('snapshot(args) expects an object');
  }
  if (args.w !== undefined && (!Number.isInteger(args.w) || args.w <= 0 || args.w > 4096)) {
    throw new RangeError('snapshot.w must be an integer in 1..4096');
  }
  if (args.h !== undefined && (!Number.isInteger(args.h) || args.h <= 0 || args.h > 4096)) {
    throw new RangeError('snapshot.h must be an integer in 1..4096');
  }
  let checkpoint;
  if (args.checkpoint !== undefined && args.checkpoint !== null) {
    if (typeof args.checkpoint === 'string') {
      const trimmed = args.checkpoint.trim();
      if (!trimmed) {
        throw new RangeError('snapshot.checkpoint string must be non-empty');
      }
      checkpoint = trimmed;
    } else if (typeof args.checkpoint === 'number') {
      if (!Number.isInteger(args.checkpoint) || args.checkpoint < 0) {
        throw new RangeError('snapshot.checkpoint index must be a non-negative integer');
      }
      checkpoint = args.checkpoint;
    } else {
      throw new TypeError('snapshot.checkpoint must be a checkpoint id string or non-negative integer index');
    }
  }
  return { w: args.w, h: args.h, checkpoint };
}

export function validateReplayArgs(args) {
  if (args == null || typeof args !== 'object' || Array.isArray(args)) {
    throw new TypeError('replayTrip(args) expects an object');
  }
  if (typeof args.fromMinutes !== 'number' || !Number.isFinite(args.fromMinutes) || args.fromMinutes < 0) {
    throw new RangeError('replayTrip.fromMinutes must be a non-negative finite number');
  }
  if (typeof args.toMinutes !== 'number' || !Number.isFinite(args.toMinutes) || args.toMinutes < args.fromMinutes) {
    throw new RangeError('replayTrip.toMinutes must be >= fromMinutes');
  }
  return { fromMinutes: args.fromMinutes, toMinutes: args.toMinutes };
}

export function postHostMessage(payload) {
  const json = JSON.stringify(payload);
  if (typeof window !== 'undefined' && window.TrackMeHost && typeof window.TrackMeHost.postMessage === 'function') {
    window.TrackMeHost.postMessage(json);
  }
  return json;
}

export function createWorldBridge(runtime) {
  let initialized = false;

  const api = {
    init(args = {}) {
      const opts = validateInitArgs(args);
      if (initialized) {
        runtime.updateInit(opts);
        return;
      }
      initialized = true;
      runtime.init(opts);
    },
    setProgress(args) {
      const parsed = validateProgressArgs(args);
      runtime.setProgress(parsed);
    },
    setSeason(args) {
      const parsed = validateSeasonArgs(args);
      runtime.setSeason(parsed);
    },
    setTime(args) {
      const parsed = validateTimeArgs(args);
      runtime.setTime(parsed);
    },
    setPeers(peers) {
      const parsed = validatePeersArgs(peers);
      runtime.setPeers(parsed);
    },
    camera(args) {
      const parsed = validateCameraArgs(args);
      runtime.camera(parsed);
    },
    pause() {
      runtime.pause();
    },
    resume() {
      runtime.resume();
    },
    async snapshot(args = {}) {
      const parsed = validateSnapshotArgs(args);
      return runtime.snapshot(parsed);
    },
    replayTrip(args) {
      const parsed = validateReplayArgs(args);
      runtime.replayTrip(parsed);
    },
  };

  return api;
}
