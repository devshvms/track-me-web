import assert from 'node:assert';
import startHandler from '../api/track/start';
import { getRedisClient } from '../lib/redis';
import { auth } from '../lib/firebase';
import {
  MAX_AUTO_WATCHERS,
  normalizeWatcherUids,
  dispatchTrustedWatcherNotifications,
} from '../lib/track/watchers';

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

// Monkey-patch auth verification for tests
if (auth) {
  (auth as any).verifyIdToken = async (token: string) => {
    if (token === 'valid-test-token') {
      return {
        uid: 'test-user-owner-123',
        email: 'tester@trackme.shvms.in',
        name: 'Test Rider',
      };
    }
    throw new Error('Invalid token');
  };
}

test('normalizeWatcherUids filters invalid, dedupes, removes owner, and caps at MAX_AUTO_WATCHERS', () => {
  const ownerUid = 'user-owner-1';
  const rawList = [
    'user-w1',
    '  user-w2  ',
    'user-w1', // duplicate
    ownerUid, // owner self-notification blocked
    '', // empty
    null,
    123,
    'user-w3',
    'user-w4',
    'user-w5',
    'user-w6', // exceeds max 5
  ];

  const result = normalizeWatcherUids(rawList, ownerUid);
  assert.strictEqual(result.length, MAX_AUTO_WATCHERS);
  assert.deepStrictEqual(result, ['user-w1', 'user-w2', 'user-w3', 'user-w4', 'user-w5']);
});

test('_mockRedis.multi() pipelines arbitrary commands and executes them atomically in mock mode', async () => {
  const redis = await getRedisClient();
  const testKey = 'test:pipe:counter';
  const zsetKey = 'test:pipe:zset';

  await redis.del(testKey);
  await redis.del(zsetKey);

  const multi = redis.multi();
  multi.incr(testKey);
  multi.incr(testKey);
  multi.zAdd(zsetKey, { score: 10, value: 'v1' });
  multi.zAdd(zsetKey, { score: 20, value: 'v2' });
  multi.zRemRangeByScore(zsetKey, 0, 15);
  multi.zCard(zsetKey);
  const results = await multi.exec();

  assert.strictEqual(results.length, 6);
  assert.strictEqual(results[0], 1, 'First incr should return 1');
  assert.strictEqual(results[1], 2, 'Second incr should return 2');
  assert.strictEqual(results[4], 1, 'zRemRangeByScore should remove 1 item');
  assert.strictEqual(results[5], 1, 'zCard should report 1 remaining item');

  // Clean up
  await redis.del(testKey);
  await redis.del(zsetKey);
});

test('startHandler rejects non-GET/POST methods with 405 Method Not Allowed', async () => {
  const res = fakeResponse();
  await startHandler({ method: 'PUT' } as any, res as any);
  assert.strictEqual(res.captured.statusCode, 405);
  assert.strictEqual(res.captured.body.error, 'Method Not Allowed');
});

test('startHandler GET ?inbox=1 returns activeInvite null and no-store headers on empty inbox', async () => {
  const res = fakeResponse();
  await startHandler({
    method: 'GET',
    query: { inbox: '1' },
    headers: { authorization: 'Bearer valid-test-token' },
  } as any, res as any);

  assert.strictEqual(res.captured.statusCode, 200);
  assert.strictEqual(res.captured.body.activeInvite, null);
  assert.strictEqual(res.captured.headers['Cache-Control'], 'no-store, no-cache, must-revalidate');
});

test('startHandler GET ?inbox=1 gracefully purges malformed JSON in Redis without 500 error', async () => {
  const redis = await getRedisClient();
  const uid = 'test-user-owner-123';
  await redis.set(`watcher_inbox:${uid}`, '{invalid-json-string');

  const origError = console.error;
  console.error = () => {};
  try {
    const res = fakeResponse();
    await startHandler({
      method: 'GET',
      query: { inbox: '1' },
      headers: { authorization: 'Bearer valid-test-token' },
    } as any, res as any);

    assert.strictEqual(res.captured.statusCode, 200);
    assert.strictEqual(res.captured.body.activeInvite, null);

    // Verify corrupted key was purged
    assert.strictEqual(await redis.get(`watcher_inbox:${uid}`), null);
  } finally {
    console.error = origError;
  }
});

