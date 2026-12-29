import { queuePairedUpdate } from '../../../lib/track/paired-session';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { hostRelayHint, pairedRosterKey, viewerLiveRide } from '../../../lib/track/live-ride';
import { MultiErrorReply } from 'redis';
import { getTrackRedisClient, sendRedisError } from '../../../lib/redis';
import { AuthError, requireUser, sendAuthError } from '../../../lib/auth';
import {
  appendPathPoint,
  isValidLatLng,
  parseCoordinate,
  STALE_VIEWER_WINDOW_MS,
} from '../../../lib/track/trail';
import { effectiveSession, isPastTimeLimit, TIME_LIMIT_VIEW_BUFFER_SECONDS } from '../../../lib/track/time-limit';


/**
 * The share link is public; the stored session blob is not. It carries the
 * owner's account identity (ownerUid, ownerEmail — written by start.ts) that
 * anyone holding the link must never see.
 * The GET response is built from this whitelist; adding a field here publishes
 * it to every viewer. (startedAt is intentionally public for trip duration.)
 */
export const VIEWER_VISIBLE_FIELDS = [
  'username',
  'status',
  'isPaused',
  'pauseReason',
  'startedAt',
  'stopKind',
  'stopReason',
  'endReason',
  'endedAt',
  'initialDuration',
  'destination',
  'etaAt',
  'deadlineAt',
  'lastLocation',
  'path',
] as const;

/**
 * Computes remaining TTL in seconds from a stored session's ISO8601 `expiresAt`.
 * Deriving TTL from the stored session data eliminates an explicit network roundtrip
 * to redis.ttl on every location push.
 *
 * @param sessionData The parsed session record containing `expiresAt`
 * @param nowMs Current epoch timestamp in milliseconds (defaults to Date.now())
 * @returns Remaining TTL in whole seconds, or 0 if expired/invalid/absent.
 */
export function deriveSessionTtlSeconds(sessionData: any, nowMs: number = Date.now()): number {
  if (!sessionData || typeof sessionData.expiresAt !== 'string') return 0;
  const expiresAtMs = new Date(sessionData.expiresAt).getTime();
  if (!Number.isFinite(expiresAtMs)) return 0;
  return Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
}

/**
 * Determines the optimal Cache-Control header for a live session GET request.
 *
 * 1. Stopped / Ended Sessions:
 *    When a session has ended (status === 'stopped' | 'ended' or endedAt is set), the route path,
 *    arrival coordinates, and metrics are frozen and will never change.
 *    Setting `s-maxage=300, max-age=60, stale-while-revalidate` allows Vercel Edge CDN to serve
 *    historical route snapshots directly for 5 minutes without incurring Redis commands or
 *    serverless invocation time.
 *
 * 2. Active Sessions:
 *    When the ride is in progress, updates arrive every 5-15s. Setting `s-maxage=2, stale-while-revalidate`
 *    absorbs burst traffic across multiple concurrent viewers while keeping latency low.
 *
 * 3. 404 / Missing Sessions:
 *    When a session is expired or does not exist, setting `s-maxage=60, max-age=10` prevents
 *    crawler bots and broken client polling loops from hammering the serverless backend.
 */
export function getSessionCacheControl(sessionData: any): string {
  if (!sessionData) {
    return 's-maxage=60, max-age=10';
  }
  const isEnded =
    sessionData.status === 'stopped' ||
    sessionData.status === 'ended' ||
    Boolean(sessionData.endedAt);

  if (isEnded) {
    return 's-maxage=300, max-age=60, stale-while-revalidate';
  }
  return 's-maxage=2, stale-while-revalidate';
}

export interface ViewerPresence {
  activeViewers: number;
  presenceKnown: boolean;
  presenceObservedAt?: number;
}

/**
 * Presence wire contract for the POST response (TASK-426).
 *
 * `activeViewers` stays numeric for shipped clients, which cannot tell "nobody is watching" from
 * "the lookup failed": both read 0. `presenceKnown` separates them, and `presenceObservedAt`
 * (server epoch ms) is sent only with a known count. Clients must treat a missing or false
 * `presenceKnown` as unknown and keep their configured cadence.
 */
