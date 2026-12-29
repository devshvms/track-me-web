import {
  allGroupKeys, DEFAULT_SYNC_INTERVAL_SEC, FREE_MAX_DURATION_MINUTES, FREE_MAX_MEMBERS,
  groupKey, groupMembersKey, groupRevKey, groupTokenKey, groupCodeKey, GroupRecord,
  isValidEnvelope, isValidTokenHash, JOIN_CODE_TTL_SECONDS, MAX_META_ENVELOPE_CHARS,
  MAX_ROSTER_ENVELOPE_CHARS, MAX_WRAPPED_TOKEN_CHARS, newGroupId, normalizeJoinCode,
} from '../group/model';
import { getStrictRedisClient } from '../redis';
import { isActivity } from './live-ride';
import { isPastTimeLimit, TIME_LIMIT_VIEW_BUFFER_SECONDS } from './time-limit';

export function parsePair(value: unknown, duration: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const { activity, tokenHash, meta, roster, wrappedToken } = input;
  const joinCode = normalizeJoinCode(input.joinCode);
  if (Object.keys(input).some(key => !['activity', 'tokenHash', 'meta', 'roster', 'wrappedToken', 'joinCode'].includes(key)) ||
      !isActivity(activity) || !isValidTokenHash(tokenHash) || !joinCode ||
      !isValidEnvelope(meta, MAX_META_ENVELOPE_CHARS) ||
      !isValidEnvelope(roster, MAX_ROSTER_ENVELOPE_CHARS) ||
      !isValidEnvelope(wrappedToken, MAX_WRAPPED_TOKEN_CHARS) ||
      typeof duration !== 'number' || !Number.isInteger(duration) || duration < 1 ||
      !Number.isFinite(FREE_MAX_DURATION_MINUTES) || duration > Math.min(240, FREE_MAX_DURATION_MINUTES) ||
      !Number.isInteger(FREE_MAX_MEMBERS) || FREE_MAX_MEMBERS < 2) return null;
  return { activity, tokenHash, joinCode, meta, roster, wrappedToken, duration };
}

type Pair = NonNullable<ReturnType<typeof parsePair>>;
type Session = { sessionId: string; ownerUid: string; startedAt: number; expiresAt: string };

// Publish the two records and both invite indexes together. Never replace a live claim.
// The group and its indexes expire at the limit; the public session record an hour later (ARGV[9]).
const CREATE = `
local bound = redis.call('GET',KEYS[4])
if bound then return 'TOKEN_IN_USE' end
if redis.call('EXISTS',KEYS[5]) == 1 then return 'CODE_IN_USE' end
if redis.call('EXISTS',KEYS[1],KEYS[2],KEYS[3],KEYS[6]) > 0 then return 'ID_IN_USE' end
redis.call('SET',KEYS[1],ARGV[1],'PXAT',ARGV[4])
redis.call('HSET',KEYS[2],ARGV[2],ARGV[3])
redis.call('PEXPIREAT',KEYS[2],ARGV[4])
redis.call('SET',KEYS[3],'1','PXAT',ARGV[4])
redis.call('SET',KEYS[4],ARGV[5],'PXAT',ARGV[4])
redis.call('SET',KEYS[5],ARGV[6],'PXAT',ARGV[7])
redis.call('SET',KEYS[6],ARGV[8],'PXAT',ARGV[9])
return 'CREATED'
`;

export async function createPair(session: Session, pair: Pair) {
  const redis = await getStrictRedisClient();
  const groupId = newGroupId();
  const { sessionId, ownerUid, startedAt } = session;
  const expiresAt = Date.parse(session.expiresAt);
  const group: GroupRecord = {
    v: 1, groupId, ownerUid, liveSessionId: sessionId, state: 'LIVE',
    createdAt: startedAt, expiresAt, durationMinutes: pair.duration,
    maxMembers: Math.min(5, FREE_MAX_MEMBERS), syncIntervalSec: DEFAULT_SYNC_INTERVAL_SEC,
    tokenHash: pair.tokenHash, joinCode: pair.joinCode, meta: pair.meta,
  };
  const liveRide = { activity: pair.activity, groupId };
  const result = await redis.eval(CREATE, {
    keys: [groupKey(groupId), groupMembersKey(groupId), groupRevKey(groupId),
      groupTokenKey(pair.tokenHash), groupCodeKey(pair.joinCode), `session:${sessionId}`],
    arguments: [JSON.stringify(group), ownerUid,
      JSON.stringify({ role: 'PARTICIPANT', joinedAt: startedAt, roster: pair.roster }),
      String(expiresAt), groupId, JSON.stringify({ groupId, wrappedToken: pair.wrappedToken }),
      String(Math.min(expiresAt, startedAt + JOIN_CODE_TTL_SECONDS * 1000)),
      JSON.stringify({ ...session, liveRide }),
      String(expiresAt + TIME_LIMIT_VIEW_BUFFER_SECONDS * 1000)],
  });
  if (result === 'CREATED') return { ok: true as const, groupId, joinCode: pair.joinCode };
  // A timed-out owner can retry the same encrypted invite without another session or push.
  if (result === 'TOKEN_IN_USE') {
    const existingId = await redis.get(groupTokenKey(pair.tokenHash));
    const raw = existingId && await redis.get(groupKey(existingId));
    if (raw) {
      const stored: GroupRecord = JSON.parse(raw);
      if (stored.ownerUid === ownerUid && stored.liveSessionId && stored.joinCode === pair.joinCode &&
          stored.meta === pair.meta && stored.durationMinutes === pair.duration) {
        const previous = await redis.get(`session:${stored.liveSessionId}`);
        if (previous) {
          const active = JSON.parse(previous);
          if (active.status === 'active' && !isPastTimeLimit(active) && active.ownerUid === ownerUid &&
              active.liveRide?.groupId === existingId && active.liveRide.activity === pair.activity) {
            return { ok: true as const, groupId: existingId, joinCode: pair.joinCode,
              resumed: { sessionId: stored.liveSessionId, expiresAt: active.expiresAt } };
          }
        }
      }
    }
  }
  return { ok: false as const, code: result };
}

