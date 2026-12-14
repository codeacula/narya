import type {
  Action,
  ActionRunResult,
  ActionRunStatus,
  ActionStep,
  ActionStepResult,
  ActionStepType,
  ChatSender,
  Counter,
  CounterAdjustMode,
  MediaAsset,
  OverlayTextPlayback,
  PlaybackQueueOutcome,
  PlaybackQueuePlayPart,
  PlaybackQueueRedemption,
  Quote,
  QuoteInput,
  RewardMedia,
  TemplateContext,
} from '../shared/api';
import { DEFAULT_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS } from '../shared/api';
import { getActionById } from './actions';
import type { CommandsResolver, CounterResolver } from './actionTemplates';
import { renderActionTemplate } from './actionTemplates';
import { STEP_TEST_BEHAVIOR, TEST_SKIP_PREFIX } from '../shared/testRun';
import { adjustCounter as adjustCounterRow, findCounter as findCounterRow, getCounterValue, parseCounterAmount } from './counters';
import { getPersonalityPrompt, runLlmRequest } from './llm';
// NOT './chat': chat.ts imports automation.ts, which imports this file. Adding the
// reverse edge closes a load-time cycle and fails at boot rather than as a clean error.
import {
  loadInteractions as loadInteractionsImpl,
  recentChatLines as recentChatLinesImpl,
  recordInteraction as recordInteractionImpl,
} from './llmContext';
import type { LlmChatLine, LlmInteractionTurn } from './llmContext';
import { buildLlmRequest, formatLlmReply, parseLlmReply } from './llmPrompt';
import { getViewerTags } from './viewerIdentity';
import { tagGateAllows } from '../shared/viewerTags';
import { switchObsScene, triggerObsTransition } from './obs';
import { broadcast } from './realtime';
import { addQuote, recordQuoteShown, resolveQuote } from './quotes';
import {
  DEFAULT_ITEM_TIMEOUT_MS,
  estimateSpeechMs,
  UnknownQueueError,
  type PlaybackItem,
} from './playbackQueue';
import type { QueueParts } from './queueParts';
import { playMedia } from './rewardMedia';
import type { RuntimeState } from './runtime';
import { getTtsSettings, speakText } from './tts';
import { clearTwitchChat, moderateTwitchUser, sendTwitchChatMessage, sendTwitchShoutout, sendTwitchWhisper } from './twitch/api';
import { clearPinnedCard as clearPinnedCardImpl, normalizeTopic, setPinnedTopic as setPinnedTopicImpl } from './pinnedCard';
import { clearScreenChat as clearScreenChatImpl } from './screenChat';
import { setWindDownActive } from './windDown';
import {
  applyWindDownTitle as applyWindDownTitleImpl,
  windDownTitlePort,
  type WindDownTitlePort,
} from './windDownLoop';

/**
 * How a play_media step turns an asset id into something playable. Injected rather
 * than imported: the configured-media catalog owns availability (a local file that
 * has gone missing, a disabled asset), and returning null is how it says "unknown,
 * disabled, or unavailable" — the step then skips and emits nothing.
 */
export type MediaResolver = (assetId: string) => MediaAsset | null;

/** The playback queues as the executor sees them. */
export type ActionQueuePort = {
  /** Adds the item and returns its id. Throws UnknownQueueError for a queue that is gone. */
  enqueue(queueId: string, item: PlaybackItem): string;
  /** For the run result's "Queued in Alerts". */
  queueName(queueId: string): string | null;
  /** The ack ids of what the item puts on the overlays. */
  parts: QueueParts;
  /**
   * A step of a playing (or waiting) item failed: shown in the queue's history, where
   * the item then ends as `failed`. Optional so a test port can leave it out.
   */
  reportError?(itemId: string, message: string): void;
};

