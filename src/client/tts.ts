import React from 'react';
import type { MediaStop, PlaybackStop, TtsPlayback } from '../shared/api';
import { belongsToQueueItem } from '../shared/queueIds';
import { createRecentIds, queueAcker } from './queueAck';
import { useSocket } from './realtime';

/** The parts of an <audio> element the TTS player drives (a fake in tests). */
export type SpeechElement = {
  volume: number;
  onended: ((this: GlobalEventHandlers, ev: Event) => unknown) | null;
  onerror: OnErrorEventHandler;
  play: () => Promise<void>;
  pause: () => void;
};

export type TtsPlayerDeps = {
  /** Turns the payload into a playable element, and a release for what it holds (the blob URL). Throws on bad audio. */
  open: (payload: TtsPlayback) => { element: SpeechElement; release: () => void };
  /** Reports a queued line finished (queueAcker in the page). */
  ack: (queueItemId: string | undefined) => void;
  log?: (message: string, error: unknown) => void;
};

/**
 * What /overlay/sounds speaks. The TTS queue (server) sends one line at a time, so each
 * `tts:speak` plays as it arrives, and a queued line is reported finished when it ends,
 * errors, is refused by play(), or cannot be decoded at all. `media:stop` silences every
 * line still speaking and `playback:stop` silences the one line its queue cut; neither
 * reports anything (the queue already ended those items).
 */
export function createTtsPlayer({ open, ack, log = (message, error) => { console.error(message, error); } }: TtsPlayerDeps) {
  type Line = { payload: TtsPlayback; element: SpeechElement; release: () => void };
  const speaking = new Set<Line>();
  const seen = createRecentIds(100);

  function silence(line: Line) {
    speaking.delete(line);
    line.element.onended = null;
    line.element.onerror = null;
    line.element.pause();
    line.release();
  }

  return {
    /** Speaks the line. False when it was a replay of one already received, or could not play. */
    play(payload: TtsPlayback): boolean {
      // An older server sends no id; the part id still identifies a queued line.
      const key = payload.id || payload.queueItemId;
      if (key && !seen.add(key)) return false;
      let line: Line;
      try {
        const { element, release } = open(payload);
        line = { payload, element, release };
      } catch (error) {
        log('TTS: failed to decode audio:', error);
        ack(payload.queueItemId);
        return false;
      }
      const { element } = line;
      element.volume = Math.max(0, Math.min(1, payload.volume ?? 0.8));
      const finish = () => {
        // Only once, and never for a line that was silenced (its play() rejects then).
        if (!speaking.delete(line)) return;
        line.release();
        ack(payload.queueItemId);
      };
      element.onended = finish;
      element.onerror = finish;
      speaking.add(line);
      void element.play().catch((error: unknown) => {
        if (speaking.has(line)) log('TTS: failed to play audio:', error);
        finish();
      });
      return true;
    },
    /** `media:stop`: silence every line still speaking. Returns how many. */
    stopAll(): number {
      const count = speaking.size;
      for (const line of [...speaking]) silence(line);
      return count;
    },
    /** `playback:stop`: silence the line(s) of one queue item. Returns how many. */
    stopItem(itemId: string): number {
      let count = 0;
      for (const line of [...speaking]) {
        if (!belongsToQueueItem(line.payload.queueItemId, itemId)) continue;
        silence(line);
        count++;
      }
      return count;
    },
    size: () => speaking.size,
  };
}

function openSpeech(payload: TtsPlayback) {
  const bytes = Uint8Array.from(atob(payload.audioBase64), c => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: payload.mimeType || 'audio/wav' });
  const url = URL.createObjectURL(blob);
  return { element: new Audio(url), release: () => { URL.revokeObjectURL(url); } };
}

export function useTtsEvents() {
  const [player] = React.useState(() => createTtsPlayer({ open: openSpeech, ack: id => { queueAcker.ack(id); } }));
  useSocket<TtsPlayback>('tts:speak', React.useCallback((payload) => { player.play(payload); }, [player]));
  useSocket<MediaStop>('media:stop', React.useCallback(() => { player.stopAll(); }, [player]));
  useSocket<PlaybackStop>('playback:stop', React.useCallback((payload) => {
    if (payload?.itemId) player.stopItem(payload.itemId);
  }, [player]));
}
