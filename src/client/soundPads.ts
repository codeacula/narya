import React from 'react';
import type { ClipButton, MediaAsset, MediaPlayback, MediaStop, SoundButton, SoundPlayback } from '../shared/api';
import { useSocket } from './realtime';

/**
 * The tablet's sound and clip pads: one tile per sound button and clip button, with the
 * file's length when Narya knows it, a highlight and progress bar while it plays, and a
 * "stop all" tile.
 *
 * A length is only shown when it is known (the README's "show only data Narya really
 * has"): the asset's stop-after limit (Settings → Content), the file's own duration as
 * the browser reads it from the file Narya serves, or the shorter of the two. Neither
 * known means no length on the pad, and a playing pad with no known length lights up
 * briefly with no progress bar rather than guessing one.
 */

export type PadKind = 'sound' | 'clip';

export type Pad = {
  /** Unique across both kinds (a sound and a clip button may share an id). */
  key: string;
  id: string;
  kind: PadKind;
  label: string;
  src: string;
};

/** Sounds first, then clips, each in the order the server lists them (by label). */
export function buildPads(sounds: readonly SoundButton[], clips: readonly ClipButton[]): Pad[] {
  return [
    ...sounds.map(sound => ({ key: `sound:${sound.id}`, id: sound.id, kind: 'sound' as const, label: sound.label, src: sound.filename })),
    ...clips.map(clip => ({ key: `clip:${clip.id}`, id: clip.id, kind: 'clip' as const, label: clip.label, src: clip.filename })),
  ];
}

/**
 * The stop-after limit a button for `src` plays with. Mirrors the server's
 * playLimitForSrc: the first enabled asset for that src that has a limit.
 */
export function stopAfterForSrc(
  assets: ReadonlyArray<Pick<MediaAsset, 'src' | 'enabled' | 'maxDurationMs'>>,
  src: string,
): number | null {
  const asset = assets.find(entry => entry.src === src && entry.enabled && entry.maxDurationMs !== null);
  return asset?.maxDurationMs ?? null;
}

