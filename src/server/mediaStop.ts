import type express from 'express';
import type { MediaStop, StopAllResult } from '../shared/api';
import type { PlaybackEngine } from './playbackQueue';
import { getPlaybackEngine } from './queues';
import { broadcast } from './realtime';

/**
 * "Stop all": the one way to cut media that is already playing on stream. A hold, not a
 * clear (Code's rule, 2026-12).
 *
 * Two halves. The playback queues (playbackQueue.ts) pause every queue that is not paused
 * already (and remember that Stop all paused it), cut what each queue is playing, and
 * put that item back at the front of its queue, so it plays again from the start on
 * Resume all. Waiting items stay held. Every item it cut gets its own `playback:stop`.
 * Then `media:stop` tells `/overlay/sounds` to pause every sound and TTS line it started
 * and `/overlay/clips` to stop everything it is playing, including a video waiting for
 * the screen: that is what stops output no queue owns (tablet pads, Settings tests).
 *
 * A cut item is never fulfilled or refunded on Twitch here: it is held, and it settles
 * when it plays (or is skipped, removed or cleared) later. Resume all
 * (POST /api/queues/resume-all) resumes only the queues Stop all paused.
 *
 * Anything an Action schedules after the stop outside a queue (a step with a later
 * `delayMs` on an Action with no queue) still runs.
 */
export function stopAllMedia(nowMs = Date.now(), engine: PlaybackEngine = getPlaybackEngine()): StopAllResult {
  const { held } = engine.stopAll();
  const payload: MediaStop = { stoppedAt: new Date(nowMs).toISOString() };
  // The overlays get only the timestamp: queue names and items are operator detail.
  broadcast('media:stop', payload);
  return { ...payload, held, queues: engine.snapshot() };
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
