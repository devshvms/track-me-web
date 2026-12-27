/**
 * TASK-474 (SCOPE_1.9.8 §14.1): `live_watch_locate` carries the watch view (a/b/c) and the
 * location permission result only. No session id, viewer id, coordinates or IP.
 *
 * Self-contained on purpose (the telemetry function bundles no browser files); the parity test
 * keeps these lists equal to TrackCore.LIVE_WATCH_VIEWS / LIVE_WATCH_ACCESS.
 */

export const LIVE_WATCH_VIEW_VALUES = ['a', 'b', 'c'] as const;
export const LIVE_WATCH_PERMISSION_VALUES = ['not_asked', 'granted', 'denied'] as const;

export type LiveWatchLocateProperties = {
  view: (typeof LIVE_WATCH_VIEW_VALUES)[number];
  permission: (typeof LIVE_WATCH_PERMISSION_VALUES)[number];
};

export function liveWatchLocateProperties(properties: unknown): LiveWatchLocateProperties | null {
  if (!properties || typeof properties !== 'object') return null;
  const { view, permission } = properties as Record<string, unknown>;
  if (!(LIVE_WATCH_VIEW_VALUES as readonly unknown[]).includes(view)) return null;
  if (!(LIVE_WATCH_PERMISSION_VALUES as readonly unknown[]).includes(permission)) return null;
  return { view, permission } as LiveWatchLocateProperties;
}