test('startHandler GET ?inbox=1 returns active invite when session is active and purges when session ended', async () => {
  const redis = await getRedisClient();
  const uid = 'test-user-owner-123';
  const sessionId = 'active-live-session-cie010';

  // Seed active session and invite
  await redis.set(`session:${sessionId}`, JSON.stringify({
    status: 'active',
    username: 'Alice',
    startedAt: Date.now(),
  }));
  const invitePayload = {
    sessionId,
    riderName: 'Alice',
    shareUrl: `https://trackme.shvms.in/live/${sessionId}`,
  };
  await redis.set(`watcher_inbox:${uid}`, JSON.stringify(invitePayload));

  const res = fakeResponse();
  await startHandler({
    method: 'GET',
    query: { inbox: '1' },
    headers: { authorization: 'Bearer valid-test-token' },
  } as any, res as any);

  assert.strictEqual(res.captured.statusCode, 200);
  assert.strictEqual(res.captured.body.activeInvite.sessionId, sessionId);

  // Now set session to stopped -> inbox query should auto-purge and return null
  await redis.set(`session:${sessionId}`, JSON.stringify({
    status: 'stopped',
    stopReason: 'The rider has ended this live trip.',
  }));

  const res2 = fakeResponse();
  await startHandler({
    method: 'GET',
    query: { inbox: '1' },
    headers: { authorization: 'Bearer valid-test-token' },
  } as any, res2 as any);

  assert.strictEqual(res2.captured.statusCode, 200);
  assert.strictEqual(res2.captured.body.activeInvite, null);
  assert.strictEqual(await redis.get(`watcher_inbox:${uid}`), null);

  // Clean up
  await redis.del(`session:${sessionId}`);
  await redis.del('rl:abuse:live_start:5m:test-user-owner-123');
  await redis.del('rl:abuse:live_start:24h:test-user-owner-123');
});

test('startHandler POST validates duration limits and rejects > 1440 min with 400', async () => {
  const res = fakeResponse();
  await startHandler({
    method: 'POST',
    headers: { authorization: 'Bearer valid-test-token' },
    body: { durationMinutes: 1500 },
  } as any, res as any);

  assert.strictEqual(res.captured.statusCode, 400);
  assert.ok(res.captured.body.error.includes('Duration cannot exceed 24 hours'));
});

test('startHandler POST initializes session with pipelined stats and trimmed bounds', async () => {
  const redis = await getRedisClient();
  const res = fakeResponse();

  await startHandler({
    method: 'POST',
    headers: {
      authorization: 'Bearer valid-test-token',
      'x-forwarded-proto': 'https',
      host: 'trackme.shvms.in',
    },
    body: {
      durationMinutes: 45,
      username: '   Rider Bob Longname '.padEnd(80, 'x'), // exceeds 64 chars
      watcherUids: [],
    },
  } as any, res as any);

  assert.strictEqual(res.captured.statusCode, 200);
  const { sessionId, shareLink, expiresAt } = res.captured.body;
  assert.ok(sessionId, 'sessionId must be generated');
  assert.strictEqual(shareLink, `https://trackme.shvms.in/live/${sessionId}`);
  assert.ok(new Date(expiresAt).getTime() > Date.now());

  // Verify session in Redis
  const rawSession = await redis.get(`session:${sessionId}`);
  assert.ok(rawSession, 'Session record must exist in Redis');
  const session = JSON.parse(rawSession!);
  assert.strictEqual(session.status, 'active');
  assert.strictEqual(session.initialDuration, 45);
  assert.strictEqual(session.username.length, 64, 'Username must be capped at 64 chars');
  assert.strictEqual(session.username.startsWith('Rider Bob Longname'), true);
  assert.deepStrictEqual(session.path, []);

  // Clean up
  await redis.del(`session:${sessionId}`);
  await redis.del('rl:abuse:live_start:5m:test-user-owner-123');
  await redis.del('rl:abuse:live_start:24h:test-user-owner-123');
});

