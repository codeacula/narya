import { describe, expect, test } from 'bun:test';
import type { AutomationTrigger, TemplateContext, TriggerCondition, TriggerRole } from '../shared/api';
import { availableCommands, createCommandsResolver } from './commandList';
import { CONDITIONS_UNREADABLE } from './triggerConditions';

type CommandOptions = {
  command: string;
  aliases?: string[];
  roles?: TriggerRole[];
  conditions?: TriggerCondition[];
  enabled?: boolean;
  showInCommands?: boolean;
  moduleId?: string | null;
  actionsEnabled?: boolean[];
};

let nextId = 0;

/** A viewer_command trigger as the repository returns it. Pure: no database rows. */
function command(options: CommandOptions): AutomationTrigger {
  nextId += 1;
  const actionsEnabled = options.actionsEnabled ?? [true];
  return {
    id: `t${nextId}`,
    kind: 'viewer_command',
    name: options.command,
    actions: actionsEnabled.map((enabled, position) => ({ actionId: `a${nextId}-${position}`, position, enabled })),
    conditions: options.conditions ?? [],
    moduleId: options.moduleId ?? null,
    enabled: options.enabled ?? true,
    globalCooldownMs: 0,
    userCooldownMs: 0,
    config: { command: options.command, aliases: options.aliases ?? [], roles: options.roles ?? [] },
    showInCommands: options.showInCommands ?? true,
    createdAt: '',
    updatedAt: '',
  };
}

// The contexts the chat dispatcher builds: a plain viewer has no roles, a mod has 'mod'.
const viewer: TemplateContext = { actor: 'Ada', login: 'ada', role: 'regular', roles: [], tags: [], args: [] };
const mod: TemplateContext = { actor: 'Mo', login: 'mo', role: 'moderator', roles: ['mod'], tags: [], args: [] };
const sorlus: TemplateContext = { actor: 'Sorlus', login: 'sorlus', role: 'regular', roles: [], tags: [], args: [] };

