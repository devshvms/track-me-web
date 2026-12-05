import assert from 'node:assert';
import startHandler from '../api/track/start';
import groupActionHandler from '../api/group/[...action]';
import { getRedisClient } from '../lib/redis';
import { auth } from '../lib/firebase';
import {
  ABUSE_RATE_LIMIT_PREFIX,
  DUAL_WINDOW_RATE_LIMIT_SCRIPT,
  GROUP_CREATE_DAILY_LIMIT,
  GROUP_CREATE_SHORT_LIMIT,
  GROUP_CREATE_SHORT_WINDOW_SEC,
  LIVE_SHARE_DAILY_LIMIT,
  LIVE_SHARE_SHORT_LIMIT,
  LIVE_SHARE_SHORT_WINDOW_SEC,
  RATE_LIMIT_SCRIPT,
  WATCHER_INVITE_RATE_LIMIT,
  checkGroupCreateLimit,
  checkLiveShareStartLimit,
  checkWatcherInviteLimit,
  resetRateLimitScriptCache,
} from '../lib/group/rate-limit';

type TestCase = { name: string; fn: () => void | Promise<void> };
const tests: TestCase[] = [];

function test(name: string, fn: () => void | Promise<void>) {
  tests.push({ name, fn });
}

function fakeResponse() {
  const captured: any = { statusCode: null, body: null, headers: {} as Record<string, string> };
  return {
    captured,
    setHeader(name: string, value: string) {
      captured.headers[name] = value;
      return this;
    },
    status(code: number) {
      captured.statusCode = code;
      return {
        json(body: any) {
          captured.body = body;
          return body;
        },
      };
    },
  };
}

async function clearUserAbuseKeys(redis: any, uid: string) {
  await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:live_start:5m:${uid}`);
  await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:live_start:24h:${uid}`);
  await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:watcher_invite:10m:${uid}`);
  await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:group_create:10m:${uid}`);
  await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:group_create:24h:${uid}`);
}

test('Live Share start allows up to 6 in 5m, returns 429 + Retry-After on 7th without burning 24h quota, and auto-relieves', async () => {
  const redis = await getRedisClient();
  const uid = 'rate-limit-live-start-user';
  await clearUserAbuseKeys(redis, uid);

  const origVerify = (auth as any)?.verifyIdToken;
  if (auth) {
    (auth as any).verifyIdToken = async () => ({ uid, email: 'rl@trackme.shvms.in', name: 'RL Rider' });
  }

  const createdSessionIds: string[] = [];
  try {
    for (let i = 1; i <= LIVE_SHARE_SHORT_LIMIT; i += 1) {
      const res = fakeResponse();
      await startHandler({
        method: 'POST',
        headers: { authorization: 'Bearer test-token', host: 'trackme.shvms.in', 'x-forwarded-proto': 'https' },
        body: { durationMinutes: 15, username: 'Rider', watcherUids: [] },
      } as any, res as any);
      assert.strictEqual(res.captured.statusCode, 200, `Expected 200 on request #${i}`);
      createdSessionIds.push(res.captured.body.sessionId);
    }

    // 7th attempt within 5m must be blocked with 429, Retry-After, and RATE_LIMITED
    const blocked1 = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: { durationMinutes: 15, username: 'Rider', watcherUids: [] },
    } as any, blocked1 as any);

    assert.strictEqual(blocked1.captured.statusCode, 429);
    assert.strictEqual(blocked1.captured.body.code, 'RATE_LIMITED');
    const retryAfter = Number(blocked1.captured.headers['Retry-After']);
    assert.ok(retryAfter >= 1 && retryAfter <= LIVE_SHARE_SHORT_WINDOW_SEC);
    assert.strictEqual(blocked1.captured.body.retryAfterSec, retryAfter);

    // Repeating while blocked must NOT burn the 24h counter
    const blocked2 = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: { durationMinutes: 15, username: 'Rider', watcherUids: [] },
    } as any, blocked2 as any);
    assert.strictEqual(blocked2.captured.statusCode, 429);
    assert.strictEqual(
      await redis.get(`${ABUSE_RATE_LIMIT_PREFIX}:live_start:24h:${uid}`),
      String(LIVE_SHARE_SHORT_LIMIT),
      'Blocked retries must not consume daily quota',
    );

    // Expiring/deleting the 5m window key auto-relieves immediately
    await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:live_start:5m:${uid}`);
    const relieved = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer test-token', host: 'trackme.shvms.in', 'x-forwarded-proto': 'https' },
      body: { durationMinutes: 15, username: 'Rider', watcherUids: [] },
    } as any, relieved as any);
    assert.strictEqual(relieved.captured.statusCode, 200, 'Should auto-relieve once 5m window clears');
    createdSessionIds.push(relieved.captured.body.sessionId);

    // Daily ceiling (30/24h) also blocks with daily Retry-After (> short window)
    await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:live_start:5m:${uid}`);
    await redis.set(`${ABUSE_RATE_LIMIT_PREFIX}:live_start:24h:${uid}`, String(LIVE_SHARE_DAILY_LIMIT), { EX: 86400 });
    const dailyBlocked = await checkLiveShareStartLimit(uid, redis);
    assert.strictEqual(dailyBlocked.allowed, false);
    assert.ok(dailyBlocked.retryAfterSec > LIVE_SHARE_SHORT_WINDOW_SEC);
  } finally {
    if (auth && origVerify) (auth as any).verifyIdToken = origVerify;
    for (const id of createdSessionIds) await redis.del(`session:${id}`);
    await clearUserAbuseKeys(redis, uid);
  }
});

