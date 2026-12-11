import type express from 'express';
import type { MediaStop } from '../shared/api';
import { broadcast } from './realtime';

/**
 * "Stop all": the one way to cut media that is already playing on stream.
 *
 * Sounds (`sound:play`) and clips (`media:play`) are fire-and-forget broadcasts; until
 * this there was no way to take one back. `media:stop` tells `/overlay/sounds` to pause
 * every sound it started and `/overlay/clips` to stop what is playing and drop both of
 * its queues. Nothing is stored: a source that loads after the stop has nothing to
 * stop, and a restart has nothing to restore.
 *
 * It stops media only. TTS, text banners and anything an Action schedules after the
 * stop (a step with a later `delayMs`) still run.
 */
export function stopAllMedia(nowMs = Date.now()): MediaStop {
  const payload: MediaStop = { stoppedAt: new Date(nowMs).toISOString() };
  broadcast('media:stop', payload);
  return payload;
}

/**
 * Operator-only: a POST under /api that is not on the overlay token's GET allowlist,
 * so a browser source can obey a stop but never send one.
 */
export function registerMediaStopRoutes(app: express.Express) {
  app.post('/api/media/stop', (_request, response) => {
    response.json(stopAllMedia());
  });
}