export function resolveViewerPresence(rawCount: unknown, observedAtMs: number): ViewerPresence {
  if (typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount >= 0) {
    return { activeViewers: rawCount, presenceKnown: true, presenceObservedAt: observedAtMs };
  }
  return { activeViewers: 0, presenceKnown: false };
}

export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  const { sessionId } = request.query;

  if (typeof sessionId !== 'string') {
    return response.status(400).json({ error: 'Missing or invalid sessionId' });
  }

  try {
    const redis = await getTrackRedisClient();
    
    const sessionDataStr = await redis.get(`session:${sessionId}`);
    if (!sessionDataStr) {
      if (request.method === 'GET') {
        response.setHeader('Cache-Control', getSessionCacheControl(null));
      }
      return response.status(404).json({ error: 'Session not found or expired' });
    }

    const sessionData = JSON.parse(sessionDataStr);

    if (request.method === 'GET') {
      const viewed = effectiveSession(sessionData);
      response.setHeader('Cache-Control', getSessionCacheControl(viewed));

      const viewerPayload: Record<string, unknown> = {};
      for (const field of VIEWER_VISIBLE_FIELDS) {
        if (field in viewed) viewerPayload[field] = viewed[field];
      }
      const liveRide = await viewerLiveRide(redis, sessionId, viewed);
      if (liveRide) viewerPayload.liveRide = liveRide;
      return response.status(200).json(viewerPayload);
    } 
    
    if (request.method === 'POST') {
      // Before the record outlived the limit this was a missing key. Keep the answer identical.
      if (isPastTimeLimit(sessionData)) {
        return response.status(404).json({ error: 'Session not found or expired' });
      }
      const decoded = await requireUser(request);
      if (sessionData.ownerUid && sessionData.ownerUid !== decoded.uid) {
        throw new AuthError(403, 'Forbidden. You do not own this live share session.');
      }

      const { lat, lng, lon, batteryLevel, speed, heading, timestamp, powerSaveMode, isPaused, pauseReason } = request.body || {};
      // Canonical field is `lng`; `lon` is accepted for backward compatibility with
      // mobile clients (<= v1.5.7) that still send it. Also support latitude/longitude aliases.
      const rawLat = lat !== undefined ? lat : request.body?.latitude;
      const rawLng = lng !== undefined ? lng : lon !== undefined ? lon : request.body?.longitude;

      if (rawLat === undefined || rawLng === undefined) {
        return response.status(400).json({ error: 'Missing lat or lng in body' });
      }

      const numLat = parseCoordinate(rawLat);
      const numLng = parseCoordinate(rawLng);

      if (numLat === null || numLng === null || !isValidLatLng(numLat, numLng)) {
        return response.status(400).json({ error: 'Invalid lat or lng coordinate values' });
      }

      const resolvedIsPaused =
        typeof isPaused === 'boolean'
          ? isPaused
          : typeof request.body?.paused === 'boolean'
          ? request.body.paused
          : false;
      const resolvedPauseReason =
        resolvedIsPaused && typeof pauseReason === 'string'
          ? (() => {
              const normalized = pauseReason.trim().toLowerCase();
              return normalized === 'auto' || normalized === 'manual' ? normalized : null;
            })()
          : null;

      // CIE-015: Low battery threshold defense (<= 15%)
      // If powerSaveMode is explicitly provided, respect it.
      // Additionally, if batteryLevel is <= 15%, automatically enforce powerSaveMode = true
      // to guarantee viewers (Web tracker.html, Android, iOS) display power saving and delayed update alerts
      // even if older mobile clients omitted the flag.
      const isLowBattery =
        typeof batteryLevel === 'number' &&
        Number.isFinite(batteryLevel) &&
        batteryLevel >= 0 &&
        batteryLevel <= 15;
      const effectivePowerSave =
        (typeof powerSaveMode === 'boolean' ? powerSaveMode : false) || isLowBattery;

      sessionData.isPaused = resolvedIsPaused;
      sessionData.pauseReason = resolvedPauseReason;

      if (resolvedIsPaused) {
        // Freeze trail and anchor coordinates at the last valid pre-pause location so stationary GPS
        // drift during auto-pause or manual pause never plots zig-zag lines on viewers.
        if (!Array.isArray(sessionData.path)) {
          sessionData.path = [];
        }
        const prevLat = parseCoordinate(sessionData.lastLocation?.lat);
        const prevLng = parseCoordinate(sessionData.lastLocation?.lng ?? sessionData.lastLocation?.lon);
        const hasPrevAnchor = prevLat !== null && prevLng !== null && isValidLatLng(prevLat, prevLng);
        const resolvedBattery =
          typeof batteryLevel === 'number' && Number.isFinite(batteryLevel)
            ? batteryLevel
            : sessionData.lastLocation?.batteryLevel;

        sessionData.lastLocation = {
          lat: hasPrevAnchor ? prevLat : numLat,
          lng: hasPrevAnchor ? prevLng : numLng,
          batteryLevel: resolvedBattery,
          speed: 0,
          heading: null,
          isPaused: true,
          pauseReason: resolvedPauseReason,
          powerSaveMode: effectivePowerSave,
          timestamp: timestamp || new Date().toISOString(),
        };
      } else {
        const { path, heading: resolvedHeading, isJumpFiltered } = appendPathPoint(
          sessionData.path,
          numLat,
          numLng,
          heading,
          sessionData.lastLocation?.timestamp,
          timestamp,
        );
        sessionData.path = path;

        const validSpeed =
          typeof speed === 'number' && Number.isFinite(speed) && speed >= 0
            ? Math.round(speed * 10) / 10
            : null;

        const validHeading =
          resolvedHeading !== null
            ? resolvedHeading
            : typeof heading === 'number' && Number.isFinite(heading) && heading >= 0 && heading <= 360
            ? Math.round(heading * 10) / 10
            : null;

        if (isJumpFiltered && sessionData.lastLocation) {
          console.warn(`[location] Implausible GPS jump filtered for session ${sessionId}: lat=${numLat}, lng=${numLng}`);
          // Maintain last known valid coordinates on map while updating device battery & freshness
          sessionData.lastLocation = {
            ...sessionData.lastLocation,
            batteryLevel: typeof batteryLevel === 'number' && Number.isFinite(batteryLevel) ? batteryLevel : sessionData.lastLocation.batteryLevel,
            isPaused: false,
            pauseReason: null,
            powerSaveMode: effectivePowerSave,
            timestamp: timestamp || new Date().toISOString(),
          };
        } else {
          // Only an accepted GPS fix carries its sample time. Legacy "timestamp" can
          // be the upload time, including keepalives that repeat an old position.
          const sampledAtMs = request.body?.sampledAtMs;
          sessionData.lastLocation = {
            ...(Number.isSafeInteger(sampledAtMs) && sampledAtMs > 0 && sampledAtMs <= Date.now() + 5_000
              ? { sampledAtMs } : {}),
            lat: numLat,
            lng: numLng,
            batteryLevel,
            speed: validSpeed,
            heading: validHeading,
            isPaused: false,
            pauseReason: null,
            powerSaveMode: effectivePowerSave,
            timestamp: timestamp || new Date().toISOString(),
          };
        }
      }

      // Calculate remaining TTL directly from sessionData.expiresAt.
      // Every session created via start.ts stores `expiresAt` as an ISO8601 string.
      // Deriving remaining seconds directly from the stored timestamp eliminates a separate network roundtrip
      // to redis.ttl on every single location POST (saving 20-50ms latency inside Vercel serverless).
      // The record lives an hour past the limit; a write must not cut that hour off.
      let remainingTtlSeconds = deriveSessionTtlSeconds(sessionData);
      if (remainingTtlSeconds > 0) remainingTtlSeconds += TIME_LIMIT_VIEW_BUFFER_SECONDS;

      // Defensive fallback: If expiresAt was absent or clock skew caused <= 0, query redis.ttl
      if (remainingTtlSeconds <= 0) {
        const queriedTtl = await redis.ttl(`session:${sessionId}`);
        if (queriedTtl === -2 || queriedTtl === 0) {
          return response.status(404).json({ error: 'Session expired' });
        }
        remainingTtlSeconds = queriedTtl > 0 ? queriedTtl : 60;
      }

      // CIE-017 / V1.9.3 M-1: Persist updated session state and count non-stale active viewers
      // in a SINGLE atomic network roundtrip via multi() using read-only zCount(cutoff, upperBound).
      // Ping already prunes expired viewers and sets viewersKey TTL, avoiding redundant Redis
      // write mutations (zRemRangeByScore) on every 5s location push ($0/mo Upstash budget).
      let rawViewerCount: unknown;
      let rawRiders: unknown;
      const rosterKey = pairedRosterKey(sessionData);
      const viewersKey = `session:${sessionId}:viewers`;
      const nowMs = Date.now();
      const cutoff = nowMs - STALE_VIEWER_WINDOW_MS;
      const upperBound = nowMs + 86_400_000;

      if (typeof redis.multi === 'function') {
        const multi = redis.multi();
        if (sessionData.liveRide) {
          if (typeof multi.eval !== 'function') return response.status(503).json({ code: 'REDIS_UNAVAILABLE' });
          if (sessionData.status !== 'active') return response.status(409).json({ code: 'LIVE_SESSION_CHANGED' });
          queuePairedUpdate(multi, sessionId, sessionData.liveRide.groupId, sessionDataStr, JSON.stringify(sessionData));
        } else {
          multi.set(`session:${sessionId}`, JSON.stringify(sessionData), {
            EX: remainingTtlSeconds,
          });
        }
        multi.zCount(viewersKey, cutoff, upperBound);
        // One extra command on the existing host update. No idle group polling.
        if (rosterKey) multi.hLen(rosterKey);
        try {
          const results = await multi.exec();
          if (sessionData.liveRide && results[0] === -1) {
            return response.status(410).json({ code: 'LIVE_GROUP_GONE' });
          }
          if (sessionData.liveRide && results[0] === 0) {
            return response.status(409).json({ code: 'LIVE_SESSION_CHANGED' });
          }
          // results[1] = result of zCount (active non-stale viewers count)
          rawViewerCount = results?.[1];
          rawRiders = results?.[2];
        } catch (execErr) {
          // node-redis rejects the whole exec() when any queued command errors, but Redis has still
          // applied the others. If only the count failed, the location is saved: report presence as
          // unknown rather than a 500 that makes the client resend. Anything else is a real failure.
          const onlyCountFailed =
            execErr instanceof MultiErrorReply && !execErr.errorIndexes.includes(0);
          if (!onlyCountFailed) throw execErr;
          if (sessionData.liveRide && (execErr.replies[0] as unknown) === -1) {
            return response.status(410).json({ code: 'LIVE_GROUP_GONE' });
          }
          if (sessionData.liveRide && (execErr.replies[0] as unknown) === 0) {
            return response.status(409).json({ code: 'LIVE_SESSION_CHANGED' });
          }
          rawViewerCount = execErr.replies[1];
          rawRiders = execErr.replies[2];
        }
      } else {
        if (sessionData.liveRide) return response.status(503).json({ code: 'REDIS_UNAVAILABLE' });
        await redis.set(`session:${sessionId}`, JSON.stringify(sessionData), { EX: remainingTtlSeconds });
        try {
          rawViewerCount = await redis.zCount(viewersKey, cutoff, upperBound);
        } catch (viewerErr) {
          console.error('Active viewer count lookup error:', viewerErr);
        }
      }

      return response.status(200).json({
        success: true,
        ...resolveViewerPresence(rawViewerCount, nowMs),
        ...(rosterKey ? { liveRide: hostRelayHint(rawRiders) } : {}),
      });
    }

    return response.status(405).json({ error: 'Method Not Allowed' });

  } catch (error) {
    if (sendRedisError(response, error)) return;
    if (sendAuthError(response, error)) return;
    console.error('Error handling location:', error);
    return response.status(500).json({ error: 'Internal Server Error' });
  }
}