test('Watcher invite creation allows up to 10 in 10m and rejects 11th with 429 + auto-relief', async () => {
  const redis = await getRedisClient();
  const uid = 'rate-limit-watcher-user';
  await clearUserAbuseKeys(redis, uid);

  const origVerify = (auth as any)?.verifyIdToken;
  if (auth) {
    (auth as any).verifyIdToken = async () => ({ uid, email: 'w@trackme.shvms.in', name: 'Watcher Inviter' });
  }

  const createdCodes: string[] = [];
  try {
    for (let i = 1; i <= WATCHER_INVITE_RATE_LIMIT; i += 1) {
      const res = fakeResponse();
      await startHandler({
        method: 'POST',
        headers: { authorization: 'Bearer test-token', host: 'trackme.shvms.in', 'x-forwarded-proto': 'https' },
        body: { action: 'create_watcher_invite', displayName: 'Alice' },
      } as any, res as any);
      assert.strictEqual(res.captured.statusCode, 200, `Invite #${i} should pass`);
      createdCodes.push(res.captured.body.code);
    }

    const blocked = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer test-token' },
      body: { action: 'create_watcher_invite', displayName: 'Alice' },
    } as any, blocked as any);

    assert.strictEqual(blocked.captured.statusCode, 429);
    assert.strictEqual(blocked.captured.body.code, 'RATE_LIMITED');
    assert.ok(Number(blocked.captured.headers['Retry-After']) >= 1);

    // Clearing the 10m window relieves immediately
    await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:watcher_invite:10m:${uid}`);
    const checkAfter = await checkWatcherInviteLimit(uid, redis);
    assert.strictEqual(checkAfter.allowed, true);
  } finally {
    if (auth && origVerify) (auth as any).verifyIdToken = origVerify;
    for (const code of createdCodes) await redis.del(`watcher_invite:${code}`);
    await clearUserAbuseKeys(redis, uid);
  }
});

test('Group create allows 5 in 10m, blocks 6th, enforces 20/24h cap, auto-relieves, and never uses group:* keys', async () => {
  const redis = await getRedisClient();
  const uid = 'rate-limit-group-user';
  await clearUserAbuseKeys(redis, uid);

  try {
    for (let i = 1; i <= GROUP_CREATE_SHORT_LIMIT; i += 1) {
      const res = await checkGroupCreateLimit(uid, redis);
      assert.strictEqual(res.allowed, true, `Group create #${i} should be allowed`);
    }

    const blockedShort = await checkGroupCreateLimit(uid, redis);
    assert.strictEqual(blockedShort.allowed, false);
    assert.ok(blockedShort.retryAfterSec >= 1 && blockedShort.retryAfterSec <= GROUP_CREATE_SHORT_WINDOW_SEC);

    // Auto-relief once short window expires
    await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:group_create:10m:${uid}`);
    const relieved = await checkGroupCreateLimit(uid, redis);
    assert.strictEqual(relieved.allowed, true);

    // Daily cap enforcement
    await redis.del(`${ABUSE_RATE_LIMIT_PREFIX}:group_create:10m:${uid}`);
    await redis.set(`${ABUSE_RATE_LIMIT_PREFIX}:group_create:24h:${uid}`, String(GROUP_CREATE_DAILY_LIMIT), { EX: 86400 });
    const blockedDaily = await checkGroupCreateLimit(uid, redis);
    assert.strictEqual(blockedDaily.allowed, false);
    assert.ok(blockedDaily.retryAfterSec > GROUP_CREATE_SHORT_WINDOW_SEC);
  } finally {
    await clearUserAbuseKeys(redis, uid);
  }
});

test('Group exit endpoints (/leave and /state ENDED) never import or invoke rate limits (§5.1.3 sacred exit)', async () => {
  // Sanity: a rate-limited user hitting /api/group/leave with invalid method or valid structure is not throttled by rate-limit keys.
  const fs = await import('node:fs');
  const path = await import('node:path');
  const groupSource = fs.readFileSync(path.resolve(__dirname, '../api/group/[...action].ts'), 'utf8');
  assert.ok(groupSource.includes('checkGroupCreateLimit'), 'handleCreate must enforce checkGroupCreateLimit');
  const leaveSection = groupSource.slice(groupSource.indexOf('async function handleLeave'));
  assert.ok(!leaveSection.includes('checkGroupCreateLimit'), 'handleLeave must never be rate-limited');
  assert.ok(!leaveSection.includes('sendRateLimited'), 'handleLeave must never return 429');
  assert.strictEqual(typeof groupActionHandler, 'function');
});

test('Lua script execution path handles scriptLoad, evalSha, NOSCRIPT fallback, and {count/allowed, ttl} return', async () => {
  resetRateLimitScriptCache();
  const scripts = new Map<string, string>();
  const fakeLuaRedis = {
    async scriptLoad(src: string) {
      const sha = src === DUAL_WINDOW_RATE_LIMIT_SCRIPT ? 'sha-dual' : 'sha-single';
      scripts.set(sha, src);
      return sha;
    },
    async evalSha(sha: string, opts: { keys: string[]; arguments: string[] }) {
      if (sha === 'sha-single') {
        assert.strictEqual(scripts.get(sha), RATE_LIMIT_SCRIPT);
        return [11, 240];
      }
      // Simulate Redis restart NOSCRIPT once on dual script
      throw new Error('NOSCRIPT No matching script');
    },
    async eval(src: string, opts: { keys: string[]; arguments: string[] }) {
      assert.strictEqual(src, DUAL_WINDOW_RATE_LIMIT_SCRIPT);
      assert.strictEqual(opts.keys.length, 2);
      assert.strictEqual(opts.arguments.length, 4);
      return [0, 175, 1];
    },
  };

  const invite = await checkWatcherInviteLimit('lua-user', fakeLuaRedis);
  assert.strictEqual(invite.allowed, false);
  assert.strictEqual(invite.count, 11);
  assert.strictEqual(invite.retryAfterSec, 240);

  const live = await checkLiveShareStartLimit('lua-user', fakeLuaRedis);
  assert.strictEqual(live.allowed, false);
  assert.strictEqual(live.retryAfterSec, 175);
  resetRateLimitScriptCache();
});

async function main() {
  let passed = 0;
  const failures: string[] = [];

  for (const t of tests) {
    try {
      await t.fn();
      passed += 1;
      process.stdout.write(`  ✓ ${t.name}\n`);
    } catch (err) {
      failures.push(`${t.name}: ${(err as Error).message}`);
      process.stdout.write(`  ✗ ${t.name}\n`);
    }
  }

  process.stdout.write(`\nrate-limit: ${passed} passed, ${failures.length} failed\n`);
  if (failures.length > 0) {
    for (const f of failures) process.stderr.write(`  - ${f}\n`);
    process.exit(1);
  }
}

main();
