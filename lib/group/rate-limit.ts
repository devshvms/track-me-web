/**
 * Fixed-window rate limiting for join codes (§5.2) and resource-abuse prevention (TASK-398).
 *
 * The 6-character code is a convenience, never the security boundary — the 128-bit invite token
 * is. But 32^6 is guessable at volume, so the code path is limited to 5 attempts/min/IP, and
 * the code itself is TTL'd to 30 minutes on top of that.
 */

import crypto from 'crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { getRedisClient, getStrictRedisClient } from '../redis';

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export const CODE_LOOKUP_LIMIT = parsePositiveInt(process.env.GROUP_CODE_RATE_LIMIT, 5);
export const CODE_LOOKUP_WINDOW_SEC = 60;

/**
 * Deliberately **not** under `group:` or `session:`.
 *
 * §10's privacy acceptance is verified by inspecting Redis for keys matching `group:*` after a
 * session ends. A rate-limit counter living in that namespace would show up in that check and
 * make a passing system look like a failing one — or worse, train whoever runs the check to
 * ignore hits. `group:*` means group session state and nothing else.
 */
export const RATE_LIMIT_PREFIX = 'rl:gride';
export const ABUSE_RATE_LIMIT_PREFIX = 'rl:abuse';

/**
 * INCR then EXPIRE is the classic broken counter: if the process dies between them the key
 * never expires and that client is limited forever. One script, one round trip, self-healing TTL.
 * Returns `{ count, ttlSec }`.
 */
export const RATE_LIMIT_SCRIPT = `
local window = tonumber(ARGV[1])
local n = redis.call('INCR', KEYS[1])
if n == 1 then
  redis.call('EXPIRE', KEYS[1], window)
  return {n, window}
end
local t = redis.call('TTL', KEYS[1])
if t < 0 then
  redis.call('EXPIRE', KEYS[1], window)
  t = window
end
return {n, t}
`;

/**
 * Atomic dual-window limiter (e.g., short burst window + 24h daily window) in one Redis round trip.
 * Checks daily quota first, then short quota read-only — rejected retries never burn the other window.
 * Returns `{ allowed (1|0), ttlSec, windowCode (0=ok, 1=short, 2=daily) }`.
 */
export const DUAL_WINDOW_RATE_LIMIT_SCRIPT = `
local shortLimit = tonumber(ARGV[1])
local shortWin = tonumber(ARGV[2])
local dailyLimit = tonumber(ARGV[3])
local dailyWin = tonumber(ARGV[4])

local dailyCount = tonumber(redis.call('GET', KEYS[2]) or '0')
if dailyCount >= dailyLimit then
  local dt = redis.call('TTL', KEYS[2])
  if dt < 0 then
    redis.call('EXPIRE', KEYS[2], dailyWin)
    dt = dailyWin
  end
  return {0, dt, 2}
end

local shortCount = tonumber(redis.call('GET', KEYS[1]) or '0')
if shortCount >= shortLimit then
  local st = redis.call('TTL', KEYS[1])
  if st < 0 then
    redis.call('EXPIRE', KEYS[1], shortWin)
    st = shortWin
  end
  return {0, st, 1}
end

local newShort = redis.call('INCR', KEYS[1])
if newShort == 1 or redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], shortWin)
end
local newDaily = redis.call('INCR', KEYS[2])
if newDaily == 1 or redis.call('TTL', KEYS[2]) < 0 then
  redis.call('EXPIRE', KEYS[2], dailyWin)
end
return {1, 0, 0}
`;

let scriptSha: string | null = null;
let dualScriptSha: string | null = null;

export function resetRateLimitScriptCache(): void {
  scriptSha = null;
  dualScriptSha = null;
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  retryAfterSec: number;
}

