import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import type { ChatMessage, ChatSender } from '../shared/api';
import { createAction } from './actions';
import { createActionExecutor } from './actionExecutor';
import { getTriggerDispatcher, initAutomation } from './automation';
import { createAutomationTrigger, SEED_COMMANDS_LIST_MIGRATION, seedBuiltInViewerCommands } from './automationTriggers';
import { createCommandsResolver } from './commandList';
import { db } from './db';
import { RuntimeState } from './runtime';
import { createTriggerDispatcher } from './triggerDispatcher';

const OWN_TABLES = ['automation_runs', 'trigger_overrides', 'automation_triggers', 'action_steps', 'actions'];

function clearOwnRows() {
  for (const table of OWN_TABLES) db.exec(`delete from ${table}`);
}

function chat(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: crypto.randomUUID(),
    channel: 'codeacula',
    username: 'ada',
    displayName: 'Ada',
    color: null,
    message: '!commands',
    receivedAt: '2026-12-13T19:00:00.000Z',
    deletedAt: null,
    deletedReason: null,
    badges: null,
    emotes: null,
    isFirstTimer: false,
    isFirstThisSession: false,
    isFirstEver: false,
    ...overrides,
  };
}

/** One send_chat Action behind a viewer command: the commands a channel already has. */
function viewerCommand(command: string, extra: Record<string, unknown> = {}) {
  const action = createAction({
    name: `Reply ${command}`, description: '', enabled: true,
    steps: [{ type: 'send_chat', enabled: true, delayMs: 0, payload: { template: `${command} ran`, sender: 'bot' } }],
  });
  return createAutomationTrigger({
    kind: 'viewer_command', name: command, moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
    config: { command, aliases: [], roles: [] }, actions: [{ actionId: action.id, position: 0, enabled: true }], conditions: [],
    ...extra,
  });
}

/**
 * The real chat dispatcher and the real executor over the real trigger and Action rows,
 * with the seeded !commands. Only the chat send is a stub: it records what would have
 * gone to Twitch, and nothing ever does.
 */
function wire() {
  const sent: Array<{ message: string; sender: ChatSender }> = [];
  const executor = createActionExecutor({
    resolveMedia: () => null,
    state: new RuntimeState(),
    sendChat: async (_state, message, sender) => { sent.push({ message, sender }); },
    resolveCommands: createCommandsResolver({ getActiveModuleId: () => null }),
  });
  const dispatcher = createTriggerDispatcher({
    runAction: (actionId, context, options) => executor.runAction(actionId, context, options),
    getActiveModuleId: () => null,
    getBotLogin: () => 'naryabot',
  });
  return { sent, dispatcher };
}

describe('!commands through the chat dispatcher', () => {
  beforeEach(() => {
    clearOwnRows();
    db.exec(`delete from schema_migrations where id = '${SEED_COMMANDS_LIST_MIGRATION}'`);
    seedBuiltInViewerCommands();
    viewerCommand('!lurk');
    viewerCommand('!so', { config: { command: '!so', aliases: ['!shoutout'], roles: ['mod'] } });
    viewerCommand('!secret', { showInCommands: false });
    viewerCommand('!sorlus', { conditions: [{ field: 'actor', op: 'eq', value: 'sorlus' }] });
  });

  afterAll(() => {
    clearOwnRows();
  });

  test('a non-mod gets the everyone-commands, as the bot, in one message', async () => {
    const { sent, dispatcher } = wire();

    const [summary, ...others] = await dispatcher.handleChatMessage(chat());

    expect(others).toHaveLength(0);
    expect(summary!.status).toBe('succeeded');
    // The seeded Action has no queue, so the reply went out during the run.
    expect(summary!.actions[0]!.queued).toBeUndefined();
    expect(sent).toEqual([{ message: '@Ada you can use: !commands, !lurk', sender: 'bot' }]);
  });

  test('a mod also gets the mod-only commands', async () => {
    const { sent, dispatcher } = wire();
    await dispatcher.handleChatMessage(chat({ username: 'mo', displayName: 'Mo', badges: { moderator: '1' } }));
    expect(sent.map(entry => entry.message)).toEqual(['@Mo you can use: !commands, !lurk, !so']);
  });

  test('sorlus also gets the command whose condition names him', async () => {
    const { sent, dispatcher } = wire();
    await dispatcher.handleChatMessage(chat({ username: 'sorlus', displayName: 'Sorlus' }));
    expect(sent.map(entry => entry.message)).toEqual(['@Sorlus you can use: !commands, !lurk, !sorlus']);
  });

  test('the seeded cooldown holds a second ask from the same viewer', async () => {
    const { sent, dispatcher } = wire();
    await dispatcher.handleChatMessage(chat());
    await dispatcher.handleChatMessage(chat());
    expect(sent).toHaveLength(1);
  });
});

describe('{commands} through the composition root', () => {
  beforeEach(() => {
    clearOwnRows();
    db.exec(`delete from schema_migrations where id = '${SEED_COMMANDS_LIST_MIGRATION}'`);
    seedBuiltInViewerCommands();
    viewerCommand('!lurk');
    viewerCommand('!so', { config: { command: '!so', aliases: [], roles: ['mod'] } });
    initAutomation(new RuntimeState());
  });

  afterAll(() => {
    clearOwnRows();
  });

  // A Settings Test is a dry run: send_chat is skipped and reports what it would have
  // sent, so this reaches the real wiring (automation.ts) without any chat going out.
  test('the seeded trigger\'s Test renders the list for the test viewer', async () => {
    const trigger = db.prepare("select id from automation_triggers where name = 'Commands'").get() as { id: string };
    const result = await getTriggerDispatcher().runTriggerManually(trigger.id, {}, { test: true });
    const detail = result.actions[0]!.steps[0]!.detail;
    expect(detail).toContain('would send to chat as bot');
    expect(detail).toContain('you can use: !commands, !lurk');
    expect(detail).not.toContain('!so');
  });
});