test('dispatchTrustedWatcherNotifications executes concurrently via Promise.all and handles tokens & errors', async () => {
  const redis = await getRedisClient();
  const ownerUid = 'owner-456';
  let activeConcurrentReads = 0;
  let maxConcurrentReads = 0;

  // Mock Firestore DB with delayed get() to prove concurrency
  const mockDb = {
    collection(colName: string) {
      if (colName === 'users') {
        return {
          doc(docUid: string) {
            return {
              collection(subColName: string) {
                if (subColName === 'trusted_watchers') {
                  return {
                    doc(wUid: string) {
                      return {
                        async get() {
                          activeConcurrentReads++;
                          if (activeConcurrentReads > maxConcurrentReads) {
                            maxConcurrentReads = activeConcurrentReads;
                          }
                          await new Promise((r) => setTimeout(r, 10));
                          activeConcurrentReads--;

                          if (wUid === 'watcher-error') {
                            throw new Error('Firestore read failure');
                          }
                          if (wUid === 'watcher-not-found') {
                            return { exists: false };
                          }
                          if (wUid === 'watcher-no-notify') {
                            return { exists: true, data: () => ({ autoNotify: false }) };
                          }
                          return { exists: true, data: () => ({ autoNotify: true }) };
                        },
                      };
                    },
                  };
                }
                throw new Error(`Unexpected subcollection: ${subColName}`);
              },
              async get() {
                // Fetching user doc for FCM token
                if (docUid === 'watcher-valid-1') {
                  return { exists: true, data: () => ({ fcmToken: 'fcm-token-1' }) };
                }
                if (docUid === 'watcher-valid-2') {
                  return { exists: true, data: () => ({ fcmToken: '  fcm-token-2  ' }) };
                }
                return { exists: true, data: () => ({}) };
              },
            };
          },
        };
      }
      throw new Error(`Unexpected collection: ${colName}`);
    },
  };

  const capturedMulticast: any[] = [];
  const mockMessaging = {
    async sendEachForMulticast(payload: any) {
      capturedMulticast.push(payload);
      return { successCount: payload.tokens.length, failureCount: 0 };
    },
  };

  const verifiedCount = await dispatchTrustedWatcherNotifications({
    ownerUid,
    riderName: 'Test Rider',
    sessionId: 'session-concurrency-test',
    shareUrl: 'https://trackme.shvms.in/live/session-concurrency-test',
    startedAt: 1700000000000,
    expiresAt: '2026-11-13T16:00:00.000Z',
    ttlSeconds: 3600,
    watcherUids: [
      'watcher-valid-1',
      'watcher-no-notify',
      'watcher-valid-2',
      'watcher-not-found',
      'watcher-error',
    ],
    db: mockDb,
    messaging: mockMessaging,
    redis,
  });

  // Concurrency proof: multiple relation reads were active concurrently in flight
  assert.ok(maxConcurrentReads > 1, `Expected concurrent reads > 1, got ${maxConcurrentReads}`);

  // Only watcher-valid-1 and watcher-valid-2 are verified
  assert.strictEqual(verifiedCount, 2);

  // FCM multicast payload verification
  assert.strictEqual(capturedMulticast.length, 1);
  assert.deepStrictEqual(capturedMulticast[0].tokens, ['fcm-token-1', 'fcm-token-2']);
  assert.strictEqual(capturedMulticast[0].data.sessionId, 'session-concurrency-test');
  assert.strictEqual(capturedMulticast[0].data.riderName, 'Test Rider');

  // Redis watcher_inbox payload verification
  const rawInbox1 = await redis.get('watcher_inbox:watcher-valid-1');
  assert.ok(rawInbox1, 'watcher_inbox for watcher-valid-1 must exist');
  const inbox1 = JSON.parse(rawInbox1!);
  assert.strictEqual(inbox1.sessionId, 'session-concurrency-test');
  assert.strictEqual(inbox1.riderName, 'Test Rider');

  const rawInbox2 = await redis.get('watcher_inbox:watcher-valid-2');
  assert.ok(rawInbox2, 'watcher_inbox for watcher-valid-2 must exist');

  // Verify non-verified watchers do not receive inbox records
  const rawInboxNoNotify = await redis.get('watcher_inbox:watcher-no-notify');
  assert.strictEqual(rawInboxNoNotify, null);

  // Clean up
  await redis.del('watcher_inbox:watcher-valid-1');
  await redis.del('watcher_inbox:watcher-valid-2');
});

test('dispatchTrustedWatcherNotifications returns 0 when watcherUids empty or missing DB', async () => {
  const count1 = await dispatchTrustedWatcherNotifications({
    ownerUid: 'u1',
    riderName: 'Rider',
    sessionId: 's1',
    shareUrl: 'https://trackme.shvms.in/live/s1',
    startedAt: 1000,
    expiresAt: '2026-11-13T16:00:00.000Z',
    ttlSeconds: 3600,
    watcherUids: [],
    db: {} as any,
    messaging: null,
    redis: null,
  });
  assert.strictEqual(count1, 0);

  const count2 = await dispatchTrustedWatcherNotifications({
    ownerUid: 'u1',
    riderName: 'Rider',
    sessionId: 's1',
    shareUrl: 'https://trackme.shvms.in/live/s1',
    startedAt: 1000,
    expiresAt: '2026-11-13T16:00:00.000Z',
    ttlSeconds: 3600,
    watcherUids: ['w1'],
    db: null,
    messaging: null,
    redis: null,
  });
  assert.strictEqual(count2, 0);
});