/**
 * The caller's IP, hashed and truncated.
 *
 * We are rate limiting, so we need a stable per-client key — but storing raw IPs against a
 * privacy feature is exactly the kind of thing §9's "aggregate counts only" is guarding, and a
 * Redis dump should stay boring. 16 hex characters is ample to separate clients and useless as
 * a record of who tried to join what.
 */
export function clientFingerprint(request: VercelRequest): string {
  const header = request.headers['x-forwarded-for'];
  const raw = Array.isArray(header) ? header[0] : header || '';
  const ip = raw.split(',')[0].trim() || 'unknown';
  return crypto.createHash('sha256').update(ip, 'utf8').digest('hex').slice(0, 16);
}

export async function checkCodeLookupLimit(request: VercelRequest): Promise<RateLimitResult> {
  return check(`${RATE_LIMIT_PREFIX}:code:${clientFingerprint(request)}`, CODE_LOOKUP_LIMIT, CODE_LOOKUP_WINDOW_SEC);
}

/**
 * §5.2's second limb: 20 join attempts per hour per uid. The unauthenticated `resolve?c=` path
 * cannot be keyed on a uid, so this is where the per-account bound lives — even if someone does
 * guess a code, one account cannot walk its way into group after group.
 *
 * Generous enough not to catch the legitimate case it could: a client recovering from repeated
 * crashes re-joins its own group, and §8 requires that never be blocked.
 */
export const JOIN_ATTEMPT_LIMIT = parsePositiveInt(process.env.GROUP_JOIN_RATE_LIMIT, 20);
export const JOIN_ATTEMPT_WINDOW_SEC = 60 * 60;

export async function checkJoinAttemptLimit(uid: string): Promise<RateLimitResult> {
  return check(`${RATE_LIMIT_PREFIX}:join:${uid}`, JOIN_ATTEMPT_LIMIT, JOIN_ATTEMPT_WINDOW_SEC);
}

/**
 * TASK-398: High-ceiling auto-relieving resource limits for free-tier sustainability ($0/mo).
 * Exits (`/api/group/leave`, `/api/group/state` ENDED, `/api/track/[sessionId]/stop`) are NEVER
 * rate-limited per §5.1.3 so no user can ever be stranded sharing location.
 */
export const LIVE_SHARE_SHORT_LIMIT = parsePositiveInt(process.env.LIVE_SHARE_SHORT_RATE_LIMIT, 6);
export const LIVE_SHARE_SHORT_WINDOW_SEC = 5 * 60;
export const LIVE_SHARE_DAILY_LIMIT = parsePositiveInt(process.env.LIVE_SHARE_DAILY_RATE_LIMIT, 30);
export const LIVE_SHARE_DAILY_WINDOW_SEC = 24 * 60 * 60;

export const WATCHER_INVITE_RATE_LIMIT = parsePositiveInt(process.env.WATCHER_INVITE_RATE_LIMIT, 10);
export const WATCHER_INVITE_WINDOW_SEC = 10 * 60;

export const GROUP_CREATE_SHORT_LIMIT = parsePositiveInt(process.env.GROUP_CREATE_SHORT_RATE_LIMIT, 5);
export const GROUP_CREATE_SHORT_WINDOW_SEC = 10 * 60;
export const GROUP_CREATE_DAILY_LIMIT = parsePositiveInt(process.env.GROUP_CREATE_DAILY_RATE_LIMIT, 20);
export const GROUP_CREATE_DAILY_WINDOW_SEC = 24 * 60 * 60;

export async function checkLiveShareStartLimit(uid: string, redisClient?: any): Promise<RateLimitResult> {
  const redis = redisClient ?? await getRedisClient();
  return checkDualWindowWithRedis(
    redis,
    `${ABUSE_RATE_LIMIT_PREFIX}:live_start:5m:${uid}`,
    LIVE_SHARE_SHORT_LIMIT,
    LIVE_SHARE_SHORT_WINDOW_SEC,
    `${ABUSE_RATE_LIMIT_PREFIX}:live_start:24h:${uid}`,
    LIVE_SHARE_DAILY_LIMIT,
    LIVE_SHARE_DAILY_WINDOW_SEC,
  );
}

