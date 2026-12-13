import type express from 'express';
import type { MediaStop } from '../shared/api';
import type { PlaybackEngine } from './playbackQueue';
import { getPlaybackEngine } from './queues';
import { broadcast } from './realtime';

/**
 * "Stop all": the one way to cut media that is already playing on stream.
 *
 * Two halves. The playback queues (playbackQueue.ts) end whatever is playing in every
 * queue and drop everything waiting, so nothing queued starts a moment after the stop;
 * each queue's paused switch is left as it was; every item it cut also gets its own
 * `playback:stop`. Then `media:stop` tells `/overlay/sounds` to pause every sound and TTS
 * line it started and `/overlay/clips` to stop everything it is playing, including a
 * video waiting for the screen. Nothing is stored: a source that loads after the stop has
 * nothing to stop, and a restart has nothing to restore.
 *
 * Anything an Action schedules after the stop (a step with a later `delayMs`) still runs.
 */
export function stopAllMedia(nowMs = Date.now(), engine: PlaybackEngine = getPlaybackEngine()): MediaStop {
  engine.stopAll();
  const payload: MediaStop = { stoppedAt: new Date(nowMs).toISOString() };
  broadcast('media:stop', payload);
  return payload;
}

/**
 * Operator-only: a POST under /api that is not on the overlay token's allowlists, so a
 * browser source can obey a stop but never send one.
 */
export function registerMediaStopRoutes(app: express.Express) {
  app.post('/api/media/stop', (_request, response) => {
    response.json(stopAllMedia());
  });
}
