import type { ActionQueuePort } from './actionExecutor';
import { estimateSpeechMs, UnknownQueueError, type PlaybackItem } from './playbackQueue';
import { SEEDED_QUEUE_IDS } from './queues';

export type QueuedSpeechDeps = {
  port: ActionQueuePort;
  speak: (text: string, options?: { queueItemId?: string; stillWanted?: () => boolean }) => Promise<boolean>;
  log?: (message: string, error?: unknown) => void;
};

/**
 * `!tts` from chat, through the TTS queue like every other spoken line (Code's rule:
 * TTS goes through a queue), so two mods' lines take turns instead of talking over each
 * other, and pausing TTS holds them. One item, one part: the TTS overlay acks it when the
 * line ends. If the TTS queue was deleted, the line is spoken at once rather than lost.
 */
export function speakInTtsQueue(
  text: string,
  meta: { login: string },
  { port, speak, log = (message, error) => { console.error(message, error); } }: QueuedSpeechDeps,
): void {
  const line = text.trim();
  if (!line) return;
  // Plays that were cut (Skip, Stop all). Stop all replays the line under a new id; the
  // cut play must not speak if its audio was still being made at the cut.
  const cut = new Set<string>();

  const item: PlaybackItem = {
    label: `!tts · ${meta.login}`,
    kind: 'tts',
    source: '!tts (chat)',
    video: false,
    durationMs: estimateSpeechMs(line),
    expectedMs: estimateSpeechMs(line),
    preview: line,
    plays: [{ kind: 'tts', text: line }],
    trigger: { name: '!tts', kind: 'chat' },
    viewer: { login: meta.login, displayName: null },
    run: itemId => {
      const [partId] = port.parts.open(itemId, 1);
      const live = () => !cut.has(itemId);
      void speak(line, { queueItemId: partId, stillWanted: live })
        .then(sent => {
          if (sent) return;
          if (live()) port.reportError?.(itemId, 'tts: not spoken, speech is turned off');
          port.parts.settle(partId!);
        }, (error: unknown) => {
          log('TTS: !tts command failed:', error);
          port.reportError?.(itemId, `tts: ${error instanceof Error && error.message ? error.message : String(error)}`);
          port.parts.settle(partId!);
        })
        .finally(() => { port.parts.dispatched(itemId); });
    },
    stop: itemId => {
      cut.add(itemId);
      port.parts.forget(itemId);
    },
  };

  try {
    port.enqueue(SEEDED_QUEUE_IDS.tts, item);
  } catch (error) {
    if (!(error instanceof UnknownQueueError)) throw error;
    void speak(line).catch((caught: unknown) => { log('TTS: !tts command failed:', caught); });
  }
}
