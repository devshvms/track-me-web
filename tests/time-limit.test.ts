// Live share time limit (shvm's ride, 29 Dec). The share reached its limit while the rider was
// still riding. The record vanished at the limit, so viewers read a 404 as "missing" and the
// phone's `expired` stop always arrived too late. From the limit on, the record now reads as
// stopped by its time limit for one more hour. In-memory store, moved clock, real handlers.
import assert from 'node:assert/strict';
import start from '../api/track/start';
import location from '../api/track/[sessionId]/location';
import stop from '../api/track/[sessionId]/stop';
import ping from '../api/track/[sessionId]/ping';
import { auth } from '../lib/firebase';
import { getRedisClient } from '../lib/redis';

const LIMIT_NOTICE = 'Sharing time limit reached. The ride may still be going.';
const T0 = Date.parse('2026-12-29T00:55:30Z');
let now = T0;
const RealDate = Date;
class MovedDate extends RealDate {
  constructor(...args: any[]) {
    if (args.length) super(...(args as [any])); else super(now);
  }
  static now() { return now; }
}
(global as any).Date = MovedDate;
const at = (minutes: number) => { now = T0 + minutes * 60_000; };

if (!auth) throw new Error('Firebase auth stub missing: run with the same setup as the other unit tests');
(auth as any).verifyIdToken = async (token: string) => {
  if (token.startsWith('owner-') || token === 'watcher-1') return { uid: token, name: 'R' };
  throw new Error('bad token');
};

// One rider per share, so the start rate limit never trips as the clock is moved back.
let riders = 0;
let rider = 'owner-0';

async function call(handler: Function, request: Record<string, unknown>, token = rider) {
  const out = { code: 0, body: null as any, headers: {} as Record<string, string> };
  await handler({ headers: { authorization: 'Bearer ' + token, host: 'localhost' }, body: {}, query: {}, ...request }, {
    setHeader(name: string, value: string) { out.headers[name] = value; return this; },
    status(code: number) { out.code = code; return { json(body: unknown) { out.body = body; return body; } }; },
  });
  return out;
}

async function startShare(minutes: number) {
  rider = `owner-${++riders}`;
  const started = await call(start, { method: 'POST', body: { durationMinutes: minutes, username: 'R' } });
  assert.equal(started.code, 200, JSON.stringify(started.body));
  return { sessionId: started.body.sessionId as string };
}
const fix = (minutes: number) => ({ lat: 10 + minutes / 1000, lng: 20, speed: 28, batteryLevel: 75 });
const push = (q: object, minutes: number) => { at(minutes); return call(location, { method: 'POST', query: q, body: fix(minutes) }); };
const view = (q: object) => call(location, { method: 'GET', query: q });

const tests: Array<[string, () => Promise<void>]> = [];
const test = (name: string, fn: () => Promise<void>) => tests.push([name, fn]);

test('a share past its time limit reads as stopped by the limit, not as missing', async () => {
  at(0);
  const q = await startShare(60);
  for (const m of [1, 30, 59.8]) assert.equal((await push(q, m)).code, 200);
  assert.equal((await view(q)).body.status, 'active');

  at(60.1);
  const v = await view(q);
  assert.equal(v.code, 200);
  assert.equal(v.body.status, 'stopped');
  assert.equal(v.body.stopKind, 'expired');
  assert.equal(v.body.endedAt, new RealDate(T0 + 60 * 60_000).toISOString());
  assert.equal(v.body.stopReason, LIMIT_NOTICE);
  assert.ok(v.body.lastLocation, 'the last position is still shown');
  assert.equal(v.body.path.length > 0, true);
  assert.equal(v.headers['Cache-Control'], 's-maxage=300, max-age=60, stale-while-revalidate');
  for (const hidden of ['ownerUid', 'ownerEmail', 'watcherUids', 'expiresAt']) assert.ok(!(hidden in v.body));

  at(60 + 59);
  assert.equal((await view(q)).body.stopKind, 'expired', 'kept for the hour after the limit');
  at(60 + 61);
  assert.equal((await view(q)).code, 404, 'gone an hour after the limit');
});

test('exactly at the limit the share has ended', async () => {
  at(0);
  const q = await startShare(30);
  at(29.99);
  assert.equal((await view(q)).body.status, 'active');
  at(30);
  const v = await view(q);
  assert.equal(v.body.status, 'stopped');
  assert.equal(v.body.stopKind, 'expired');
});

