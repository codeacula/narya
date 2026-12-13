import type { ActionExecutor } from './actionExecutor';
import { createActionExecutor } from './actionExecutor';
import { getCategoryModule, getCategoryModulesResponse } from './categoryModules';
import { createCommandsResolver } from './commandList';
import { resolveMediaAssetForPlayback } from './mediaAssets';
import { playbackQueuePort } from './queues';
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
  const getActiveModuleId = () => getCategoryModulesResponse().activeModuleId;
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
  });
  dispatcher = createTriggerDispatcher({
    runAction: (actionId, context, options) => executor!.runAction(actionId, context, options),
    getActiveModuleId,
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
