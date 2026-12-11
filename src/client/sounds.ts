import React from 'react';
import { useLoadOnce } from './loadOnce';
import type { MediaStop, SoundButton, SoundPlayback } from '../shared/api';
import { getSoundButtons } from './services/dashboard';
import { useSocket } from './realtime';

export const quackSoundSources = [
  '/sounds/quacks/075176_duck-quack-40345.mp3',
  '/sounds/quacks/duck-quack-112941.mp3',
  '/sounds/quacks/duck-quacking-37392.mp3',
];

/** Synthesized cue tone. Dashboard uses these for mentions, whispers, and the attention feed. */
export function playTone(freq: number, durationMs: number, volume: number) {
  const ctx = new AudioContext();
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(volume, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + durationMs / 1000);
  osc.start();
  osc.stop(ctx.currentTime + durationMs / 1000);
  osc.onended = () => void ctx.close();
}

/**
 * Two-note rise for "chat is talking to you". Louder and longer than the whisper
 * cue (520→660) it sits next to, because a mention is the one chat event the
 * operator is expected to answer — but still short enough not to talk over them.
 */
export function playMentionAlert() {
  playTone(660, 110, 0.34);
  setTimeout(() => playTone(988, 190, 0.3), 105);
}

/** Rising three-note chime, distinct from the two-note mention and whisper cues. */
export function playAttentionChime() {
  playTone(784, 90, 0.22);
  setTimeout(() => playTone(988, 90, 0.2), 95);
  setTimeout(() => playTone(1319, 160, 0.18), 195);
}

/**
 * Two-note "held for review" alert for the AutoMod queue. Deliberately lower and
 * more insistent than the attention chime so a held message reads as needs-a-decision
 * rather than nice-to-know, and distinct from the mention/whisper cues.
 */
export function playAutomodAlert() {
  playTone(587, 120, 0.26);
  setTimeout(() => playTone(880, 170, 0.24), 130);
}

/** Sound buttons for the tablet's Media panel, with their load state (see useLoadOnce). */
export function useSoundButtons() {
  return useLoadOnce<SoundButton>(getSoundButtons, 'Could not load sound buttons');
}

/** The parts of an <audio> element the sound bank drives (a fake in tests). */
export type SoundElement = {
  volume: number;
  currentTime: number;
  ontimeupdate: ((this: GlobalEventHandlers, ev: Event) => unknown) | null;
  onended: ((this: GlobalEventHandlers, ev: Event) => unknown) | null;
  play: () => Promise<void>;
  pause: () => void;
};

/**
 * What /overlay/sounds plays: each `sound:play` on an element (a preloaded one for its
 * src, or a fresh one), with the asset's play limit, and every element still sounding
 * remembered so `media:stop` can silence all of them at once.
 */
export function createSoundBank(elementFor: (src: string) => SoundElement) {
  const sounding = new Set<SoundElement>();
  return {
    play(sound: SoundPlayback): SoundElement {
      const audio = elementFor(sound.src);
      audio.volume = Math.max(0, Math.min(1, sound.volume ?? 1));
      audio.currentTime = 0;
      // Elements are reused per src, so always overwrite: a replay without a limit
      // must not inherit the last one's cut-off.
      const limitMs = sound.maxDurationMs;
      audio.ontimeupdate = limitMs
        ? () => {
          if (audio.currentTime * 1000 < limitMs) return;
          audio.pause();
          audio.ontimeupdate = null;
          sounding.delete(audio);
        }
        : null;
      audio.onended = () => { sounding.delete(audio); };
      sounding.add(audio);
      void audio.play().catch((err: unknown) => {
        sounding.delete(audio);
        console.error('Failed to play sound:', err);
      });
      return audio;
    },
    /** `media:stop`: pause everything still sounding. Returns how many were stopped. */
    stopAll(): number {
      const count = sounding.size;
      for (const audio of sounding) {
        audio.ontimeupdate = null;
        audio.pause();
        audio.currentTime = 0;
      }
      sounding.clear();
      return count;
    },
    /** How many elements are sounding right now. */
    size: () => sounding.size,
  };
}

export function useSoundEvents(audioRefs: React.RefObject<Record<string, HTMLAudioElement | null>>) {
  const [bank] = React.useState(() => createSoundBank(src => audioRefs.current?.[src] ?? new Audio(src)));
  useSocket<SoundPlayback>(
    'sound:play',
    React.useCallback((sound) => { bank.play(sound); }, [bank]),
  );
  useSocket<MediaStop>(
    'media:stop',
    React.useCallback(() => { bank.stopAll(); }, [bank]),
  );
}