export async function checkWatcherInviteLimit(uid: string, redisClient?: any): Promise<RateLimitResult> {
  const redis = redisClient ?? await getRedisClient();
  return checkWithRedis(
    redis,
    `${ABUSE_RATE_LIMIT_PREFIX}:watcher_invite:10m:${uid}`,
    WATCHER_INVITE_RATE_LIMIT,
    WATCHER_INVITE_WINDOW_SEC,
  );
}

export async function checkGroupCreateLimit(uid: string, redisClient?: any): Promise<RateLimitResult> {
  const redis = redisClient ?? await getStrictRedisClient();
  return checkDualWindowWithRedis(
    redis,
    `${ABUSE_RATE_LIMIT_PREFIX}:group_create:10m:${uid}`,
    GROUP_CREATE_SHORT_LIMIT,
    GROUP_CREATE_SHORT_WINDOW_SEC,
    `${ABUSE_RATE_LIMIT_PREFIX}:group_create:24h:${uid}`,
    GROUP_CREATE_DAILY_LIMIT,
    GROUP_CREATE_DAILY_WINDOW_SEC,
  );
}

export function sendRateLimited(response: VercelResponse, retryAfterSec: number, error: string) {
  const safeRetryAfter = Math.max(1, Math.ceil(retryAfterSec));
  response.setHeader('Retry-After', String(safeRetryAfter));
  return response.status(429).json({
    error,
    code: 'RATE_LIMITED',
    retryAfterSec: safeRetryAfter,
  });
}

async function check(key: string, limit: number, windowSec: number): Promise<RateLimitResult> {
  const redis = await getStrictRedisClient();
  return checkWithRedis(redis, key, limit, windowSec);
}

/**
 * Normalizes a Redis TTL sample into a retry-after wait (minimum 1s).
 * Redis returns 0 when a key has <1s remaining and negative values (-1/-2) only
 * when missing/unbounded, so 0 must clamp to 1s rather than resetting to fullWindow.
 */
function normalizeRetryAfterTtl(rawTtl: unknown, fallbackWindowSec: number): number {
  const parsed = Number(rawTtl);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return Math.max(1, Math.ceil(fallbackWindowSec));
  }
  return Math.max(1, Math.ceil(parsed));
}

async function runSingleScript(redis: any, key: string, windowSec: number): Promise<[number, number]> {
  const keys = [key];
  const argumentsList = [String(windowSec)];
  let raw: unknown;
  try {
    if (!scriptSha) scriptSha = await redis.scriptLoad(RATE_LIMIT_SCRIPT);
    raw = await redis.evalSha(scriptSha, { keys, arguments: argumentsList });
  } catch (err: any) {
    if (!String(err?.message || err).includes('NOSCRIPT')) throw err;
    scriptSha = null;
    raw = await redis.eval(RATE_LIMIT_SCRIPT, { keys, arguments: argumentsList });
  }
  if (Array.isArray(raw)) {
    return [Number(raw[0]), normalizeRetryAfterTtl(raw[1], windowSec)];
  }
  return [Number(raw), Math.max(1, Math.ceil(windowSec))];
}

async function checkWithRedis(
  redis: any,
  key: string,
  limit: number,
  windowSec: number,
): Promise<RateLimitResult> {
  if (typeof redis?.scriptLoad === 'function' && typeof redis?.evalSha === 'function' && typeof redis?.eval === 'function') {
    const [count, ttl] = await runSingleScript(redis, key, windowSec);
    return { allowed: count <= limit, count, retryAfterSec: ttl };
  }

  // In-memory _mockRedis fallback (no Lua engine)
  const count = Number(await redis.incr(key));
  const rawTtl = typeof redis.ttl === 'function' ? Number(await redis.ttl(key)) : -1;
  if (count === 1 || !Number.isFinite(rawTtl) || rawTtl < 0) {
    await redis.expire(key, windowSec);
    return { allowed: count <= limit, count, retryAfterSec: Math.max(1, Math.ceil(windowSec)) };
  }
  return { allowed: count <= limit, count, retryAfterSec: normalizeRetryAfterTtl(rawTtl, windowSec) };
}

