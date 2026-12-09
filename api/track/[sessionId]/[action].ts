import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  handleTrackLocation,
  VIEWER_VISIBLE_FIELDS,
} from '../../../lib/track/location-handler';
import { handleTrackPing } from '../../../lib/track/ping-handler';
import { handleTrackStop } from '../../../lib/track/stop-handler';

export { VIEWER_VISIBLE_FIELDS };

/**
 * Resolves the single action segment (`location`, `ping`, or `stop`) under
 * `/api/track/:sessionId/:action`, consolidating three Vercel functions into one
 * slot (`9/12 -> 7/12` Hobby functions) without altering public routes or contracts.
 */
export function extractTrackAction(request: VercelRequest): string | undefined {
  const raw = request.query?.action ?? request.query?.['...action'];
  if (typeof raw === 'string') {
    return raw.trim() || undefined;
  }
  if (Array.isArray(raw)) {
    if (raw.length === 1 && typeof raw[0] === 'string') {
      return raw[0].trim() || undefined;
    }
    return undefined;
  }
  if (raw === undefined && typeof request.url === 'string') {
    const pathname = request.url.split(/[?#]/, 1)[0];
    const match = /^\/api\/track\/[^/]+\/([^/]+)\/?$/.exec(pathname);
    if (match?.[1]) {
      try {
        return decodeURIComponent(match[1]).trim() || undefined;
      } catch {
        return match[1].trim() || undefined;
      }
    }
  }
  return undefined;
}

export default async function handler(
  request: VercelRequest,
  response: VercelResponse,
) {
  switch (extractTrackAction(request)) {
    case 'location':
      return handleTrackLocation(request, response);
    case 'ping':
      return handleTrackPing(request, response);
    case 'stop':
      return handleTrackStop(request, response);
    default:
      console.error('Unmatched track session action route', {
        url: request.url,
        query: request.query,
      });
      return response.status(404).json({ error: 'Not Found' });
  }
}
