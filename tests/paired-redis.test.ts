// Run only against a disposable loopback Redis started for this test. No live accounts or API calls.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import start from '../api/track/start';
import stop from '../api/track/[sessionId]/stop';
import location from '../api/track/[sessionId]/location';
import group from '../api/group/[...action]';
import ping from '../api/track/[sessionId]/ping';
import { auth } from '../lib/firebase';
import { getStrictRedisClient } from '../lib/redis';
import { allGroupKeys, generateJoinCode } from '../lib/group/model';
import { queuePairedUpdate } from '../lib/track/paired-session';

async function call(handler: Function, query: object, body?: object, user = 'host') {
  const result = { status: 0, body: null as any };
  await handler({ method: body ? 'POST' : 'GET', query, body,
    headers: { host: 'localhost', authorization: 'Bearer ' + user } }, {
    setHeader() {}, status(code: number) { result.status = code; return this; },
    json(value: unknown) { result.body = value; },
  });
  return result;
}

async function run() {
  assert.match(process.env.REDIS_URL ?? '', /^redis:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(process.env.DISPOSABLE_REDIS, 'yes');
  assert.ok(!process.env.POSTHOG_API_KEY);
  (auth as any).verifyIdToken = async (uid: string) => ({ uid });
  const redis = await getStrictRedisClient();
  try {
    assert.equal(await redis.dbSize(), 0);
    const envelope = 'v1.' + 'a'.repeat(16) + '.' + 'b'.repeat(28);
    const liveRide = { activity: 'walk', tokenHash: randomBytes(32).toString('hex'),
      joinCode: generateJoinCode(), meta: envelope, wrappedToken: envelope, roster: envelope };
    const body = { durationMinutes: 90, liveRide };
    delete process.env.RX_LIVE_RIDE;
    assert.equal((await call(start, {}, body)).status, 409);
    process.env.RX_LIVE_RIDE = 'true';
    assert.equal((await call(start, {}, { ...body, durationMinutes: 241 })).status, 400);
    assert.equal((await call(start, {}, { ...body, liveRide: { ...liveRide, groupId: 'client' } })).status, 400);
    assert.equal(await redis.dbSize(), 0);
    const started = await call(start, {}, body);
    assert.equal(started.status, 200);
    const { sessionId, groupId, shareLink } = started.body;
    assert.ok(shareLink.endsWith('/live/' + sessionId));
    const retry = await call(start, {}, body);
    assert.equal(retry.body.sessionId, sessionId);
    assert.equal(retry.body.resumed, true);
    const query = { sessionId };
    const key = 'session:' + sessionId;
    const keys = allGroupKeys(groupId, liveRide.tokenHash, liveRide.joinCode);
    // The group expires at the limit; the public record an hour later (lib/track/time-limit.ts).
    assert.equal(await redis.pExpireTime(key), await redis.pExpireTime(keys[0]) + 3_600_000);
    assert.ok(await redis.ttl(keys[6]) <= 1800);
    let bytes = 0;
    for (const k of [key, ...keys]) {
      if (!await redis.exists(k)) continue;
      assert.ok(await redis.pTTL(k) > 0);
      bytes += Number(await redis.sendCommand(['MEMORY', 'USAGE', k]));
    }
    console.log('Fresh paired session bytes (no trail or watchers):', bytes);
    assert.equal((await call(start, {}, body, 'other')).status, 409);
    assert.equal((await call(start, {}, { ...body, liveRide: {
      ...liveRide, tokenHash: randomBytes(32).toString('hex') } }, 'other')).body.code, 'CODE_IN_USE');
    assert.equal((await redis.keys('session:*')).length, 1);
    for (const lookup of [{ t: liveRide.tokenHash }, { c: liveRide.joinCode }]) {
      const resolved = await call(group, { action: 'resolve', ...lookup });
      assert.equal(resolved.body.liveSessionId, sessionId);
      assert.equal(resolved.body.groupId, groupId);
    }
    await call(ping, query, { viewerId: 'viewer' });
    const fix = { lat: 1, lng: 1, batteryLevel: 60 };
    const solo = await call(location, query, fix);
    assert.deepEqual(solo.body.liveRide, { riders: 1, syncRiders: false });
    assert.equal(solo.body.activeViewers, 1);
    const join = { groupId, tokenHash: liveRide.tokenHash, roster: envelope, liveSessionId: sessionId };
    assert.equal((await call(group, { action: 'join' }, { ...join, liveSessionId: 'wrong' }, 'other')).status, 404);
    const guests = await Promise.all(Array.from({ length: 5 }, (_, i) =>
      call(group, { action: 'join' }, join, 'guest' + i)));
    assert.equal(guests.filter(g => g.status === 200).length, 4);
    assert.equal(guests.filter(g => g.status === 409).length, 1);
    const guestId = 'guest' + guests.findIndex(g => g.status === 200);
    const sync = await call(group, { action: 'sync' }, { groupId, pos: envelope, statusOp: 'set', status: envelope }, guestId);
    assert.equal(sync.status, 200);
    assert.ok(await redis.hExists(keys[3], guestId));
    assert.ok(await redis.hExists(keys[4], guestId));
    const view = await call(location, query);
    assert.deepEqual(view.body.liveRide, { activity: 'walk', riders: 5, watchers: 1 });
    for (const hidden of [groupId, liveRide.joinCode, liveRide.tokenHash, guestId, envelope]) {
      assert.ok(!JSON.stringify(view.body).includes(hidden));
    }
    assert.deepEqual((await call(location, query, fix)).body.liveRide, { riders: 5, syncRiders: true });
    for (const [i, guest] of guests.entries()) {
      if (guest.status === 200) assert.equal((await call(group, { action: 'leave' }, { groupId }, 'guest' + i)).status, 200);
    }
    assert.deepEqual((await call(location, query, fix)).body.liveRide, { riders: 1, syncRiders: false });
    assert.equal(await redis.hLen(keys[3]), 0);
    assert.equal(await redis.hLen(keys[4]), 0);
    assert.equal((await call(stop, query, {}, 'guest')).status, 403);
    const stale = await redis.get(key);
    const late = redis.multi();
    queuePairedUpdate(late, sessionId, groupId, stale, stale);
    // Simulate code expiry and reallocation to an unrelated group.
    await redis.set(keys[6], JSON.stringify({ groupId: 'different' }), { EX: 100 });
    delete process.env.RX_LIVE_RIDE;
    assert.equal((await call(stop, query, {})).status, 200);
    assert.equal((await late.exec())[0], 0);
    assert.equal((await call(location, query, fix)).status, 409);
    assert.equal((await call(location, query)).body.status, 'stopped');
    assert.equal(await redis.exists([...keys.slice(0, 6), key + ':viewers']), 0);
    assert.ok(await redis.get(keys[6]));
    assert.equal((await call(stop, query, {})).status, 200);
    process.env.RX_LIVE_RIDE = 'true';
    assert.equal((await call(ping, query, { viewerId: 'late' })).status, 404);
    assert.equal(await redis.exists(key + ':viewers'), 0);
    const second = await call(start, {}, { ...body, liveRide: { ...liveRide, joinCode: generateJoinCode(),
      tokenHash: randomBytes(32).toString('hex') } });
    assert.equal(second.status, 200);
    delete process.env.RX_LIVE_RIDE;
    const viewers = await Promise.all(Array.from({ length: 11 }, (_, i) =>
      call(ping, { sessionId: second.body.sessionId }, { viewerId: 'viewer' + i })));
    assert.equal(viewers.filter(v => v.status === 200).length, 10);
    assert.equal(viewers.filter(v => v.status === 429).length, 1);
    const secondKey = 'session:' + second.body.sessionId;
    assert.equal(await redis.zCard(secondKey + ':viewers'), 10);
    assert.ok(await redis.pTTL(secondKey + ':viewers') > 0);
    const sessionKeys = (await redis.keys('*')).filter((k: string) =>
      k.startsWith('group:') || k.startsWith('session:'));
    for (const k of sessionKeys) assert.ok(await redis.pTTL(k) > 0);
    process.env.RX_LIVE_RIDE = 'true';
    assert.equal((await call(group, { action: 'leave' }, { groupId: second.body.groupId })).status, 200);
    assert.equal((await call(location, { sessionId: second.body.sessionId })).body.status, 'stopped');
    for (const mode of ['missing', 'corrupt', 'ended']) {
      const uid = 'owner-' + mode;
      const invite = { ...liveRide, joinCode: generateJoinCode(), tokenHash: randomBytes(32).toString('hex') };
      const created = await call(start, {}, { ...body, liveRide: invite }, uid);
      assert.equal(created.status, 200);
      const q = { sessionId: created.body.sessionId };
      const id = created.body.groupId;
      const relay = allGroupKeys(id, invite.tokenHash, invite.joinCode);
      const session = 'session:' + q.sessionId;
      assert.equal((await call(ping, q, { viewerId: 'watcher' })).status, 200);
      if (mode === 'ended') {
        assert.equal((await call(group, { action: 'state' }, { groupId: id, state: 'ENDED' }, uid)).status, 200);
        assert.equal(await redis.exists(relay), 0);
      } else {
        if (mode === 'missing') await redis.del(relay[0]);
        else await redis.set(relay[0], '{bad', { KEEPTTL: true });
        const previous = await redis.get(session);
        const upload = await call(location, q, fix, uid);
        assert.equal(upload.status, 410);
        assert.equal(upload.body.code, 'LIVE_GROUP_GONE');
        assert.equal(await redis.get(session), previous);
        assert.equal((await call(stop, q, {}, 'guest')).status, 403);
        const ownerless = JSON.parse(previous!);
        delete ownerless.ownerUid;
        await redis.set(session, JSON.stringify(ownerless), { KEEPTTL: true });
        assert.equal((await call(stop, q, {}, uid)).status, 403);
        await redis.set(session, previous!, { KEEPTTL: true });
        assert.equal((await call(stop, q, {}, uid)).status, 200);
      }
      assert.equal(await redis.exists(session + ':viewers'), 0);
      assert.equal((await call(location, q)).body.status, 'stopped');
      assert.equal((await call(stop, q, {}, uid)).status, 200);
    }
    console.log('Paired start, resolve, capacity, sync, leave, late writes, expiry and stop checks passed');
  } finally {
    await redis.quit();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