async function ensureTtlSeconds(redis: any, key: string, fallbackSec: number): Promise<number> {
  const rawTtl = typeof redis.ttl === 'function' ? Number(await redis.ttl(key)) : -1;
  if (!Number.isFinite(rawTtl) || rawTtl < 0) {
    await redis.expire(key, fallbackSec);
    return Math.max(1, Math.ceil(fallbackSec));
  }
  return Math.max(1, Math.ceil(rawTtl));
}

async function checkDualWindowWithRedis(
  redis: any,
  shortKey: string,
  shortLimit: number,
  shortWindowSec: number,
  dailyKey: string,
  dailyLimit: number,
  dailyWindowSec: number,
): Promise<RateLimitResult> {
  if (typeof redis?.scriptLoad === 'function' && typeof redis?.evalSha === 'function' && typeof redis?.eval === 'function') {
    const keys = [shortKey, dailyKey];
    const argumentsList = [
      String(shortLimit),
      String(shortWindowSec),
      String(dailyLimit),
      String(dailyWindowSec),
    ];
    let raw: unknown;
    try {
      if (!dualScriptSha) dualScriptSha = await redis.scriptLoad(DUAL_WINDOW_RATE_LIMIT_SCRIPT);
      raw = await redis.evalSha(dualScriptSha, { keys, arguments: argumentsList });
    } catch (err: any) {
      if (!String(err?.message || err).includes('NOSCRIPT')) throw err;
      dualScriptSha = null;
      raw = await redis.eval(DUAL_WINDOW_RATE_LIMIT_SCRIPT, { keys, arguments: argumentsList });
    }
    const tuple = Array.isArray(raw) ? raw : [Number(raw), shortWindowSec, 1];
    const allowed = Number(tuple[0]) === 1;
    const fallbackWindowSec = Number(tuple[2]) === 2 ? dailyWindowSec : shortWindowSec;
    return {
      allowed,
      count: allowed ? 1 : (Number(tuple[2]) === 2 ? dailyLimit : shortLimit),
      retryAfterSec: allowed ? 0 : normalizeRetryAfterTtl(tuple[1], fallbackWindowSec),
    };
  }

  // In-memory _mockRedis fallback (no Lua engine): check daily first, then short, then increment both.
  const dailyCurrent = parseInt((await redis.get(dailyKey)) || '0', 10);
  if (dailyCurrent >= dailyLimit) {
    const retryAfterSec = await ensureTtlSeconds(redis, dailyKey, dailyWindowSec);
    return { allowed: false, count: dailyCurrent, retryAfterSec };
  }

  const shortCurrent = parseInt((await redis.get(shortKey)) || '0', 10);
  if (shortCurrent >= shortLimit) {
    const retryAfterSec = await ensureTtlSeconds(redis, shortKey, shortWindowSec);
    return { allowed: false, count: shortCurrent, retryAfterSec };
  }

  const newShort = Number(await redis.incr(shortKey));
  const shortTtl = typeof redis.ttl === 'function' ? Number(await redis.ttl(shortKey)) : -1;
  if (newShort === 1 || shortTtl < 0) {
    await redis.expire(shortKey, shortWindowSec);
  }

  const newDaily = Number(await redis.incr(dailyKey));
  const dailyTtl = typeof redis.ttl === 'function' ? Number(await redis.ttl(dailyKey)) : -1;
  if (newDaily === 1 || dailyTtl < 0) {
    await redis.expire(dailyKey, dailyWindowSec);
  }

  return { allowed: true, count: newShort, retryAfterSec: 0 };
}
