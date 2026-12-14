import type { AutomationTriggerKind } from './api';

/**
 * Which cooldowns a trigger kind has. The dispatcher enforces exactly these, and the
 * trigger editor shows exactly these fields, so the two cannot disagree.
 *
 * - Viewer `!commands` and chat phrases keep both: a viewer can spam them, and Twitch
 *   has nothing of its own for custom commands.
 * - Twitch events have none: dedupe and the sub merge stop doubles, and the Alerts
 *   queue stops overlap. A cooldown only dropped the second sub's alert. A follow keeps
 *   an optional per-viewer limit against follow/unfollow spam.
 * - Rewards have none: Twitch's own reward limits stop a redeem before the points are
 *   spent, where Narya's could only drop it after.
 * - Slash commands, redis events, manual buttons and module switches have none.
 *
 * A stored value on a kind without the field is ignored, not rewritten, so an older
 * row keeps its number and nothing needs a migration.
 */
export type CooldownFields = { global: boolean; perViewer: boolean };

type CooldownSubject = { kind: AutomationTriggerKind; config: object };

const NONE: CooldownFields = { global: false, perViewer: false };

export function cooldownFields(trigger: CooldownSubject): CooldownFields {
  switch (trigger.kind) {
    case 'viewer_command':
    case 'chat_phrase':
      return { global: true, perViewer: true };
    case 'twitch_event':
      return { global: false, perViewer: 'eventKind' in trigger.config && trigger.config.eventKind === 'follow' };
    default:
      return NONE;
  }
}

/** Whether a trigger shows any cooldown field at all. */
export function hasCooldowns(trigger: CooldownSubject): boolean {
  const fields = cooldownFields(trigger);
  return fields.global || fields.perViewer;
}

/** The cooldowns the dispatcher actually enforces: the stored value where the kind has the field, else 0. */
export function enforcedCooldowns(
  trigger: CooldownSubject & { globalCooldownMs: number; userCooldownMs: number },
): { globalMs: number; userMs: number } {
  const fields = cooldownFields(trigger);
  return {
    globalMs: fields.global ? trigger.globalCooldownMs : 0,
    userMs: fields.perViewer ? trigger.userCooldownMs : 0,
  };
}
