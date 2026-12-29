/**
 * A live share's time limit (`expiresAt`) is when sharing stops, not when its record goes.
 *
 * The record used to expire at the limit itself. Viewers then read a 404, which shipped apps show
 * as "missing", and the phone's own `expired` stop always arrived too late to be stored. So the
 * record now outlives the limit by the same hour a manual stop keeps, and from the limit on it
 * reads as stopped by its time limit. Location writes and stops after the limit are still refused
 * exactly as before, so nothing can extend or reopen the share.
 */
export const TIME_LIMIT_VIEW_BUFFER_SECONDS = 3600;
export const TIME_LIMIT_STOP_REASON = 'Sharing time limit reached. The ride may still be going.';

/** The share's time limit in epoch ms, or null when the record has none. */
export function timeLimitMs(session: { expiresAt?: unknown } | null | undefined): number | null {
  if (!session || typeof session.expiresAt !== 'string') return null;
  const ms = Date.parse(session.expiresAt);
  return Number.isFinite(ms) ? ms : null;
}

export function isPastTimeLimit(session: { expiresAt?: unknown } | null | undefined, nowMs = Date.now()): boolean {
  const limit = timeLimitMs(session);
  return limit !== null && nowMs >= limit;
}

export function hasEnded(session: { status?: unknown; endedAt?: unknown } | null | undefined): boolean {
  return session?.status === 'stopped' || session?.status === 'ended' || Boolean(session?.endedAt);
}

/**
 * The record as viewers, pings and the watcher inbox must see it. A share that ended first keeps
 * its own stop; one still active at its limit reads as stopped by the limit, at the limit.
 */
export function effectiveSession<T extends Record<string, any>>(session: T, nowMs = Date.now()): T {
  if (hasEnded(session) || !isPastTimeLimit(session, nowMs)) return session;
  return {
    ...session,
    status: 'stopped',
    stopKind: 'expired',
    stopReason: TIME_LIMIT_STOP_REASON,
    endedAt: new Date(timeLimitMs(session)!).toISOString(),
  };
}
