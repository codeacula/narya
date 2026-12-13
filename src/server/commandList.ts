import type { AutomationTrigger, TemplateContext, TriggerCondition } from '../shared/api';
import type { CommandsResolver } from './actionTemplates';
import { listEnabledTriggersOfKind } from './automationTriggers';
import { CONDITIONS_UNREADABLE, evaluateConditions, roleAllowlistAdmits } from './triggerConditions';

/**
 * {commands}: the viewer `!commands` the invoking viewer could fire right now.
 *
 * A trigger is listed when the dispatcher would run it for this viewer if they typed
 * its command, judged from the invocation's context (which, for a queued item, is the
 * viewer who invoked it, not whoever is current when it plays):
 *
 *  - it is enabled and has at least one enabled action (a trigger with none is inert);
 *  - it is armed: no module, or the active module;
 *  - its "Who can fire it" roles admit the viewer (roleAllowlistAdmits, the same rule
 *    the dispatcher applies from badges);
 *  - its conditions about WHO the viewer is pass (actor, login, role, roles, tags).
 *    Conditions about the invocation (message, input, args, data.*) cannot be known
 *    before the viewer types the command, so they count as passing;
 *  - "Show in !commands" is on.
 *
 * Cooldowns and per-viewer overrides are ignored: they change what a command does,
 * not whether the viewer can run it. Fitting the list into one chat message is the
 * renderer's job (fitCommandList in actionTemplates.ts), because only it knows how
 * long the rest of the message is.
 */

/** Condition fields that describe the viewer rather than what they typed. */
const IDENTITY_FIELDS = new Set(['actor', 'login', 'role', 'roles', 'tags']);

function isIdentityCondition(condition: TriggerCondition): boolean {
  return condition.op === 'role_is' || condition.op === 'tag_has' || IDENTITY_FIELDS.has(condition.field);
}

/**
 * The trigger's conditions with only the identity ones evaluated. Fails closed, as the
 * dispatcher does, on an unreadable conditions_json and on an entry that is not a
 * condition object: a command that could never fire must not be advertised.
 */
function viewerPassesConditions(conditions: TriggerCondition[], context: TemplateContext): boolean {
  if (conditions === CONDITIONS_UNREADABLE || !Array.isArray(conditions)) return false;
  if (conditions.some(condition => !condition || typeof condition !== 'object')) return false;
  return evaluateConditions(conditions.filter(isIdentityCondition), context);
}

/** Sorted, de-duplicated primary commands (`!lurk`, never its aliases). Pure. */
export function availableCommands(
  triggers: readonly AutomationTrigger[],
  context: TemplateContext,
  activeModuleId: string | null,
): string[] {
  const roles = context.roles ?? [];
  const words = new Set<string>();
  for (const trigger of triggers) {
    if (trigger.kind !== 'viewer_command') continue;
    if (!trigger.enabled || !trigger.showInCommands) continue;
    if (!trigger.actions.some(action => action.enabled)) continue;
    if (trigger.moduleId !== null && trigger.moduleId !== activeModuleId) continue;
    if (!roleAllowlistAdmits(trigger.config.roles, roles)) continue;
    if (!viewerPassesConditions(trigger.conditions, context)) continue;
    words.add(trigger.config.command);
  }
  return [...words].sort();
}

export type CommandsResolverDeps = {
  /** Id of the module matching the live Twitch category, or null when none matches. */
  getActiveModuleId: () => string | null;
  /** Seam for tests; defaults to the enabled viewer_command triggers in the database. */
  listViewerCommands?: () => AutomationTrigger[];
};

/** The real resolver: reads the triggers and the active module at render time. */
export function createCommandsResolver(deps: CommandsResolverDeps): CommandsResolver {
  const { getActiveModuleId, listViewerCommands = () => listEnabledTriggersOfKind('viewer_command') } = deps;
  return context => availableCommands(listViewerCommands(), context, getActiveModuleId());
}