export type ActionExecutorDeps = {
  resolveMedia: MediaResolver;
  state: RuntimeState;
  /**
   * Where an Action with a `queueId` sends its run, as one queue item (queues.ts). The
   * composition root (automation.ts) wires the real queues. Absent = every Action runs
   * at once whatever its queueId, which is what the executor's unit tests rely on.
   */
  queue?: ActionQueuePort;
  /** Everything below is a seam for tests; each defaults to the real service. */
  loadAction?: (actionId: string) => Action | null;
  broadcast?: (event: string, payload: unknown) => void;
  /** `queueItemId` is passed only for a queued run (see MediaPlayback.queueItemId). */
  playMedia?: (media: RewardMedia, actor?: string, queueItemId?: string) => void;
  /** Resolves false when nothing was said (TTS off, or `stillWanted` said no once the
   *  audio was ready). Void counts as said. */
  speakText?: (text: string, options?: { queueItemId?: string; stillWanted?: () => boolean }) => Promise<boolean | void>;
  /**
   * Whether Speech is switched on. Asked when a tts_speak step is queued, so a line is
   * skipped then rather than waiting behind a paused queue only to fail when it plays.
   * Defaults to the stored TTS settings.
   */
  speechEnabled?: () => boolean;
  sendChat?: (state: RuntimeState, message: string, sender: ChatSender) => Promise<unknown>;
  /** Runs an assembled request. Prompt construction lives in llmPrompt.ts. */
  askLlm?: (instructions: string, input: string, conversationKey?: string) => Promise<string>;
  /** The global personality prompt an llm_response step enhances or overrides. */
  personalityPrompt?: () => string;
  /** The operator's own tags for a viewer, for the llm_response targeting gate. */
  resolveViewerTags?: (login: string) => string[];
  /** Recent channel chat for an llm_response step's context. */
  recentChatLines?: (limit: number) => LlmChatLine[];
  /** Prior exchanges between this viewer and the bot. */
  loadInteractions?: (login: string, limit: number) => LlmInteractionTurn[];
  /** Records an exchange AFTER it has reached chat. */
  recordInteraction?: (login: string, prompt: string, reply: string) => void;
  switchObsScene?: (sceneName: string) => Promise<unknown>;
  triggerObsTransition?: () => Promise<unknown>;
  sendShoutout?: (state: RuntimeState, login: string) => Promise<unknown>;
  sendWhisper?: (state: RuntimeState, login: string, message: string) => Promise<unknown>;
  timeoutUser?: (state: RuntimeState, login: string, seconds: number, reason: string) => Promise<unknown>;
  banUser?: (state: RuntimeState, login: string, reason: string) => Promise<unknown>;
  addQuote?: (input: QuoteInput) => Quote;
  resolveQuote?: (query: string, randomIndex: (length: number) => number) => Quote | null;
  recordQuoteShown?: (id: string) => void;
  delay?: (ms: number) => Promise<void>;
  randomIndex?: (length: number) => number;
  newId?: () => string;
  now?: () => Date;
  /** Seam for tests: applies (or removes) the wind-down title suffix. */
  applyWindDownTitle?: (port: WindDownTitlePort, active: boolean) => Promise<void>;
  /** `sourceLogin` is the invoking viewer, so moderation can take a viewer-derived topic down. */
  setPinnedTopic?: (text: string, sourceLogin: string | null, messageId: string | null) => void;
  clearPinnedCard?: () => void;
  /** Hides chat received before now from every overlay. Display-only; deletes nothing. */
  clearScreenChat?: () => void;
  /** Clears Twitch chat for everyone. Throws (failing the step) without the scope. */
  clearTwitchChat?: (state: RuntimeState) => Promise<unknown>;
  /**
   * Applies an adjust_counter step. Returns null when the counter is gone, which
   * the step reports as a skip.
   */
  adjustCounter?: (id: string, mode: CounterAdjustMode, amount: number) => Counter | null;
  /** Read-only counter lookup, so a test run can name the counter it would change. */
  findCounter?: (id: string) => Counter | null;
  /** Live per-render lookup for {counter:key}. See CounterResolver. */
  resolveCounter?: CounterResolver;
  /**
   * The invoking viewer's `!commands`, for {commands} (commandList.ts). The composition
   * root (automation.ts) wires the real one; absent, {commands} renders empty, which is
   * what the executor's unit tests that never use it rely on.
   */
  resolveCommands?: CommandsResolver;
};

/**
 * Restricts an invocation to a safe subset of step types. Passed by an external
 * source (an inbound Redis event) so an Action bound to that trigger can never run a
 * moderation or OBS step even if the operator adds one later — enforcement is at run
 * time, not save time, because Actions are shared and independently editable. Omitted
 * (the default) is UNRESTRICTED: every existing source runs every step.
 */
export type RunActionOptions = {
  allowedStepTypes?: ReadonlySet<ActionStepType>;
  /**
   * A Settings "Test" run with placeholder values. Only the steps STEP_TEST_BEHAVIOR
   * marks `live` (overlay text, media, TTS) run; every other step is skipped with a
   * "Skipped in test: would …" detail and never reaches Twitch, OBS, an LLM, or the
   * database. Omitted (every real source) runs everything.
   */
  test?: boolean;
  /**
   * Where the run came from (the trigger's name and kind, "Manual run"), for a queued
   * item's source in the queue panel. Ignored when the Action has no queue.
   */
  source?: string;
  /** The trigger behind the run, for a queued item's detail in the queue panel. */
  trigger?: { name: string; kind: string };
  /** The automation run (automation_runs.id) behind it, carried onto a queued item. */
  runId?: string;
  /** The channel-point redemption behind it, shown on a queued item. */
  redemption?: PlaybackQueueRedemption | null;
  /**
   * Told how a QUEUED run's item fares (the dispatcher records the run's final outcome
   * and settles the redemption from it). Never called for a run that did not queue.
   */
  queueHooks?: QueuedRunHooks;
};

export type QueuedRunHooks = {
  /** The item left its queue for good: played, timed out, skipped, removed, … */
  settled: (itemId: string, outcome: PlaybackQueueOutcome, error: string | null) => void;
  /** Stop all put it back at the front of its queue under a new id. */
  requeued?: (previousId: string, itemId: string) => void;
};

export type ActionExecutor = {
  runAction(actionId: string, context: TemplateContext, options?: RunActionOptions): Promise<ActionRunResult>;
};

type StepOutcome = { status: ActionStepResult['status']; detail: string };

const SUCCEEDED: StepOutcome = { status: 'succeeded', detail: '' };
const skipped = (detail: string): StepOutcome => ({ status: 'skipped', detail });

/** A tts_speak step with Speech switched off: said in the step result and the run history. */
export const SPEECH_OFF_DETAIL = 'Not spoken: speech is turned off.';

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return String(error);
}

/** Logins arrive from templates, so "@Sorlus" and "Sorlus" must both work. */
function normalizeLogin(value: string): string {
  return value.trim().replace(/^@+/, '').trim().toLowerCase();
}