// Compare the version read by the owner before appending a location. A concurrent stop wins.
const UPDATE = `
if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end
local ok, group = pcall(cjson.decode,redis.call('GET',KEYS[2]) or '')
if not ok or type(group) ~= 'table' or group.liveSessionId ~= ARGV[3]
   or group.groupId ~= ARGV[4] then return -1 end
redis.call('SET',KEYS[1],ARGV[2],'KEEPTTL')
return 1
`;
export function queuePairedUpdate(tx: { eval: (script: string, options: {keys: string[]; arguments: string[]}) => unknown },
  sessionId: string, groupId: string, previous: string, next: string) {
  tx.eval(UPDATE, { keys: [`session:${sessionId}`, groupKey(groupId)], arguments: [previous, next, sessionId, groupId] });
}

// The authenticated session owner must be able to stop even if the relay is lost.
// Never derive deletion keys from a missing or unrelated record.
const STOP_SESSION_ONLY = `
if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('SET',KEYS[1],ARGV[2],'EX',ARGV[3])
redis.call('DEL',KEYS[2])
return 1
`;
export async function stopSessionOnly(id: string, previous: string, stopped: string, ttl: number) {
  const redis = await getStrictRedisClient();
  return redis.eval(STOP_SESSION_ONLY, {
    keys: [`session:${id}`, `session:${id}:viewers`],
    arguments: [previous, stopped, String(ttl)],
  });
}

// KEYS 1..7 follow allGroupKeys. A short code can expire and be reused before this ride ends.
const STOP = `
local current = redis.call('GET',KEYS[8])
if not current then return 0 end
if current ~= ARGV[1] then return -1 end
local group = redis.call('GET',KEYS[1])
if group and cjson.decode(group).liveSessionId ~= ARGV[4] then return -1 end
local code = redis.call('GET',KEYS[7])
local ownsCode = code and cjson.decode(code).groupId == ARGV[5]
redis.call('SET',KEYS[8],ARGV[2],'EX',ARGV[3])
redis.call('DEL',KEYS[1],KEYS[2],KEYS[3],KEYS[4],KEYS[5],KEYS[9])
if redis.call('GET',KEYS[6]) == ARGV[5] then redis.call('DEL',KEYS[6]) end
if ownsCode then redis.call('DEL',KEYS[7]) end
return 1
`;

export async function stopPair(group: GroupRecord, previous: string, stopped: string, ttl: number) {
  const redis = await getStrictRedisClient();
  const id = group.liveSessionId;
  if (!id) throw new Error('Missing live session binding');
  return redis.eval(STOP, {
    keys: [...allGroupKeys(group.groupId, group.tokenHash, group.joinCode), `session:${id}`, `session:${id}:viewers`],
    arguments: [previous, stopped, String(ttl), id, group.groupId],
  });
}

// Older clients may end via group/state or group/leave. Never leave the public link running.
export async function endPairFromGroup(group: GroupRecord): Promise<number> {
  const redis = await getStrictRedisClient();
  for (let attempt = 0; attempt < 3; attempt++) {
    const previous = await redis.get(`session:${group.liveSessionId}`);
    if (!previous) return 0;
    const session = JSON.parse(previous);
    if (session.status === 'stopped') return 0;
    if (session.liveRide?.groupId !== group.groupId || session.ownerUid !== group.ownerUid) {
      throw new Error('Live session binding changed');
    }
    const ttl = Math.max(3600, Math.ceil((group.expiresAt - Date.now()) / 1000));
    const next = { ...session, status: 'stopped', endedAt: new Date().toISOString(), stopKind: 'rider_confirmed' };
    const result = await stopPair(group, previous, JSON.stringify(next), ttl);
    if (result === 1 || result === 0) return result;
  }
  throw new Error('Concurrent live session update, retry stop');
}
