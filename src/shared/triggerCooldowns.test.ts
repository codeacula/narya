import { describe, expect, test } from 'bun:test';
import type { AutomationTriggerKind } from './api';
import { cooldownFields, enforcedCooldowns, hasCooldowns } from './triggerCooldowns';

const STORED = { globalCooldownMs: 30_000, userCooldownMs: 60_000 };

function subject(kind: AutomationTriggerKind, config: object = {}) {
  return { kind, config, ...STORED };
}

describe('cooldownFields: which cooldowns each trigger kind has', () => {
  test('viewer commands and chat phrases keep both', () => {
    expect(cooldownFields(subject('viewer_command'))).toEqual({ global: true, perViewer: true });
    expect(cooldownFields(subject('chat_phrase'))).toEqual({ global: true, perViewer: true });
  });

  test('a follow keeps only the per-viewer limit; every other Twitch event has none', () => {
    expect(cooldownFields(subject('twitch_event', { eventKind: 'follow' }))).toEqual({ global: false, perViewer: true });
    for (const eventKind of ['sub', 'gift', 'cheer', 'raid', '']) {
      expect(cooldownFields(subject('twitch_event', { eventKind }))).toEqual({ global: false, perViewer: false });
    }
  });

  test('rewards, slash commands, redis events, manual buttons and module switches have none', () => {
    for (const kind of ['reward', 'dashboard_slash', 'redis_event', 'manual', 'module_activate', 'module_deactivate'] as const) {
      expect(hasCooldowns(subject(kind))).toBe(false);
    }
  });
});

describe('enforcedCooldowns: a stored value is ignored where the kind has no field', () => {
  test('reward and slash triggers enforce 0 whatever is stored', () => {
    expect(enforcedCooldowns(subject('reward', { rewardId: 'r' }))).toEqual({ globalMs: 0, userMs: 0 });
    expect(enforcedCooldowns(subject('dashboard_slash', { command: '/so', aliases: [] }))).toEqual({ globalMs: 0, userMs: 0 });
  });

  test('a follow enforces only its stored per-viewer value', () => {
    expect(enforcedCooldowns(subject('twitch_event', { eventKind: 'follow' }))).toEqual({ globalMs: 0, userMs: 60_000 });
  });

  test('a viewer command enforces both stored values', () => {
    expect(enforcedCooldowns(subject('viewer_command'))).toEqual({ globalMs: 30_000, userMs: 60_000 });
  });
});
