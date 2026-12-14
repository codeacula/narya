import type { ActionExecutor, ActionExecutorDeps } from './actionExecutor';
import { createActionExecutor } from './actionExecutor';
import { getCategoryModule, getCategoryModulesResponse } from './categoryModules';
import { createCommandsResolver } from './commandList';
import { type LostRunsResult, recoverLostRuns } from './lostRuns';
import { resolveMediaAssetForPlayback } from './mediaAssets';
import { getPlaybackEngine, playbackQueuePort } from './queues';
import type { RedemptionPort, RedemptionRef, RedemptionStatusUpdate } from './redemptionStatus';
import { getRewardSource } from './rewardProvenance';
import type { RuntimeState } from './runtime';
import type { TriggerDispatcher } from './triggerDispatcher';
import { createTriggerDispatcher } from './triggerDispatcher';
import { updateTwitchRedemptionStatus } from './viewerRewards';

/**
 * Composition root for the automation platform.
 *
 * The executor and the trigger dispatcher are needed by `index.ts` (to register
 * routes), by `eventsub.ts`, and by `chat.ts`. None of those can import from
 * `index.ts` — where RuntimeState is constructed — without a module cycle, so
 * the wiring lives here and `index.ts` initializes it at startup.
 *
 * Media resolution is injected rather than imported by the executor: it is the
 * single choke point that stops a disabled, missing, or unconfigured asset from
 * ever reaching an overlay, and keeping it a port is what makes the executor
 * testable without a database full of files.
 */
let executor: ActionExecutor | null = null;
let dispatcher: TriggerDispatcher | null = null;

export type AutomationOptions = {
  /**
   * Seam for tests: what sets a redemption's status on Twitch. Defaults to Helix
   * (viewerRewards.ts). Tests stub it: they must never reach Twitch.
   */
  updateRedemptionStatus?: (ref: RedemptionRef, status: RedemptionStatusUpdate) => Promise<void>;
  /**
   * Seam for tests: what speaks a tts_speak line. Defaults to the speech engine (tts.ts).
   * Tests stub it so nothing reaches a real engine; whether Speech is on still comes
   * from the stored TTS settings.
   */
  speakText?: ActionExecutorDeps['speakText'];
};

/**
 * Twitch lets only the app that created a reward update its redemptions. Narya made the
 * ones tagged 'narya' or with a registered app's name (it mints those for the app); a
 * 'manual' reward was made on Twitch's dashboard, and an unknown one has no row at all.
 */
export function naryaCreatedReward(rewardId: string): boolean {
  const source = getRewardSource(rewardId);
  return source !== null && source !== 'manual';
}

function redemptionUpdater(state: RuntimeState, options: AutomationOptions): RedemptionPort['update'] {
  return options.updateRedemptionStatus
    ?? ((ref: RedemptionRef, status: RedemptionStatusUpdate) => updateTwitchRedemptionStatus(state, ref.rewardId, ref.redemptionId, status));
}

/**
 * Once per boot, after initAutomation and before chat or EventSub can enqueue anything:
 * runs still `queued` from before the restart become `lost`, and the redeems they served
 * are settled in the background (refunded when nothing was delivered). Never throws, and
 * never makes boot wait on Twitch.
 */
export function recoverLostQueuedRuns(state: RuntimeState, options: AutomationOptions = {}): LostRunsResult {
  return recoverLostRuns({ manages: naryaCreatedReward, update: redemptionUpdater(state, options) });
}

export function initAutomation(state: RuntimeState, options: AutomationOptions = {}): void {
  const getActiveModuleId = () => getActiveModuleIdNow();
  const update = redemptionUpdater(state, options);
  const redemptions: RedemptionPort = {
    manages: naryaCreatedReward,
    update,
    // What happened shows on the item in the Queues panel (history included).
    mark: (itemIds, redemption) => {
      for (const itemId of itemIds) getPlaybackEngine().setRedemption(itemId, redemption);
    },
  };
  executor = createActionExecutor({
    resolveMedia: resolveMediaAssetForPlayback,
    state,
    // An Action with a queue waits in it as one item (Q·2). Pausing a queue holds its
    // items until it is resumed; that is what the retired media mute became (Pause
    // Media queue). Tablet sound and clip pads do not come through here: they are the
    // operator pressing a button live.
    queue: playbackQueuePort(),
    // {commands}: read at render time against the same active module the dispatcher
    // arms triggers by, so the list matches what the viewer could fire.
    resolveCommands: createCommandsResolver({ getActiveModuleId }),
    ...(options.speakText ? { speakText: options.speakText } : {}),
  });
  dispatcher = createTriggerDispatcher({
    runAction: (actionId, context, runOptions) => executor!.runAction(actionId, context, runOptions),
    getActiveModuleId,
    getModuleName: moduleId => getCategoryModule(moduleId)?.name ?? null,
    // Loop prevention: without this, a send_chat step whose text matches its own
    // chat_phrase trigger would re-fire itself forever.
    getBotLogin: () => state.twitchBotLogin,
    // Narya's own redeems are fulfilled when they play and refunded when they do not
    // (redemptionStatus.ts).
    redemptions,
  });
}

function getActiveModuleIdNow(): string | null {
  return getCategoryModulesResponse().activeModuleId;
}

function requireInit<T>(value: T | null, name: string): T {
  if (!value) throw new Error(`Automation: ${name} was used before initAutomation() ran.`);
  return value;
}

export function getActionExecutor(): ActionExecutor {
  return requireInit(executor, 'the action executor');
}

export function getTriggerDispatcher(): TriggerDispatcher {
  return requireInit(dispatcher, 'the trigger dispatcher');
}