export function createActionExecutor(deps: ActionExecutorDeps): ActionExecutor {
  const {
    resolveMedia,
    state,
    queue,
    loadAction = getActionById,
    broadcast: emit = broadcast,
    playMedia: play = playMedia,
    speakText: speak = speakText,
    speechEnabled = () => getTtsSettings().enabled,
    sendChat = (runtime: RuntimeState, message: string, sender: ChatSender) =>
      sendTwitchChatMessage(runtime, message, sender),
    askLlm = runLlmRequest,
    personalityPrompt = getPersonalityPrompt,
    resolveViewerTags = getViewerTags,
    recentChatLines = recentChatLinesImpl,
    loadInteractions = loadInteractionsImpl,
    recordInteraction = recordInteractionImpl,
    switchObsScene: switchScene = switchObsScene,
    triggerObsTransition: transition = triggerObsTransition,
    sendShoutout = sendTwitchShoutout,
    sendWhisper = sendTwitchWhisper,
    timeoutUser = (runtime: RuntimeState, login: string, seconds: number, reason: string) =>
      moderateTwitchUser(runtime, login, 'timeout', { durationSeconds: seconds, reason }),
    banUser = (runtime: RuntimeState, login: string, reason: string) =>
      moderateTwitchUser(runtime, login, 'ban', { reason }),
    addQuote: saveQuote = addQuote,
    resolveQuote: findQuote = resolveQuote,
    recordQuoteShown: markQuoteShown = recordQuoteShown,
    delay = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); }),
    randomIndex = (length: number) => Math.floor(Math.random() * length),
    newId = () => crypto.randomUUID(),
    now = () => new Date(),
    applyWindDownTitle = applyWindDownTitleImpl,
    setPinnedTopic = (text, sourceLogin, messageId) => { setPinnedTopicImpl(text, Date.now(), sourceLogin, messageId); },
    clearPinnedCard = clearPinnedCardImpl,
    clearScreenChat = () => { clearScreenChatImpl(); },
    clearTwitchChat: clearChatOnTwitch = clearTwitchChat,
    adjustCounter = adjustCounterRow,
    findCounter = findCounterRow,
    resolveCounter = getCounterValue,
    resolveCommands = () => [],
  } = deps;

  /**
   * A timeout duration bound from the invocation (`{arg2}` in `/timeout bob 300 spam`)
   * may render empty, non-numeric, or out of range — chat and the command bar are both
   * free-form. Fall back to the default rather than failing the step: a moderation
   * command that lands with the wrong duration beats one that does not land at all.
   */
  function renderTimeoutSeconds(template: string, context: TemplateContext): number {
    const rendered = renderActionTemplate(template, context, resolveCounter, resolveCommands).trim();
    const seconds = Math.round(Number(rendered));
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > MAX_TIMEOUT_SECONDS) {
      return DEFAULT_TIMEOUT_SECONDS;
    }
    return seconds;
  }

  function pickAsset(assetIds: string[], selection: 'first' | 'random'): MediaAsset | null {
    const available = assetIds
      .map(id => resolveMedia(id))
      .filter((candidate): candidate is MediaAsset => Boolean(candidate) && candidate!.enabled && candidate!.available);
    if (available.length === 0) return null;
    if (selection === 'first') return available[0]!;
    // Clamped: a chooser must never index past the assets that actually resolved.
    const index = Math.min(Math.max(0, Math.floor(randomIndex(available.length))), available.length - 1);
    return available[index]!;
  }

  /**
   * Deliver a quote step's own message to Twitch chat. Quote steps announce their
   * result themselves rather than handing it to a downstream send_chat step, because
   * steps run concurrently and cannot pass values to one another.
   */
  async function announce(message: string): Promise<void> {
    await sendChat(state, message, 'bot');
  }

  /** The invocation context plus the tokens only a quote step can supply. */
  function withQuote(context: TemplateContext, quote: Quote): TemplateContext {
    return {
      ...context,
      quoteNumber: quote.number,
      quoteText: quote.text,
      quoteSlug: quote.slug ?? '',
      quoteSubmitter: quote.submittedBy,
      quoteShownCount: quote.shownCount,
      quoteDate: quote.createdAt.slice(0, 10),
    };
  }

  /**
   * A live step (overlay output) resolved to exactly what it will put on the overlay:
   * its text rendered, its asset picked. A queued run does this when it is queued, so
   * the queue knows whether the item is a video and how long it should take, and a step
   * that cannot play is reported skipped at once rather than holding a queue for nothing.
   * It renders the text again when the item plays (runQueued); the asset pick stands.
   */
  type LiveOutput =
    | { kind: 'text'; playback: Omit<OverlayTextPlayback, 'id'> }
    | { kind: 'media'; media: RewardMedia; label: string }
    | { kind: 'tts'; text: string };

  type LiveStep = Extract<ActionStep, { type: 'show_text' | 'play_media' | 'tts_speak' }>;

  function isLiveStep(step: ActionStep): step is LiveStep {
    return step.type === 'show_text' || step.type === 'play_media' || step.type === 'tts_speak';
  }

  function prepareLive(step: LiveStep, context: TemplateContext): LiveOutput | StepOutcome {
    const render = (template: string) => renderActionTemplate(template, context, resolveCounter, resolveCommands);
    switch (step.type) {
      case 'show_text': {
        const text = render(step.payload.template);
        if (!text.trim()) return skipped('The text template rendered empty.');
        return {
          kind: 'text',
          playback: {
            text,
            durationMs: step.payload.durationMs,
            style: step.payload.style,
            ...(step.payload.tone ? { tone: step.payload.tone } : {}),
          },
        };
      }
      case 'play_media': {
        const asset = pickAsset(step.payload.assetIds, step.payload.selection);
        if (!asset) return skipped('No media asset for this step is available.');
        return {
          kind: 'media',
          // The asset's label is for the queue panel only; never on the overlay's wire.
          label: asset.label,
          media: {
            kind: asset.kind,
            src: asset.src,
            volume: step.payload.volume ?? asset.volume,
            ...(asset.maxDurationMs !== null ? { maxDurationMs: asset.maxDurationMs } : {}),
          },
        };
      }
      case 'tts_speak': {
        const text = render(step.payload.template);
        if (!text.trim()) return skipped('The TTS template rendered empty.');
        return { kind: 'tts', text };
      }
    }
  }

  function isOutcome(value: LiveOutput | StepOutcome): value is StepOutcome {
    return 'status' in value;
  }

  /**
   * Puts a prepared step on the overlay. Resolves false when nothing went out (TTS off),
   * so a queued part that never reached an overlay can be settled rather than waited on.
   * `stillWanted` is asked once speech is synthesized, before it is sent: a queued item
   * Stop all or Skip cut while its line was being made must not speak after the cut.
   */
  async function playLive(output: LiveOutput, context: TemplateContext, queueItemId?: string, stillWanted?: () => boolean): Promise<boolean> {
    const ack = queueItemId ? { queueItemId } : {};
    switch (output.kind) {
      case 'text': {
        // Only the resolved playback goes on the wire — the overlay is a public
        // browser source and must never see the operator's Action configuration.
        const playback: OverlayTextPlayback = { id: newId(), ...output.playback, ...ack };
        emit('overlay:text', playback);
        return true;
      }
      case 'media':
        if (queueItemId) play(output.media, context.actor, queueItemId);
        else play(output.media, context.actor);
        return true;
      case 'tts':
        if (!queueItemId) return (await speak(output.text)) !== false;
        return (await speak(output.text, stillWanted ? { ...ack, stillWanted } : ack)) !== false;
    }
  }

  async function dispatch(step: ActionStep, context: TemplateContext): Promise<StepOutcome> {
    // The funnel for every template render in this switch, so counter tokens work
    // in text, chat, TTS, whispers, and LLM prompts from this one place.
    const render = (template: string) => renderActionTemplate(template, context, resolveCounter, resolveCommands);

    switch (step.type) {
      case 'show_text':
      case 'play_media':
      case 'tts_speak': {
        const output = prepareLive(step, context);
        if (isOutcome(output)) return output;
        // Only speech comes back unsent, and on this path (no stillWanted) only because
        // Speech is switched off: say so rather than report a line nobody heard.
        if (!(await playLive(output, context))) return skipped(SPEECH_OFF_DETAIL);
        return SUCCEEDED;
      }

      case 'send_chat': {
        const message = render(step.payload.template);
        if (!message.trim()) return skipped('The chat template rendered empty.');
        await sendChat(state, message, step.payload.sender);
        return SUCCEEDED;
      }

      case 'llm_response': {
        const prompt = render(step.payload.template);
        if (!prompt.trim()) return skipped('The LLM prompt rendered empty.');

        const login = context.login ?? '';
        // Resolved before the request so a denied viewer costs no tokens and no latency.
        const tags = login ? resolveViewerTags(login) : [];
        if (!tagGateAllows(tags, step.payload.allowTags, step.payload.denyTags)) {
          // A tagged viewer running the command is normal traffic, not a fault — the
          // same reasoning quote_show applies to a query that matches nothing.
          return skipped('This viewer is excluded from LLM replies by tag.');
        }

        const request = buildLlmRequest({
          personalityPrompt: personalityPrompt(),
          payload: step.payload,
          context: { ...context, tags },
          prompt,
          chatLines: step.payload.chatHistoryLines > 0 ? recentChatLines(step.payload.chatHistoryLines) : [],
          interactions: login && step.payload.interactionHistory > 0
            ? loadInteractions(login, step.payload.interactionHistory)
            : [],
        });

        const reply = parseLlmReply(await askLlm(request.instructions, request.input, login || 'anonymous'), step.payload.allowDecline);
        if (!reply.respond) return skipped('The LLM chose not to respond.');
        if (!reply.message.trim()) return skipped('The LLM returned no text.');

        const message = formatLlmReply(reply.message, context.actor ?? context.login ?? '', step.payload.mention);
        await sendChat(state, message, 'bot');
        // AFTER the send, never before: a chat outage must not record an exchange the
        // viewer never saw. Record the delivered `message`, not the raw `reply.message`
        // — the model's account of the conversation must match what the room actually
        // saw, and formatLlmReply is also what bounds it to Twitch's 500-char ceiling,
        // so raw text would let stored history grow past that.
        if (login) recordInteraction(login, prompt, message);
        return SUCCEEDED;
      }

      case 'obs_scene':
        await switchScene(step.payload.sceneName);
        return SUCCEEDED;

      case 'obs_transition':
        await transition();
        return SUCCEEDED;

      case 'twitch_shoutout': {
        const login = normalizeLogin(render(step.payload.loginTemplate));
        if (!login) return skipped('The shoutout target rendered empty.');
        await sendShoutout(state, login);
        return SUCCEEDED;
      }

      case 'twitch_whisper': {
        const login = normalizeLogin(render(step.payload.loginTemplate));
        if (!login) return skipped('The whisper target rendered empty.');
        const message = render(step.payload.template);
        if (!message.trim()) return skipped('The whisper template rendered empty.');
        await sendWhisper(state, login, message);
        return SUCCEEDED;
      }

      case 'twitch_timeout': {
        const login = normalizeLogin(render(step.payload.loginTemplate));
        if (!login) return skipped('The timeout target rendered empty.');
        await timeoutUser(state, login, renderTimeoutSeconds(step.payload.secondsTemplate, context), render(step.payload.reasonTemplate));
        return SUCCEEDED;
      }

      case 'twitch_ban': {
        const login = normalizeLogin(render(step.payload.loginTemplate));
        if (!login) return skipped('The ban target rendered empty.');
        await banUser(state, login, render(step.payload.reasonTemplate));
        return SUCCEEDED;
      }

      case 'set_wind_down': {
        setWindDownActive({ active: step.payload.active, source: 'action' });
        // The title is best-effort: the overlay signal has already gone out, and a
        // Twitch hiccup should not fail a step whose visible effect already landed.
        try {
          await applyWindDownTitle(windDownTitlePort(state), step.payload.active);
        } catch (error) {
          console.error('Actions: wind-down title update failed:', error);
        }
        return SUCCEEDED;
      }

      case 'set_pinned_topic': {
        // The template can carry viewer text ({input}, {arg1}), so it goes through the
        // same trim and cap as the operator's own entry. Empty skips instead of
        // clearing: an unfilled template must not silently take a card down.
        const text = normalizeTopic(render(step.payload.template));
        if (!text) return skipped('The pinned topic template rendered empty.');
        // The invoking viewer rides along so their timeout, ban or flush clears it.
        // And the chat line that triggered it, so deleting that one message does too.
        setPinnedTopic(text, context.login ?? null, context.messageId ?? null);
        return SUCCEEDED;
      }

      case 'clear_pinned_card':
        clearPinnedCard();
        return SUCCEEDED;

      case 'clear_overlay_chat':
        // A watermark, not moderation: no chat row changes and no chat:moderated goes
        // out, so the dashboard keeps the conversation. The detail is the reply the
        // dashboard command bar shows for /clear.
        clearScreenChat();
        return { status: 'succeeded', detail: 'Cleared the on-screen chat.' };

      case 'twitch_clear_chat':
        // Clears it for every viewer. A token without moderator:manage:chat_messages
        // throws "Re-authorize Twitch…", which runStep records as this step failing.
        await clearChatOnTwitch(state);
        return { status: 'succeeded', detail: 'Cleared Twitch chat for everyone.' };

      case 'adjust_counter': {
        const rendered = render(step.payload.amountTemplate).trim();
        // Deliberately unlike twitch_timeout, which falls back to a default: there
        // is no safe default for how much to write into a durable counter, so a
        // template that renders empty or out of range skips rather than guessing.
        // The range check matters because this amount can come from a VIEWER —
        // "!death {arg1}" puts chat text here, and 1e308 is finite.
        const amount = parseCounterAmount(rendered);
        if (!rendered || amount === null) {
          return skipped(`The counter amount rendered "${rendered}", which is not a whole number.`);
        }
        const counter = adjustCounter(step.payload.counterId, step.payload.mode, amount);
        if (!counter) return skipped('That counter no longer exists.');
        return { status: 'succeeded', detail: `${counter.key} = ${counter.value}` };
      }

      case 'quote_add': {
        const text = render(step.payload.textTemplate);
        if (!text.trim()) return skipped('The quote text rendered empty.');
        const quote = saveQuote({
          text,
          slug: render(step.payload.slugTemplate) || null,
          submittedBy: context.actor ?? context.login ?? 'unknown',
          submittedByLogin: context.login ?? '',
        });
        const reply = renderActionTemplate(step.payload.replyTemplate, withQuote(context, quote), resolveCounter, resolveCommands);
        // An empty reply template is a deliberate "add it quietly", not a failure —
        // the quote is already saved either way.
        if (reply.trim()) {
          await announce(reply);
        }
        return SUCCEEDED;
      }

      case 'quote_show': {
        const quote = findQuote(render(step.payload.queryTemplate), randomIndex);
        // A viewer asking for a quote that does not exist is normal traffic, so this
        // skips rather than failing — a failed run reads as "Narya is broken".
        if (!quote) return skipped('No quote matched that number, slug, or keyword.');
        const message = renderActionTemplate(step.payload.messageTemplate, withQuote(context, quote), resolveCounter, resolveCommands);
        if (!message.trim()) return skipped('The quote message template rendered empty.');
        await announce(message);
        // Only after delivery: a Discord outage must not inflate the counter for a
        // quote nobody saw.
        markQuoteShown(quote.id);
        return SUCCEEDED;
      }
    }
  }

  /**
   * What a dry-run step WOULD have done, rendered with the test context so the
   * operator can check the templates without anything reaching Twitch or the
   * database. Reads only: renders templates and looks a counter up by id.
   */
  function describeDryRun(step: ActionStep, context: TemplateContext): string {
    const render = (template: string) => renderActionTemplate(template, context, resolveCounter, resolveCommands);
    const quoted = (text: string) => {
      const trimmed = text.trim().replace(/\s+/g, ' ');
      if (!trimmed) return '(empty)';
      return `"${trimmed.length > 120 ? `${trimmed.slice(0, 119)}…` : trimmed}"`;
    };
    const target = (template: string) => normalizeLogin(render(template)) || '(nobody: the target rendered empty)';
    const withReason = (template: string) => {
      const reason = render(template).trim();
      return reason ? ` (reason: ${quoted(reason)})` : '';
    };

    switch (step.type) {
      case 'send_chat':
        return `would send to chat as ${step.payload.sender}: ${quoted(render(step.payload.template))}`;
      case 'llm_response':
        return `would ask the LLM ${quoted(render(step.payload.template))} and post its reply in chat`;
      case 'obs_scene':
        return `would switch OBS to the scene "${step.payload.sceneName}"`;
      case 'obs_transition':
        return 'would run the OBS studio-mode transition';
      case 'twitch_shoutout':
        return `would shout out ${target(step.payload.loginTemplate)}`;
      case 'twitch_whisper':
        return `would whisper ${target(step.payload.loginTemplate)}: ${quoted(render(step.payload.template))}`;
      case 'twitch_timeout':
        return `would time out ${target(step.payload.loginTemplate)} for `
          + `${renderTimeoutSeconds(step.payload.secondsTemplate, context)}s${withReason(step.payload.reasonTemplate)}`;
      case 'twitch_ban':
        return `would ban ${target(step.payload.loginTemplate)}${withReason(step.payload.reasonTemplate)}`;
      case 'set_wind_down':
        return `would turn wind-down ${step.payload.active ? 'on' : 'off'} (overlay and Twitch title)`;
      case 'set_pinned_topic':
        return `would pin the topic ${quoted(render(step.payload.template))}`;
      case 'clear_pinned_card':
        return 'would clear the pinned card';
      case 'clear_overlay_chat':
        return 'would clear the on-screen chat';
      case 'twitch_clear_chat':
        return 'would clear Twitch chat for everyone';
      case 'adjust_counter': {
        const counter = findCounter(step.payload.counterId);
        const name = counter ? `the counter "${counter.key}"` : 'a counter that no longer exists';
        const amount = render(step.payload.amountTemplate).trim() || '(empty)';
        return step.payload.mode === 'set'
          ? `would set ${name} to ${amount}`
          : `would add ${amount} to ${name}`;
      }
      case 'quote_add':
        return `would save the quote ${quoted(render(step.payload.textTemplate))} and announce it in chat`;
      case 'quote_show': {
        const query = render(step.payload.queryTemplate).trim();
        return `would look up ${query ? `the quote ${quoted(query)}` : 'a random quote'} and announce it in chat`;
      }
      // Live steps never get here; named so the switch stays exhaustive.
      case 'show_text':
      case 'play_media':
      case 'tts_speak':
        return `would run ${step.type}`;
    }
  }

  /**
   * delayMs is relative to the start of the invocation, not to the previous step:
   * every step waits out its own delay from the same t0 and is then started in
   * stored order WITHOUT awaiting the step before it, so a banner, a video, and a
   * TTS line sharing a delay all land together instead of queueing behind each
   * other's playback. A step that throws is contained here and never aborts the
   * rest. Pending delays live only in this process — a restart drops them rather
   * than replaying time-sensitive steps against a stream that has moved on.
   */
  async function runStep(
    step: ActionStep,
    context: TemplateContext,
    options: RunActionOptions = {},
  ): Promise<ActionStepResult> {
    const { allowedStepTypes, test = false } = options;
    const result = (outcome: StepOutcome): ActionStepResult => ({
      stepId: step.id,
      type: step.type,
      status: outcome.status,
      detail: outcome.detail,
    });

    if (!step.enabled) return result(skipped('Step is disabled.'));

    // Run-time allowlist for external events: a step whose type is not permitted is
    // skipped BEFORE the delay and the dispatch, so it neither waits nor emits/plays/
    // moderates. rollUp treats skipped as not-ran, so an all-blocked Action rolls up
    // to skipped and broadcasts nothing.
    if (allowedStepTypes && !allowedStepTypes.has(step.type)) {
      return result(skipped(`Step type "${step.type}" is not allowed from an external event.`));
    }

    // A test run carries fake placeholder values, so anything outside the overlay-only
    // set is described instead of dispatched — before the delay, so it neither waits
    // nor touches Twitch, OBS, an LLM, or stored state. Same skip semantics as above.
    if (test && STEP_TEST_BEHAVIOR[step.type] !== 'live') {
      try {
        return result(skipped(`${TEST_SKIP_PREFIX}${describeDryRun(step, context)}`));
      } catch (error) {
        return result(skipped(`${TEST_SKIP_PREFIX}would run ${step.type} (${errorDetail(error)})`));
      }
    }

    try {
      if (step.delayMs > 0) await delay(step.delayMs);
      return result(await dispatch(step, context));
    } catch (error) {
      const detail = errorDetail(error);
      console.error(`Actions: step ${step.id} (${step.type}) failed:`, error);
      return result({ status: 'failed', detail });
    }
  }

  function rollUp(steps: ActionStepResult[]): ActionRunStatus {
    const ran = steps.filter(step => step.status !== 'skipped');
    if (ran.length === 0) return 'skipped';
    if (ran.every(step => step.status === 'succeeded')) return 'succeeded';
    if (ran.every(step => step.status === 'failed')) return 'failed';
    return 'partial';
  }

  /**
   * What a queued step will do: a known outcome now, overlay output, or a step run then.
   * `live` is resolved when the run is queued. Its asset pick is final (the engine needs
   * it for the video slot and the timeout), but its text is only a queue-time preview:
   * show_text and tts_speak render again when the item plays, so counters and the like
   * show their value at play time, as on the immediate path.
   */
  type QueuedStep =
    | { step: ActionStep; outcome: StepOutcome }
    | { step: ActionStep; live: LiveOutput }
    | { step: ActionStep; later: true };

  function prepareQueued(step: ActionStep, context: TemplateContext, options: RunActionOptions): QueuedStep {
    if (!step.enabled) return { step, outcome: skipped('Step is disabled.') };
    if (options.allowedStepTypes && !options.allowedStepTypes.has(step.type)) {
      return { step, outcome: skipped(`Step type "${step.type}" is not allowed from an external event.`) };
    }
    if (!isLiveStep(step)) return { step, later: true };
    // Speech off when the line is queued: skip it now. Queued, it would wait its turn
    // (behind a paused TTS queue, for as long as that lasts) only to fail when it plays.
    // Switched off after queueing, it still fails at play time (runQueued's start).
    if (step.type === 'tts_speak' && !speechEnabled()) return { step, outcome: skipped(SPEECH_OFF_DETAIL) };
    try {
      const output = prepareLive(step, context);
      return isOutcome(output) ? { step, outcome: output } : { step, live: output };
    } catch (error) {
      console.error(`Actions: step ${step.id} (${step.type}) failed:`, error);
      return { step, outcome: { status: 'failed', detail: errorDetail(error) } };
    }
  }

  /** How long the part takes once it starts. Unknown media gets the engine's flat cap. */
  function liveLengthMs(output: LiveOutput): number {
    switch (output.kind) {
      case 'text': return output.playback.durationMs;
      case 'media': return output.media.maxDurationMs ?? DEFAULT_ITEM_TIMEOUT_MS;
      case 'tts': return estimateSpeechMs(output.text);
    }
  }

  /**
   * What the item will say, as text for the queue panel: its banners and spoken lines
   * rendered at queue time. A preview only; the overlay gets the play-time render.
   */
  function previewText(outputs: LiveOutput[]): string | null {
    const texts = outputs.flatMap(output => {
      if (output.kind === 'text') return [output.playback.text];
      if (output.kind === 'tts') return [output.text];
      return [];
    });
    return texts.length > 0 ? texts.join(' / ') : null;
  }

  /** One part as the queue panel shows it (operator-only). */
  function playPart(output: LiveOutput): PlaybackQueuePlayPart {
    switch (output.kind) {
      case 'text': return { kind: 'text', text: output.playback.text };
      case 'media': return { kind: 'media', label: output.label, src: output.media.src, video: output.media.kind === 'video' };
      case 'tts': return { kind: 'tts', text: output.text };
    }
  }

  /**
   * How long the item should play, for "time left" in the queue panel: the longest
   * part (delay + length). Null when a media part has no known length, unlike the
   * timeout (liveLengthMs), which must assume the flat cap.
   */
  function expectedLengthMs(playable: Array<{ step: ActionStep; live?: LiveOutput }>): number | null {
    let longest = 0;
    for (const entry of playable) {
      let length = 0;
      if (entry.live) {
        if (entry.live.kind === 'media' && entry.live.media.maxDurationMs == null) return null;
        length = liveLengthMs(entry.live);
      }
      longest = Math.max(longest, entry.step.delayMs + length);
    }
    return longest > 0 ? longest : null;
  }

  function itemKind(outputs: LiveOutput[]): PlaybackItem['kind'] {
    const text = outputs.some(output => output.kind === 'text');
    const media = outputs.filter((output): output is Extract<LiveOutput, { kind: 'media' }> => output.kind === 'media');
    const tts = outputs.some(output => output.kind === 'tts');
    if (text) return media.length > 0 || tts ? 'alert' : 'text';
    if (media.length > 0) return media.some(output => output.media.kind === 'video') ? 'clip' : 'sound';
    return tts ? 'tts' : 'action';
  }

  /**
   * An Action with a queue: its whole run is ONE queue item. Steps keep their order and
   * their delayMs (from the item's start, as everywhere), so a sub alert's banner and
   * sound play together and the next sub waits for both. Live steps are resolved now
   * (prepareQueued) to pick the asset and size the item; every template, live or not,
   * renders when the item plays. The item finishes when every overlay part has been
   * acked and every step dispatched, or on the engine's timeout.
   *
   * Returns null when the queue is gone, so the caller runs the Action at once instead
   * of dropping it.
   */
  function runQueued(
    action: Action,
    queueId: string,
    port: ActionQueuePort,
    context: TemplateContext,
    options: RunActionOptions,
    ranAt: string,
  ): ActionRunResult | null {
    const prepared = action.steps.map(step => prepareQueued(step, context, options));
    const steps: ActionStepResult[] = prepared.map(entry => ({
      stepId: entry.step.id,
      type: entry.step.type,
      ...('outcome' in entry ? entry.outcome : SUCCEEDED),
    }));
    const playable = prepared.filter((entry): entry is Exclude<QueuedStep, { outcome: StepOutcome }> => !('outcome' in entry));
    // Nothing can play: skipped (or failed), and nothing waits in a queue for it. This is
    // also what lets a trigger's per-viewer override fall back to the base Action.
    if (playable.length === 0) return { actionId: action.id, status: rollUp(steps), steps, ranAt };

    const outputs = playable.flatMap(entry => ('live' in entry ? [entry.live] : []));
    /** The plays that were cut (Skip, Stop all), by item id: each play has its own id. */
    const cancelled = new Set<string>();
    /**
     * Non-overlay steps (send_chat, adjust_counter, OBS, …) that have gone out. Stop all
     * puts a cut item back in line to play again, and a replay must not post the chat line
     * or bump the counter a second time: only what the viewer sees and hears plays again.
     */
    const sideEffectsSent = new Set<string>();

    /**
     * The step's overlay output at play time: the queue-time asset pick, and text
     * rendered now. Null when the text renders empty now; nothing goes out then.
     */
    const playTimeOutput = (entry: Extract<QueuedStep, { live: LiveOutput }>): LiveOutput | null => {
      if (entry.live.kind === 'media' || !isLiveStep(entry.step)) return entry.live;
      const output = prepareLive(entry.step, context);
      if (!isOutcome(output)) return output;
      console.error(`Actions: queued step ${entry.step.id} (${entry.step.type}) skipped when it played: ${output.detail}`);
      return null;
    };

    const start = (itemId: string) => {
      const partIds = port.parts.open(itemId, outputs.length);
      let nextPart = 0;
      const live = () => !cancelled.has(itemId);
      const fail = (entry: QueuedStep, detail: string) => {
        console.error(`Actions: queued step ${entry.step.id} (${entry.step.type}) failed: ${detail}`);
        if (live()) port.reportError?.(itemId, `${entry.step.type}: ${detail}`);
      };
      const runs = playable.map(async entry => {
        const partId = 'live' in entry ? partIds[nextPart++] : undefined;
        let sent = false;
        try {
          if (entry.step.delayMs > 0) await delay(entry.step.delayMs);
          if (!live()) return;
          if ('live' in entry) {
            const output = playTimeOutput(entry);
            if (output) {
              sent = await playLive(output, context, partId, live);
              // Only speech can come back unsent: Speech is switched off in Settings, or
              // the item was cut while the line was being made.
              if (!sent && live()) port.reportError?.(itemId, `${entry.step.type}: not spoken, speech is turned off`);
            }
          } else {
            if (sideEffectsSent.has(entry.step.id)) return;
            sideEffectsSent.add(entry.step.id);
            const outcome = await dispatch(entry.step, context);
            if (outcome.status === 'failed') fail(entry, outcome.detail);
          }
        } catch (error) {
          fail(entry, errorDetail(error));
        } finally {
          // A part that never reached an overlay has nothing to ack it. Settled, not
          // delivered: it does not count as the viewer having seen anything.
          if (partId && !sent) port.parts.settle(partId);
        }
      });
      void Promise.all(runs).then(() => { port.parts.dispatched(itemId); });
    };

    const hooks = options.queueHooks;
    /** Set while enqueue runs: a full queue drops the item and tells onSettled at once. */
    let enqueueing = true;
    let dropped: string | null = null;
    const item: PlaybackItem = {
      run: start,
      stop: itemId => {
        // Skip / Stop all: a step of this play still waiting out its delay must not go out
        // later. A Stop all replay runs under a new id, so it is not cancelled.
        cancelled.add(itemId);
        port.parts.forget(itemId);
      },
      video: outputs.some(output => output.kind === 'media' && output.media.kind === 'video'),
      durationMs: Math.max(0, ...playable.map(entry => entry.step.delayMs + ('live' in entry ? liveLengthMs(entry.live) : 0))),
      label: context.login ? `${action.name} · ${context.login}` : action.name,
      kind: itemKind(outputs),
      source: options.source ?? null,
      preview: previewText(outputs),
      plays: outputs.map(playPart),
      action: { id: action.id, name: action.name },
      trigger: options.trigger ?? null,
      viewer: context.login || context.actor
        ? { login: context.login || null, displayName: context.actor || null }
        : null,
      expectedMs: expectedLengthMs(playable),
      runId: options.runId ?? null,
      redemption: options.redemption ?? null,
      onSettled: (itemId: string, outcome: PlaybackQueueOutcome, error: string | null) => {
        if (enqueueing && outcome === 'dropped') dropped = error ?? 'the queue was full';
        hooks?.settled(itemId, outcome, error);
      },
      ...(hooks ? {
        onRequeued: (previousId: string, itemId: string) => { hooks.requeued?.(previousId, itemId); },
      } : {}),
    };

    let itemId: string;
    try {
      itemId = port.enqueue(queueId, item);
    } catch (error) {
      if (!(error instanceof UnknownQueueError)) throw error;
      console.error(`Actions: "${action.name}" names a queue that no longer exists (${queueId}); running it now.`);
      return null;
    } finally {
      enqueueing = false;
    }
    return {
      actionId: action.id,
      status: rollUp(steps),
      steps,
      ranAt,
      queued: {
        queueId,
        queueName: port.queueName(queueId) ?? queueId,
        itemId,
        ...(dropped !== null ? { dropped } : {}),
      },
    };
  }

  async function runAction(actionId: string, context: TemplateContext, options?: RunActionOptions): Promise<ActionRunResult> {
    const ranAt = now().toISOString();
    const action = loadAction(actionId);

    // A missing or disabled Action broadcasts nothing at all.
    if (!action || !action.enabled) {
      return { actionId, status: 'skipped', steps: [], ranAt };
    }

    // A Settings test is the operator previewing the overlay output: it plays at once.
    // Otherwise a queued Action waits its turn, and a paused queue (Pause Media queue)
    // holds it until resumed. Nothing here drops a run for being "muted" any more.
    if (action.queueId && queue && !options?.test) {
      const queued = runQueued(action, action.queueId, queue, context, options ?? {}, ranAt);
      if (queued) return queued;
    }

    const steps = await Promise.all(action.steps.map(step => runStep(step, context, options)));
    return { actionId, status: rollUp(steps), steps, ranAt };
  }

  return { runAction };
}
