import { groupMembersKey, isValidGroupId } from '../group/model';
import { STALE_VIEWER_WINDOW_MS } from './trail';

const activities = ['walk', 'run', 'cycle', 'bike', 'car'] as const;
type Activity = typeof activities[number];

interface Counts {
  hLen(key: string): unknown;
  zCount(key: string, min: number, max: number): unknown;
  exec(): Promise<unknown>;
}

function isActivity(value: unknown): value is Activity {
  return activities.some(activity => activity === value);
}

function count(value: unknown, minimum: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum ? value : null;
}

// Only a paired start may write this association. Never project the stored object directly.
export async function viewerLiveRide(
  redis: { multi(): Counts },
  sessionId: string,
  session: { status?: unknown; liveRide?: unknown },
  now = Date.now(),
) {
  const pair = session.liveRide;
  if (process.env.RX_LIVE_RIDE !== 'true' || session.status !== 'active' ||
      !pair || typeof pair !== 'object' || !('activity' in pair) || !('groupId' in pair) ||
      !isActivity(pair.activity) || !isValidGroupId(pair.groupId)) return undefined;

  const activity = pair.activity;
  try {
    const tx = redis.multi();
    tx.hLen(groupMembersKey(pair.groupId));
    tx.zCount(`session:${sessionId}:viewers`, now - STALE_VIEWER_WINDOW_MS, now);
    const result = await tx.exec();
    if (Array.isArray(result) && result.length === 2) {
      // A live roster includes the host. Zero can mean expiry during a read.
      return { activity, riders: count(result[0], 1), watchers: count(result[1], 0) };
    }
  } catch {
    // A count outage must not interrupt the existing host-only map.
  }
  return { activity, riders: null, watchers: null };
}