describe('availableCommands', () => {
  test('a plain viewer sees only the everyone-commands; a mod also sees the mod-only ones', () => {
    const triggers = [
      command({ command: '!lurk' }),
      command({ command: '!quote', roles: ['viewer'] }),
      command({ command: '!so', roles: ['mod'] }),
      command({ command: '!vipdance', roles: ['vip', 'broadcaster'] }),
    ];

    expect(availableCommands(triggers, viewer, null)).toEqual(['!lurk', '!quote']);
    expect(availableCommands(triggers, mod, null)).toEqual(['!lurk', '!quote', '!so']);
    expect(availableCommands(triggers, { ...mod, roles: ['broadcaster'] }, null)).toEqual(['!lurk', '!quote', '!vipdance']);
  });

  test('a context with no roles at all (not from chat) is treated as a plain viewer', () => {
    const triggers = [command({ command: '!lurk' }), command({ command: '!so', roles: ['mod'] })];
    expect(availableCommands(triggers, { actor: 'Ada', login: 'ada' }, null)).toEqual(['!lurk']);
  });

  test('a condition "actor eq sorlus" lists the command only for sorlus', () => {
    const triggers = [
      command({ command: '!lurk' }),
      command({ command: '!sorlusonly', conditions: [{ field: 'actor', op: 'eq', value: 'sorlus' }] }),
    ];

    expect(availableCommands(triggers, sorlus, null)).toEqual(['!lurk', '!sorlusonly']);
    expect(availableCommands(triggers, viewer, null)).toEqual(['!lurk']);
  });

  test('conditions on login, role_is and tag_has are about the viewer, so they are evaluated', () => {
    const triggers = [
      command({ command: '!bylogin', conditions: [{ field: 'login', op: 'in', value: ['ada', 'bea'] }] }),
      command({ command: '!subonly', conditions: [{ field: 'role', op: 'role_is', value: 'sub' }] }),
      command({ command: '!regulars', conditions: [{ field: 'tags', op: 'tag_has', value: 'regular' }] }),
    ];

    expect(availableCommands(triggers, viewer, null)).toEqual(['!bylogin']);
    expect(availableCommands(triggers, { ...sorlus, roles: ['sub'], tags: ['Regular'] }, null)).toEqual(['!regulars', '!subonly']);
  });

  test('a condition on args, input or message cannot be known in advance, so it does not hide the command', () => {
    const triggers = [
      command({ command: '!roll', conditions: [{ field: 'args', op: 'contains', value: 'd20' }] }),
      command({ command: '!ask', conditions: [{ field: 'input', op: 'starts_with', value: 'why' }] }),
      command({ command: '!hi', conditions: [{ field: 'message', op: 'eq', value: '!hi there' }] }),
    ];

    expect(availableCommands(triggers, viewer, null)).toEqual(['!ask', '!hi', '!roll']);
  });

  test('a mixed condition list hides the command only when the viewer part fails', () => {
    const conditions: TriggerCondition[] = [
      { field: 'actor', op: 'eq', value: 'sorlus' },
      { field: 'input', op: 'contains', value: 'please' },
    ];
    const triggers = [command({ command: '!secret', conditions })];

    expect(availableCommands(triggers, sorlus, null)).toEqual(['!secret']);
    expect(availableCommands(triggers, viewer, null)).toEqual([]);
  });

  test('unreadable conditions fail closed, as the dispatcher does', () => {
    const triggers = [command({ command: '!broken', conditions: CONDITIONS_UNREADABLE })];
    expect(availableCommands(triggers, viewer, null)).toEqual([]);
  });

  test('disabled, hidden, armed-for-another-module and no-enabled-action triggers are not listed', () => {
    const triggers = [
      command({ command: '!lurk' }),
      command({ command: '!disabled', enabled: false }),
      command({ command: '!hidden', showInCommands: false }),
      command({ command: '!elsewhere', moduleId: 'module-minecraft' }),
      command({ command: '!benched', actionsEnabled: [false, false] }),
      command({ command: '!halfbenched', actionsEnabled: [false, true] }),
      command({ command: '!here', moduleId: 'module-elden' }),
    ];

    expect(availableCommands(triggers, viewer, 'module-elden')).toEqual(['!halfbenched', '!here', '!lurk']);
    // With no module live, a module-scoped command is not armed at all.
    expect(availableCommands(triggers, viewer, null)).toEqual(['!halfbenched', '!lurk']);
  });

  test('lists the primary command only, sorted and de-duplicated', () => {
    const triggers = [
      command({ command: '!so', aliases: ['!shoutout'] }),
      command({ command: '!lurk', aliases: ['!afk', '!brb'] }),
      command({ command: '!lurk' }),
      command({ command: '!discord' }),
    ];

    expect(availableCommands(triggers, viewer, null)).toEqual(['!discord', '!lurk', '!so']);
  });

  test('only viewer_command triggers count', () => {
    const slash = {
      ...command({ command: '!x' }),
      kind: 'dashboard_slash',
      config: { command: '/ban', aliases: [] },
    } as unknown as AutomationTrigger;
    expect(availableCommands([slash], viewer, null)).toEqual([]);
  });

  test('nothing available is an empty list', () => {
    expect(availableCommands([], viewer, null)).toEqual([]);
    expect(availableCommands([command({ command: '!so', roles: ['mod'] })], viewer, null)).toEqual([]);
  });
});

describe('createCommandsResolver', () => {
  test('reads the triggers and the active module when it is called, not when it is made', () => {
    let active: string | null = null;
    const triggers = [command({ command: '!lurk' }), command({ command: '!build', moduleId: 'minecraft' })];
    const resolve = createCommandsResolver({ getActiveModuleId: () => active, listViewerCommands: () => triggers });

    expect(resolve(viewer)).toEqual(['!lurk']);
    active = 'minecraft';
    expect(resolve(viewer)).toEqual(['!build', '!lurk']);
  });
});
