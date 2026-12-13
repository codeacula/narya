import React from 'react';
import type { ClipButton, MediaPlayback, MediaStop, PlaybackStop } from '../shared/api';
import { belongsToQueueItem } from '../shared/queueIds';
import { queueAcker } from './queueAck';
import { getClipButtons } from './services/dashboard';
import { useSocket } from './realtime';
import { useLoadOnce } from './loadOnce';

/** Curated clip buttons for the tablet Media panel, with their load state (see useLoadOnce). */
export function useClipButtons() {
  return useLoadOnce<ClipButton>(getClipButtons, 'Could not load clip buttons');
}

/** Metadata should always be positive, but a safe ratio keeps malformed videos visible. */
export function videoAspectRatio(width: number, height: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return 16 / 9;
  return width / height;
}

type VideoLayout = {
  itemId: string;
  aspectRatio: number;
};

type ClipFrameStyle = React.CSSProperties & {
  '--clip-aspect': number;
  '--clip-width-from-height': string;
};

/** True once playback has reached the item's play limit. No limit never stops. */
export function passedPlayLimit(currentTimeSeconds: number, limitMs: number | undefined): boolean {
  return Boolean(limitMs) && currentTimeSeconds * 1000 >= (limitMs as number);
}

/**
 * What /overlay/clips is playing.
 *
 * The playback queues (server) decide order: each queue sends its next item only when
 * the last one ended, and only one queued video is on screen at a time. So the overlay
 * is a player, not a queue: everything that arrives plays at once, side by side (an
 * alert's sound over a clip), and each item is reported finished when it ends.
 *
 * The one exception is the screen. A video that arrives while another video is still
 * on screen waits for it (`held`), because two clips cannot share the frame. Queued
 * videos never collide with each other while the overlay acks them; this only happens
 * with a video from outside the queues (a tablet clip pad, an Action with no queue, a
 * Settings test), or a long clip of unknown length that outlived its queue timeout.
 */
export type ClipScreen = {
  /** Playing now: any number of sounds and at most one video, in arrival order. */
  playing: MediaPlayback[];
  /** Videos waiting for the one on screen to end. */
  held: MediaPlayback[];
  /** Ids already received, newest last, so a replayed socket event cannot play twice. */
  seen: string[];
};

export type ClipScreenEvent =
  | { type: 'play'; item: MediaPlayback }
  /** It ended, errored, was refused by play(), or reached its play limit. */
  | { type: 'done'; id: string }
  /** `media:stop` ("Stop all"): everything stops, and nothing held plays. */
  | { type: 'stop' }
  /** `playback:stop`: the queue cut one item (Skip, Stop all, queue deleted). */
  | { type: 'stop-item'; itemId: string };

export const EMPTY_CLIP_SCREEN: ClipScreen = { playing: [], held: [], seen: [] };

/** How many received ids are remembered for duplicate delivery. */
export const CLIP_SEEN_LIMIT = 100;
/** Cap on videos waiting for the screen, so a pad storm cannot grow it without bound. */
export const MAX_HELD_VIDEOS = 20;

const isVideo = (item: MediaPlayback) => item.kind === 'video';

/** After the video on screen left: the oldest held video takes the screen. */
function promote(playing: MediaPlayback[], held: MediaPlayback[]): Pick<ClipScreen, 'playing' | 'held'> {
  if (held.length === 0 || playing.some(isVideo)) return { playing, held };
  return { playing: [...playing, held[0]!], held: held.slice(1) };
}

export function nextClipScreen(state: ClipScreen, event: ClipScreenEvent): ClipScreen {
  switch (event.type) {
    case 'play': {
      const { item } = event;
      if (state.seen.includes(item.id)) return state;
      const seen = [...state.seen, item.id].slice(-CLIP_SEEN_LIMIT);
      if (isVideo(item) && state.playing.some(isVideo)) {
        if (state.held.length >= MAX_HELD_VIDEOS) {
          console.warn(`Clips: ${MAX_HELD_VIDEOS} videos already waiting for the screen, dropping ${item.src}${item.actor ? ` from ${item.actor}` : ''}.`);
          return { ...state, seen };
        }
        return { ...state, held: [...state.held, item], seen };
      }
      return { ...state, playing: [...state.playing, item], seen };
    }
    case 'done': {
      const playing = state.playing.filter(item => item.id !== event.id);
      if (playing.length === state.playing.length) return state;
      return { ...state, ...promote(playing, state.held) };
    }
    case 'stop':
      return state.playing.length === 0 && state.held.length === 0 ? state : { ...state, playing: [], held: [] };
    case 'stop-item': {
      const keep = (item: MediaPlayback) => !belongsToQueueItem(item.queueItemId, event.itemId);
      const playing = state.playing.filter(keep);
      const held = state.held.filter(keep);
      if (playing.length === state.playing.length && held.length === state.held.length) return state;
      return { ...state, ...promote(playing, held) };
    }
  }
}

