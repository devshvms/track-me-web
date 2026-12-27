// Pure progress, level, cairn, and checkpoint-crossing calculations driven by checkpoints.json.

function cleanNum(n) {
  return Math.round(n * 1e6) / 1e6;
}

export function evaluateProgress(data, minutes) {
  if (!data || !Array.isArray(data.checkpoints) || !Array.isArray(data.levels)) {
    throw new TypeError('Invalid checkpoints data');
  }
  const m = typeof minutes === 'number' && Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
  const cps = data.checkpoints;
  const done = cps.filter((c) => c.minutes <= m);
  const nextCp = cps.find((c) => c.minutes > m) || null;
  const prevCp = done.length > 0 ? done[done.length - 1] : null;

  let currentLevel = data.levels[0];
  for (const lvl of data.levels) {
    if (m >= lvl.minMinutes) currentLevel = lvl;
  }

  let nextCairnAt = null;
  let minutesToCairn = null;
  const cairnCfg = data.cairns || { everyMinutes: 60, onlyOnSegmentsLongerThan: 180 };
  if (prevCp && nextCp && nextCp.minutes - prevCp.minutes > cairnCfg.onlyOnSegmentsLongerThan) {
    const step = cairnCfg.everyMinutes;
    const candidate = prevCp.minutes + (Math.floor((m - prevCp.minutes) / step) + 1) * step;
    if (candidate < nextCp.minutes) {
      nextCairnAt = cleanNum(candidate);
      minutesToCairn = cleanNum(candidate - m);
    }
  }

  const unlockMins = data.launchStation ? data.launchStation.unlocksAtMinutes : 9000;

  return {
    minutes: m,
    checkpointsDone: done.length,
    of: cps.length,
    lastDone: prevCp ? prevCp.id : null,
    next: nextCp ? nextCp.id : null,
    minutesToNext: nextCp ? cleanNum(nextCp.minutes - m) : null,
    level: currentLevel.level,
    region: currentLevel.region,
    nextCairnAt,
    minutesToCairn,
    launchReady: m >= unlockMins,
  };
}

export function computeCrossings(data, fromMinutes, toMinutes) {
  if (!data || !Array.isArray(data.checkpoints)) {
    throw new TypeError('Invalid checkpoints data');
  }
  const a = Math.max(0, fromMinutes);
  const b = Math.max(0, toMinutes);
  if (b <= a) return [];
  return data.checkpoints
    .filter((c) => c.minutes > a && c.minutes <= b)
    .map((c) => c.id);
}

export function computeCairnMinutes(data) {
  if (!data || !Array.isArray(data.checkpoints)) return [];
  const cps = data.checkpoints;
  const cairnCfg = data.cairns || { everyMinutes: 60, onlyOnSegmentsLongerThan: 180 };
  const out = [];
  for (let i = 0; i < cps.length - 1; i++) {
    const a = cps[i].minutes;
    const b = cps[i + 1].minutes;
    if (b - a > cairnCfg.onlyOnSegmentsLongerThan) {
      for (let m = a + cairnCfg.everyMinutes; m < b; m += cairnCfg.everyMinutes) {
        out.push(m);
      }
    }
  }
  return out;
}