test('startHandler H-2 single-use create_watcher_invite and accept_watcher flow blocks static inviterUid and replays', async () => {
  const redis = await getRedisClient();
  const firebaseMod = require('../lib/firebase');
  const origVerify = (auth as any).verifyIdToken;
  const origDb = firebaseMod.db;

  const writes: Array<{ col: string; doc: string; subCol: string; subDoc: string; data: any }> = [];
  firebaseMod.db = {
    collection(col: string) {
      return {
        doc(docId: string) {
          return {
            collection(subCol: string) {
              return {
                doc(subDoc: string) {
                  return {
                    async get() {
                      return { exists: false };
                    },
                    async set(data: any) {
                      writes.push({ col, doc: docId, subCol, subDoc, data });
                    },
                  };
                },
                limit() {
                  return {
                    async get() {
                      return { size: 0 };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };

  (auth as any).verifyIdToken = async (token: string) => {
    if (token === 'inviter-token') return { uid: 'uid-rider-1', name: 'Alice Rider' };
    if (token === 'watcher-token') return { uid: 'uid-watcher-2', name: 'Bob Watcher' };
    throw new Error('Invalid token');
  };

  try {
    // 1. Legacy unauthenticated/static inviterUid without code must be rejected (400)
    const legacyRes = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer watcher-token' },
      body: { action: 'accept_watcher', inviterUid: 'uid-rider-1', inviterName: 'Alice' },
    } as any, legacyRes as any);
    assert.strictEqual(legacyRes.captured.statusCode, 400);

    // 2. Inviter creates single-use invite
    const createRes = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer inviter-token', 'x-forwarded-proto': 'https', host: 'trackme.shvms.in' },
      body: { action: 'create_watcher_invite', displayName: 'Alice Rider' },
    } as any, createRes as any);
    assert.strictEqual(createRes.captured.statusCode, 200);
    const { code, inviteUrl } = createRes.captured.body;
    assert.ok(typeof code === 'string' && code.length >= 16);
    assert.ok(inviteUrl.startsWith('https://trackme.shvms.in/live/watcher?code='));
    assert.ok(!inviteUrl.includes('inviterUid='), 'Static inviterUid must not be exposed in invite URL');

    // 3. Wrong claimed inviterUid is rejected with 403 and consumes/blocks spoof attempt
    const createResSpoof = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer inviter-token' },
      body: { action: 'create_watcher_invite' },
    } as any, createResSpoof as any);
    const spoofRes = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer watcher-token' },
      body: { action: 'accept_watcher', code: createResSpoof.captured.body.code, inviterUid: 'attacker-uid' },
    } as any, spoofRes as any);
    assert.strictEqual(spoofRes.captured.statusCode, 403);

    // 4. Watcher redeems valid single-use invite once (200)
    const acceptRes = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer watcher-token' },
      body: { action: 'accept_watcher', code },
    } as any, acceptRes as any);
    assert.strictEqual(acceptRes.captured.statusCode, 200);
    assert.strictEqual(acceptRes.captured.body.paired, true);
    assert.strictEqual(acceptRes.captured.body.inviterUid, 'uid-rider-1');
    assert.strictEqual(writes.length, 2);

    // 5. Replaying same single-use code fails with 410 Gone
    const replayRes = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer watcher-token' },
      body: { action: 'accept_watcher', code },
    } as any, replayRes as any);
    assert.strictEqual(replayRes.captured.statusCode, 410);

    // 6. Self-invite redemption fails with 400
    const createSelfRes = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer inviter-token' },
      body: { action: 'create_watcher_invite' },
    } as any, createSelfRes as any);
    const selfRes = fakeResponse();
    await startHandler({
      method: 'POST',
      headers: { authorization: 'Bearer inviter-token' },
      body: { action: 'accept_watcher', code: createSelfRes.captured.body.code },
    } as any, selfRes as any);
    assert.strictEqual(selfRes.captured.statusCode, 400);
    await redis.del(`watcher_invite:${createSelfRes.captured.body.code}`);
    await redis.del('rl:abuse:watcher_invite:10m:uid-rider-1');
  } finally {
    (auth as any).verifyIdToken = origVerify;
    firebaseMod.db = origDb;
  }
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

  process.stdout.write(`\nstart: ${passed} passed, ${failures.length} failed\n`);
  if (failures.length > 0) {
    for (const f of failures) process.stderr.write(`  - ${f}\n`);
    process.exit(1);
  }
}

main();