function knownMs(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** How long the pad plays: the shorter of the file and its stop-after limit, whichever are known. */
export function padLengthMs({ fileMs, stopAfterMs }: { fileMs: number | null | undefined; stopAfterMs: number | null | undefined }): number | null {
  const file = knownMs(fileMs);
  const limit = knownMs(stopAfterMs);
  if (file !== null && limit !== null) return Math.min(file, limit);
  return file ?? limit;
}

/** "1s", "8s", "1:05". Never "0s": anything that plays at all reads at least a second. */
export function formatPadLength(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** How long a pad with no known length stays lit after it starts. No progress bar. */
export const UNKNOWN_LENGTH_HIGHLIGHT_MS = 2_000;

/** One playback the tablet saw start (its own press, or any surface's via the socket). */
export type PadPlay = {
  playbackId: string;
  src: string;
  startedAt: number;
  lengthMs: number | null;
};

/**
 * Record a playback. The same playback arrives twice (the press's response and the
 * socket broadcast carry one id), so a repeat changes nothing; a new playback of the
 * same file replaces the old one, since the overlay restarts it.
 */
export function notePadPlay(plays: readonly PadPlay[], play: PadPlay): PadPlay[] {
  if (plays.some(existing => existing.playbackId === play.playbackId)) return plays as PadPlay[];
  return [...plays.filter(existing => existing.src !== play.src), play];
}

function playEndsAt(play: PadPlay): number {
  return play.startedAt + (play.lengthMs ?? UNKNOWN_LENGTH_HIGHLIGHT_MS);
}

/** The plays still running at `now`. Returns the same array when nothing ended. */
export function livePadPlays(plays: readonly PadPlay[], now: number): PadPlay[] {
  const live = plays.filter(play => playEndsAt(play) > now);
  return live.length === plays.length ? (plays as PadPlay[]) : live;
}

/** What a pad draws: lit while its file plays, and how far along (0–1) when the length is known. */
export function padPlayFace(plays: readonly PadPlay[], src: string, now: number): { playing: boolean; progress: number | null } {
  const play = plays.find(entry => entry.src === src && playEndsAt(entry) > now);
  if (!play) return { playing: false, progress: null };
  if (play.lengthMs === null) return { playing: true, progress: null };
  return { playing: true, progress: Math.min(1, Math.max(0, (now - play.startedAt) / play.lengthMs)) };
}

/**
 * The pads `slots` tiles can show: all of them when they fit or `expanded`, otherwise
 * the first `slots - 1` and a "more" tile in the last slot.
 */
export function visiblePads<T>(pads: readonly T[], expanded: boolean, slots: number): { shown: readonly T[]; hidden: number } {
  if (expanded || pads.length <= slots) return { shown: pads, hidden: 0 };
  const shown = pads.slice(0, Math.max(0, slots - 1));
  return { shown, hidden: pads.length - shown.length };
}

// ---------------------------------------------------------------------------
// Hooks.

const durationCache = new Map<string, number | null>();
const durationWaits = new Map<string, Promise<number | null>>();
const PROBE_TIMEOUT_MS = 10_000;

/** Read a file's duration from its metadata, once per src for the page's life. */
function probeDuration(src: string): Promise<number | null> {
  if (durationCache.has(src)) return Promise.resolve(durationCache.get(src) ?? null);
  const waiting = durationWaits.get(src);
  if (waiting) return waiting;
  const probe = new Promise<number | null>(resolve => {
    if (typeof Audio === 'undefined') { resolve(null); return; }
    // An <audio> element reads an mp4's duration as well as an mp3's, and loads only
    // the metadata, not the file.
    const element = new Audio();
    let settled = false;
    const finish = (ms: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      element.removeAttribute('src');
      element.load();
      resolve(ms);
    };
    const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    element.preload = 'metadata';
    element.onloadedmetadata = () => finish(knownMs(element.duration * 1000));
    element.onerror = () => finish(null);
    element.src = src;
  }).then(ms => {
    durationCache.set(src, ms);
    durationWaits.delete(src);
    return ms;
  });
  durationWaits.set(src, probe);
  return probe;
}

/** Each file's own duration in ms, as it becomes known (absent until then, null if unreadable). */
export function useFileDurations(srcs: readonly string[]): ReadonlyMap<string, number | null> {
  const [durations, setDurations] = React.useState<ReadonlyMap<string, number | null>>(() => new Map());
  const key = srcs.join('\n');
  React.useEffect(() => {
    let cancelled = false;
    for (const src of new Set(key ? key.split('\n') : [])) {
      void probeDuration(src).then(ms => {
        if (cancelled) return;
        setDurations(current => (current.get(src) === ms && current.has(src) ? current : new Map(current).set(src, ms)));
      });
    }
    return () => { cancelled = true; };
  }, [key]);
  return durations;
}

const TICK_MS = 200;

/**
 * Which pads are playing, from this tablet's own presses and every `sound:play` /
 * `media:play` the server broadcasts (so a redeem or the dashboard lights its pad
 * too). `media:stop` clears them all. Ticks only while something is playing.
 */
export function usePadPlayback(fileDurations: ReadonlyMap<string, number | null>) {
  const [plays, setPlays] = React.useState<PadPlay[]>([]);
  const [now, setNow] = React.useState(() => Date.now());
  const durationsRef = React.useRef(fileDurations);
  durationsRef.current = fileDurations;

  const note = React.useCallback((playback: Pick<SoundPlayback, 'id' | 'src' | 'maxDurationMs'>) => {
    const startedAt = Date.now();
    const lengthMs = padLengthMs({ fileMs: durationsRef.current.get(playback.src), stopAfterMs: playback.maxDurationMs });
    setNow(startedAt);
    setPlays(current => notePadPlay(livePadPlays(current, startedAt), { playbackId: playback.id, src: playback.src, startedAt, lengthMs }));
  }, []);

  const clear = React.useCallback(() => setPlays([]), []);

  useSocket<SoundPlayback>('sound:play', note);
  useSocket<MediaPlayback>('media:play', note);
  useSocket<MediaStop>('media:stop', clear);

  const playing = plays.length > 0;
  React.useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      setPlays(current => livePadPlays(current, at));
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [playing]);

  return { plays, now, note, clear };
}
