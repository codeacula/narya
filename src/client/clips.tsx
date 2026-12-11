import React from 'react';
import type { ClipButton, MediaPlayback, MediaStop } from '../shared/api';
import { advanceHead, enqueueUnique } from './queue';
import { getClipButtons } from './services/dashboard';
import { useSocket } from './realtime';
import { useLoadOnce } from './loadOnce';

/** Curated clip buttons for the tablet Media panel, with their load state (see useLoadOnce). */
export function useClipButtons() {
  return useLoadOnce<ClipButton>(getClipButtons, 'Could not load clip buttons');
}

/** Cap so a redeem storm can't grow the queue without bound. */
const MAX_QUEUE = 20;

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

/** Append unless the id is already queued — a replayed socket event must not double-play. */
export function enqueue(queue: MediaPlayback[], item: MediaPlayback): MediaPlayback[] {
  // The viewer already spent their points and EventSub recorded the redeem, so
  // a silent drop looks like a broken clip. Say so where the operator can see it.
  return enqueueUnique(
    queue,
    item,
    MAX_QUEUE,
    `Clips: queue is full (${MAX_QUEUE}), dropping ${item.src}${item.actor ? ` from ${item.actor}` : ''}.`,
  );
}

/**
 * Drop the head, but only if `id` still names it. A failing file can both reject
 * play() and fire the element's error event; without this check the two
 * completions would drop two items and swallow the redeem behind the bad one.
 */
export function advance(queue: MediaPlayback[], id: string): MediaPlayback[] {
  return advanceHead(queue, id);
}

/**
 * Audio and video queue independently, and both drain at once.
 *
 * Only video is visually exclusive — two clips cannot share the screen, so they
 * must serialize. Sound has no such constraint, and one shared queue would make an
 * alert fanfare wait out whatever clip happened to be playing. Alerts used to have
 * their own overlay and never queued behind redeems; keeping the two lanes separate
 * preserves that now that both arrive on `media:play`.
 *
 * Each lane is still one-at-a-time, so a redeem storm cannot stack ten sounds on
 * top of each other.
 */
export type MediaLanes = { audio: MediaPlayback[]; video: MediaPlayback[] };

export type MediaLaneEvent =
  | { type: 'play'; item: MediaPlayback }
  | { type: 'finished'; id: string }
  /** `media:stop` ("stop all"): what is playing stops, and nothing queued behind it plays. */
  | { type: 'stop' };

export const EMPTY_MEDIA_LANES: MediaLanes = { audio: [], video: [] };

export function nextMediaLanes(lanes: MediaLanes, event: MediaLaneEvent): MediaLanes {
  switch (event.type) {
    case 'play':
      return event.item.kind === 'audio'
        ? { ...lanes, audio: enqueue(lanes.audio, event.item) }
        : { ...lanes, video: enqueue(lanes.video, event.item) };
    // The id alone identifies the lane's head, so a completion can be applied to both
    // without a kind: only the lane actually holding that id advances.
    case 'finished': {
      const audio = advance(lanes.audio, event.id);
      const video = advance(lanes.video, event.id);
      return audio === lanes.audio && video === lanes.video ? lanes : { audio, video };
    }
    // Emptying both lanes unmounts the playing <audio>/<video>, which is what stops it.
    case 'stop':
      return lanes.audio.length === 0 && lanes.video.length === 0 ? lanes : EMPTY_MEDIA_LANES;
  }
}

export function useMediaQueue() {
  const [{ audio, video }, dispatch] = React.useReducer(nextMediaLanes, EMPTY_MEDIA_LANES);

  useSocket<MediaPlayback>('media:play', React.useCallback((item) => {
    dispatch({ type: 'play', item });
  }, []));

  useSocket<MediaStop>('media:stop', React.useCallback(() => {
    dispatch({ type: 'stop' });
  }, []));

  const onFinished = React.useCallback((id: string) => {
    dispatch({ type: 'finished', id });
  }, []);

  return {
    current: video[0] ?? null,
    currentAudio: audio[0] ?? null,
    depth: audio.length + video.length,
    onFinished,
  };
}

/**
 * Plays one media item at a time. Renders nothing when idle so the browser
 * source stays fully transparent.
 *
 * Autoplay: OBS browser sources run with --autoplay-policy=no-user-gesture-required,
 * so audible playback starts on its own. A plain browser tab may reject play()
 * until the page is clicked; we advance past the item rather than wedge the queue.
 */
export function ClipStage({ item, onFinished }: { item: MediaPlayback | null; onFinished: (id: string) => void }) {
  const mediaRef = React.useRef<HTMLVideoElement | HTMLAudioElement | null>(null);
  const [videoLayout, setVideoLayout] = React.useState<VideoLayout | null>(null);

  React.useEffect(() => {
    const element = mediaRef.current;
    if (!item || !element) return;
    element.volume = Math.max(0, Math.min(1, item.volume));
    element.currentTime = 0;
    void element.play().catch((error: unknown) => {
      console.error(`Clips: could not play ${item.src}:`, error);
      onFinished(item.id);
    });
  }, [item, onFinished]);

  if (!item) return null;

  const finish = () => { onFinished(item.id); };
  // The asset's play limit: stop and hand the lane to the next item once playback
  // passes it. timeupdate fires a few times a second, so the cut lands within ~250 ms.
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
        key={item.id}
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
      key={item.id}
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