/**
 * /overlay/clips: plays every `media:play` as it arrives, obeys `media:stop` and
 * `playback:stop`, and reports each queued item finished (once) when it ends.
 */
export function useClipPlayer() {
  const [screen, dispatch] = React.useReducer(nextClipScreen, EMPTY_CLIP_SCREEN);

  useSocket<MediaPlayback>('media:play', React.useCallback((item) => {
    dispatch({ type: 'play', item });
  }, []));

  useSocket<MediaStop>('media:stop', React.useCallback(() => {
    dispatch({ type: 'stop' });
  }, []));

  useSocket<PlaybackStop>('playback:stop', React.useCallback((payload) => {
    if (payload?.itemId) dispatch({ type: 'stop-item', itemId: payload.itemId });
  }, []));

  const onDone = React.useCallback((item: MediaPlayback) => {
    dispatch({ type: 'done', id: item.id });
    queueAcker.ack(item.queueItemId);
  }, []);

  return { playing: screen.playing, onDone };
}

/**
 * Plays one media item. Mount it per item (keyed by id); unmounting it is what stops it.
 *
 * Autoplay: OBS browser sources run with --autoplay-policy=no-user-gesture-required,
 * so audible playback starts on its own. A plain browser tab may reject play() until
 * the page is clicked; that counts as done, so the queue moves on rather than wedging.
 */
export function ClipStage({ item, onDone }: { item: MediaPlayback; onDone: (item: MediaPlayback) => void }) {
  const mediaRef = React.useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const [videoLayout, setVideoLayout] = React.useState<VideoLayout | null>(null);

  React.useEffect(() => {
    const element = mediaRef.current;
    if (!element) return;
    // Unmounted (stopped) before play() settled: removing the element rejects it, and
    // that is not the item failing.
    let mounted = true;
    element.volume = Math.max(0, Math.min(1, item.volume));
    element.currentTime = 0;
    void element.play().catch((error: unknown) => {
      if (!mounted) return;
      console.error(`Clips: could not play ${item.src}:`, error);
      onDone(item);
    });
    return () => { mounted = false; };
  }, [item, onDone]);

  const finish = () => { onDone(item); };
  // The asset's play limit: stop and report done once playback passes it. timeupdate
  // fires a few times a second, so the cut lands within ~250 ms.
  const limitMs = item.maxDurationMs;
  const enforceLimit = limitMs
    ? (event: React.SyntheticEvent<HTMLMediaElement>) => {
      const element = event.currentTarget;
      if (!passedPlayLimit(element.currentTime, limitMs)) return;
      element.pause();
      finish();
    }
    : undefined;

  if (item.kind === 'audio') {
    return (
      <audio
        ref={el => { mediaRef.current = el; }}
        src={item.src}
        onTimeUpdate={enforceLimit}
        onEnded={finish}
        onError={finish}
      />
    );
  }

  const aspectRatio = videoLayout?.itemId === item.id ? videoLayout.aspectRatio : null;
  const frameStyle: ClipFrameStyle | undefined = aspectRatio === null ? undefined : {
    '--clip-aspect': aspectRatio,
    '--clip-width-from-height': `${aspectRatio * 82}vh`,
  };

  // The glow and highlight are pseudo-elements, which <video> cannot carry, so
  // the clip plays inside a wrapper that draws them around it.
  return (
    <div
      className={`clip-frame${aspectRatio === null ? '' : ' clip-frame-ready'}`}
      style={frameStyle}
    >
      <video
        ref={el => { mediaRef.current = el; }}
        className="clip-video"
        src={item.src}
        playsInline
        onLoadedMetadata={event => {
          setVideoLayout({
            itemId: item.id,
            aspectRatio: videoAspectRatio(event.currentTarget.videoWidth, event.currentTarget.videoHeight),
          });
        }}
        onTimeUpdate={enforceLimit}
        onEnded={finish}
        onError={finish}
      />
    </div>
  );
}
