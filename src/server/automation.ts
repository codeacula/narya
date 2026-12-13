import type { ActionExecutor } from './actionExecutor';
import { createActionExecutor } from './actionExecutor';
import { getCategoryModule, getCategoryModulesResponse } from './categoryModules';
import { resolveMediaAssetForPlayback } from './mediaAssets';
import { getMediaMuted } from './mediaMute';
import { getPlaybackEngine, getQueueParts, queueStore } from './queues';
import type { RuntimeState } from './runtime';
import type { TriggerDispatcher } from './triggerDispatcher';
import { createTriggerDispatcher } from './triggerDispatcher';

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

export function initAutomation(state: RuntimeState): void {
  executor = createActionExecutor({
    resolveMedia: resolveMediaAssetForPlayback,
    state,
    isMuted: () => getMediaMuted(),
    // An Action with a queue waits in it as one item (Q·2). Tablet sound and clip pads
    // do not come through here: they are the operator pressing a button live.
    queue: {
      enqueue: (queueId, item) => getPlaybackEngine().enqueue(queueId, item),
      queueName: queueId => queueStore.get(queueId)?.name ?? null,
      parts: getQueueParts(),
    },
  });
  dispatcher = createTriggerDispatcher({
    runAction: (actionId, context, options) => executor!.runAction(actionId, context, options),
    getActiveModuleId: () => getCategoryModulesResponse().activeModuleId,
    getModuleName: moduleId => getCategoryModule(moduleId)?.name ?? null,
    // Loop prevention: without this, a send_chat step whose text matches its own
    // chat_phrase trigger would re-fire itself forever.
    getBotLogin: () => state.twitchBotLogin,
  });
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
