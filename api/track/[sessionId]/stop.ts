import type { VercelRequest, VercelResponse } from '@vercel/node';
import { readGroup } from '../../../lib/group/store';
import { stopPair, stopSessionOnly } from '../../../lib/track/paired-session';
import { getTrackRedisClient, sendRedisError } from '../../../lib/redis';
import { captureTelemetryEvent } from '../../../lib/posthog';
import { AuthError, requireUser, sendAuthError } from '../../../lib/auth';
import { deriveSessionTtlSeconds } from './location';
import { parseTimestampMs } from '../../../lib/track/duration';
import { absoluteUrl } from '../../../lib/http';
import { db, messaging } from '../../../lib/firebase';
import { dispatchTrustedWatcherTripEndedNotifications } from '../../../lib/track/watchers';
import { isPastTimeLimit } from '../../../lib/track/time-limit';

export const MAX_STOP_REASON_LENGTH = 256;
export const DEFAULT_STOP_REASON = 'The rider has ended this live trip.';
export const DEFAULT_AUTO_DWELL_STOP_REASON = 'Trip auto-ended after extended stillness.';
export const DEFAULT_EXPIRED_STOP_REASON = 'Sharing time limit elapsed.';
export const STOP_KINDS = ['rider_confirmed', 'auto_dwell_ended', 'expired'] as const;
export type StopKind = (typeof STOP_KINDS)[number];
export const MIN_POST_RIDE_BUFFER_SECONDS = 3600; // 1 hour post-ride viewing buffer
export const MAX_SESSION_TTL_SECONDS = 86400; // 24 hours max session retention

export function normalizeStopKind(rawStopKind: unknown, rawStopReason?: unknown): StopKind {
  if (typeof rawStopKind === 'string') {
    const clean = rawStopKind.trim().toLowerCase();
    if (clean === 'rider_confirmed' || clean === 'auto_dwell_ended' || clean === 'expired') {
      return clean;
    }
  }
  if (typeof rawStopReason === 'string' && rawStopReason.trim().length > 0) {
    const reason = rawStopReason.trim();
    if (/auto[- ]?end|stillness|dwell/i.test(reason)) {
      return 'auto_dwell_ended';
    }
    if (/time limit|sharing limit|time elapsed|session expired/i.test(reason)) {
      return 'expired';
    }
  }
  return 'rider_confirmed';
}

export function defaultStopReasonForKind(stopKind: StopKind): string {
  if (stopKind === 'auto_dwell_ended') return DEFAULT_AUTO_DWELL_STOP_REASON;
  if (stopKind === 'expired') return DEFAULT_EXPIRED_STOP_REASON;
  return DEFAULT_STOP_REASON;
}