test('location writes after the limit are refused as before and change nothing', async () => {
  at(0);
  const q = await startShare(60);
  await push(q, 59);
  const redis = await getRedisClient();
  const before = await redis.get(`session:${q.sessionId}`);
  const late = await push(q, 60.1);
  assert.equal(late.code, 404);
  assert.deepEqual(late.body, { error: 'Session not found or expired' });
  assert.equal(await redis.get(`session:${q.sessionId}`), before);
});

test('a location write keeps the hour after the limit', async () => {
  at(0);
  const q = await startShare(60);
  await push(q, 50);
  const ttl = await (await getRedisClient()).ttl(`session:${q.sessionId}`);
  // 10 minutes to the limit plus the hour after it.
  assert.ok(ttl > 69 * 60 && ttl <= 70 * 60, `ttl ${ttl}`);
});

test('a late expired stop neither extends nor reopens the share', async () => {
  at(0);
  const q = await startShare(60);
  await push(q, 59);
  at(60.1);
  const raw = await (await getRedisClient()).get(`session:${q.sessionId}`);
  const late = await call(stop, { method: 'POST', query: q, body: { stopKind: 'expired', stopReason: 'Max ride duration reached, stopping.' } });
  assert.equal(late.code, 404);
  assert.equal(await (await getRedisClient()).get(`session:${q.sessionId}`), raw, 'record untouched');
  const v = await view(q);
  assert.equal(v.body.stopReason, LIMIT_NOTICE);
  assert.equal(v.body.endedAt, new RealDate(T0 + 60 * 60_000).toISOString());
  at(60 + 61);
  assert.equal((await view(q)).code, 404, 'the stop did not extend it');
});

test('a manual stop before the limit still reads as the rider stopped it', async () => {
  at(0);
  const q = await startShare(60);
  await push(q, 10);
  at(40);
  assert.equal((await call(stop, { method: 'POST', query: q, body: { stopKind: 'rider_confirmed' } })).code, 200);
  at(61);
  const v = await view(q);
  assert.equal(v.body.status, 'stopped');
  assert.equal(v.body.stopKind, 'rider_confirmed');
  assert.equal(v.body.endedAt, new RealDate(T0 + 40 * 60_000).toISOString());
  assert.notEqual(v.body.stopReason, LIMIT_NOTICE);
});

test('an expired stop sent before the limit is unchanged', async () => {
  at(0);
  const q = await startShare(60);
  await push(q, 1);
  at(40);
  assert.equal((await call(stop, { method: 'POST', query: q, body: { stopKind: 'expired' } })).code, 200);
  const v = await view(q);
  assert.equal(v.body.status, 'stopped');
  assert.equal(v.body.stopKind, 'expired');
  assert.equal(v.body.endedAt, new RealDate(T0 + 40 * 60_000).toISOString());
});

test('a rider offline for 20 minutes inside the limit is still active', async () => {
  at(0);
  const q = await startShare(60);
  await push(q, 1);
  at(21);
  assert.equal((await view(q)).body.status, 'active');
  assert.equal((await push(q, 22)).code, 200, 'and can carry on');
});

test('viewer pings after the limit behave as for a stopped share', async () => {
  at(0);
  const q = await startShare(60);
  await push(q, 59);
  at(60.1);
  // A plain stopped share still accepts presence pings; this one must not 500 or reopen anything.
  const p = await call(ping, { method: 'POST', query: q, body: { viewerId: 'v1' } });
  assert.equal(p.code, 200);
  assert.equal((await view(q)).body.status, 'stopped');
});

test('the watcher inbox drops a share past its limit', async () => {
  at(0);
  const q = await startShare(60);
  const redis = await getRedisClient();
  await redis.set('watcher_inbox:watcher-1', JSON.stringify({ sessionId: q.sessionId }), { EX: 7200 });
  at(30);
  assert.equal((await call(start, { method: 'GET', query: { inbox: '1' } }, 'watcher-1')).body.activeInvite?.sessionId, q.sessionId);
  at(60.1);
  assert.equal((await call(start, { method: 'GET', query: { inbox: '1' } }, 'watcher-1')).body.activeInvite, null);
  assert.equal(await redis.get('watcher_inbox:watcher-1'), null);
});

test('a new share stores the hour after the limit', async () => {
  at(0);
  const q = await startShare(45);
  const ttl = await (await getRedisClient()).ttl(`session:${q.sessionId}`);
  assert.ok(ttl > 104 * 60 && ttl <= 105 * 60, `ttl ${ttl}`);
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`  ✗ ${name}\n    ${(error as Error).message}`);
    }
  }
  console.log(`time-limit: ${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