export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  if (request.method !== 'POST') {
    return response.status(405).json({ error: 'Method Not Allowed' });
  }

  const { sessionId } = request.query;

  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return response.status(400).json({ error: 'Missing or invalid sessionId' });
  }

  const cleanSessionId = sessionId.trim();

  try {
    const decoded = await requireUser(request);
    const redis = await getTrackRedisClient();
    
    const sessionDataStr = await redis.get(`session:${cleanSessionId}`);
    if (!sessionDataStr) {
      return response.status(404).json({ error: 'Session not found or already expired' });
    }
    const { stopReason, stopKind, notifyWatchersOnEnd, distanceKm } = request.body || {};

    const sessionData = JSON.parse(sessionDataStr);
    // The limit already ended it: a late stop must not rewrite, extend or reopen the record.
    // Before the record outlived the limit this was a missing key, so the answer is unchanged.
    if (isPastTimeLimit(sessionData)) {
      return response.status(404).json({ error: 'Session not found or already expired' });
    }
    if ((sessionData.liveRide || sessionData.ownerUid) && sessionData.ownerUid !== decoded.uid) {
      throw new AuthError(403, 'Forbidden. You do not own this live share session.');
    }

    const resolvedStopKind = normalizeStopKind(stopKind, stopReason);
    const resolvedNotifyOnEnd = sessionData.notifyWatchersOnEnd === true &&
      notifyWatchersOnEnd !== false && stopKind === 'rider_confirmed' &&
      sessionData.status !== 'stopped';
    sessionData.status = 'stopped';
    sessionData.stopKind = resolvedStopKind;
    sessionData.notifyWatchersOnEnd = resolvedNotifyOnEnd;
    const rawReason = typeof stopReason === 'string'
      ? stopReason.replace(/<[^>]*>/g, '').replace(/[\r\n\t]+/g, ' ').trim()
      : '';
    sessionData.stopReason = rawReason.length > 0
      ? rawReason.slice(0, MAX_STOP_REASON_LENGTH)
      : defaultStopReasonForKind(resolvedStopKind);
    sessionData.endedAt = sessionData.endedAt || new Date().toISOString();

    const parsedStart = parseTimestampMs(sessionData.startedAt);
    const startTimestamp = parsedStart ?? (Date.now() - (sessionData.initialDuration || 0) * 60 * 1000);
    const elapsedMinutes = Math.max(0, (Date.now() - startTimestamp) / (1000 * 60));
    const elapsedHours = Math.round((elapsedMinutes / 60) * 100) / 100;

    // POST-RIDE VIEWING BUFFER:
    // When a trip completes or is stopped by the rider, viewers frequently inspect the share link
    // shortly after arrival. Retain the stopped session for at least 1 hour (3600s) or until the
    // original scheduled expiration (whichever is greater, capped at 24 hours), avoiding premature
    // session expiration if the rider stopped sharing near the end of their duration.
    let remainingTtl = deriveSessionTtlSeconds(sessionData);
    if (remainingTtl <= 0) {
      const queriedTtl = await redis.ttl(`session:${cleanSessionId}`);
      if (queriedTtl > 0) remainingTtl = queriedTtl;
    }
    const finalTtl = Math.min(MAX_SESSION_TTL_SECONDS, Math.max(remainingTtl, MIN_POST_RIDE_BUFFER_SECONDS));

    if (sessionData.liveRide) {
      if (JSON.parse(sessionDataStr).status === 'stopped') {
        return response.status(200).json({ success: true, message: 'Sharing stopped' });
      }
      const group = await readGroup(sessionData.liveRide.groupId);
      const bound = group && group.liveSessionId === cleanSessionId && group.ownerUid === decoded.uid &&
        group.groupId === sessionData.liveRide.groupId && group.tokenHash && group.joinCode;
      const result = bound
        ? await stopPair(group, sessionDataStr, JSON.stringify(sessionData), finalTtl)
        : await stopSessionOnly(cleanSessionId, sessionDataStr, JSON.stringify(sessionData), finalTtl);
      if (result !== 1) return response.status(409).json({ code: 'LIVE_SESSION_CHANGED' });
      if (elapsedHours > 0) {
        try { await redis.incrByFloat('stats:total_hours', elapsedHours); } catch { /* best effort */ }
      }
    } else {
      // Pipelined Redis persistence:
      // Execute state update, stats increment, and viewers set cleanup in a single roundtrip via multi()
      // when available, reducing serverless invocation time and defending free-tier Redis quotas.
      try {
        if (typeof redis.multi === 'function') {
          const multi = redis.multi();
          multi.set(`session:${cleanSessionId}`, JSON.stringify(sessionData), {
            EX: finalTtl,
          });
          if (elapsedHours > 0) {
            multi.incrByFloat('stats:total_hours', elapsedHours);
          }
          multi.del(`session:${cleanSessionId}:viewers`);
          await multi.exec();
        } else {
          await redis.set(`session:${cleanSessionId}`, JSON.stringify(sessionData), {
            EX: finalTtl,
          });
          if (elapsedHours > 0) {
            await redis.incrByFloat('stats:total_hours', elapsedHours);
          }
          await redis.del(`session:${cleanSessionId}:viewers`);
        }
      } catch (pipelineErr) {
        console.error('Error saving stopped session in pipeline, falling back:', pipelineErr);
        await redis.set(`session:${cleanSessionId}`, JSON.stringify(sessionData), {
          EX: finalTtl,
        });
        try {
          await redis.del(`session:${cleanSessionId}:viewers`);
        } catch (_) {}
      }
    }

    let notifiedWatchersOnEndCount = 0;
    const sessionWatcherUids = Array.isArray(sessionData.watcherUids) ? sessionData.watcherUids : [];
    if (sessionWatcherUids.length > 0 && sessionData.ownerUid) {
      try {
        const parsedDistanceKm = typeof distanceKm === 'number' && Number.isFinite(distanceKm) && distanceKm >= 0
          ? distanceKm
          : null;
        const shareUrl = absoluteUrl(request, `/live/${cleanSessionId}`);
        notifiedWatchersOnEndCount = await dispatchTrustedWatcherTripEndedNotifications({
          ownerUid: sessionData.ownerUid,
          riderName: typeof sessionData.username === 'string' && sessionData.username.trim()
            ? sessionData.username.trim()
            : 'Rider',
          sessionId: cleanSessionId,
          shareUrl,
          stopKind: resolvedStopKind,
          notifyWatchersOnEnd: resolvedNotifyOnEnd,
          elapsedMinutes,
          distanceKm: parsedDistanceKm,
          watcherUids: sessionWatcherUids,
          db,
          messaging,
          redis,
        });
      } catch (watchErr) {
        console.error('Trusted watcher trip-ended dispatch failed safely:', watchErr);
      }
    }

    if (!sessionData.liveRide) await captureTelemetryEvent(cleanSessionId, 'web_live_share_session_stopped', {
      sessionId: cleanSessionId,
      session_id: cleanSessionId,
      username: sessionData.username,
      stopKind: resolvedStopKind,
      stop_kind: resolvedStopKind,
      stopReason: sessionData.stopReason,
      notifyWatchersOnEnd: resolvedNotifyOnEnd,
      notifiedWatchersOnEndCount,
      initialDurationMinutes: sessionData.initialDuration,
      actualDurationMinutes: Math.round(elapsedMinutes * 10) / 10,
    });

    return response.status(200).json({ success: true, message: 'Sharing stopped' });

  } catch (error) {
    if (sendRedisError(response, error)) return;
    if (sendAuthError(response, error)) return;
    console.error('Error stopping session:', error);
    return response.status(500).json({ error: 'Internal Server Error' });
  }
}
