import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { ChatMessage, ChatSender } from '../shared/api';
import { createActionExecutor, SPEECH_OFF_DETAIL } from './actionExecutor';
import { getActionById } from './actions';
import { initAutomation } from './automation';
import {
  listAutomationTriggers,
  SEED_COMMANDS_LIST_MIGRATION,
  SEED_TTS_COMMAND_MIGRATION,
  seedBuiltInViewerCommands,
} from './automationTriggers';
import { handleChatMessage, setChatRuntimeState, type ChatMessageInfo } from './chat';
import { createCommandsResolver } from './commandList';
import { db } from './db';
import { getPlaybackEngine, getQueueParts } from './queues';
import { RuntimeState } from './runtime';
import { createTriggerDispatcher } from './triggerDispatcher';
import { getTtsSettings, updateTtsSettings } from './tts';

/**
 * `!tts` end to end, from a chat line: chat.ts → the real trigger dispatcher → the real
 * executor → the real TTS queue. It used to be a branch in chat.ts with its own queue
 * producer; now it is the seeded "TTS" trigger and "Speak" Action, and nothing else may
 * speak it. Only the speech engine is a stub (it records the line); nothing reaches
 * Twitch or a real engine.
 */

const OWN_TABLES = ['automation_runs', 'trigger_overrides', 'automation_triggers', 'action_steps', 'actions'];
const settingsBefore = getTtsSettings();
type QueueRowDump = { id: string; name: string; position: number; paused: number; max_waiting: number | null; created_at: string; updated_at: string };
// Creating the engine seeds the three queues on a database that has none yet.
const engine = getPlaybackEngine();
const ttsQueueBefore = db.prepare("select * from queues where id = 'tts'").get() as QueueRowDump | null;

let spoken: Array<{ text: string; queueItemId?: string }>;
let messageSeq = 0;

function setSpeech(enabled: boolean) {
  updateTtsSettings({ enabled, voiceProfileId: settingsBefore.voiceProfileId, volume: settingsBefore.volume });
}

function restoreTtsQueue() {
  if (!ttsQueueBefore) return;
  const row = ttsQueueBefore;
  db.prepare(`
    insert into queues (id, name, position, paused, max_waiting, created_at, updated_at) values (?, ?, ?, 0, ?, ?, ?)
    on conflict(id) do update set name = excluded.name, paused = 0
  `).run(row.id, row.name, row.position, row.max_waiting, row.created_at, row.updated_at);
}

function badgeMap(role: 'broadcaster' | 'moderator' | 'vip' | 'subscriber' | null): Map<string, string> {
  return role ? new Map([[role, '1']]) : new Map();
}

/** A chat line from `login`, through chat.ts's real ingestion (not the dispatcher directly). */
function say(login: string, text: string, role: Parameters<typeof badgeMap>[0]) {
  messageSeq += 1;
  const badges = badgeMap(role);
  const info: ChatMessageInfo = {
    id: `tts-msg-${messageSeq}-${Date.now()}`,
    channelId: null,
    tags: new Map(),
    userInfo: { userName: login, displayName: login, badges, isBroadcaster: role === 'broadcaster' },
  };
  handleChatMessage('#codeacula', login, text, info);
}

/** Lets chat.ts's fire-and-forget dispatch and the queue's microtasks run. */
async function settle() {
  for (let round = 0; round < 5; round += 1) {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

const ttsLane = () => engine.snapshot().queues.find(queue => queue.id === 'tts');
const runRows = () => db.prepare('select status, detail, actor_login as login from automation_runs order by ran_at').all() as Array<{ status: string; detail: string; login: string }>;

/**
 * Every item the TTS queue has had, by id → label: playing, waiting, or already finished.
 * Counting these (not just what is playing) is what catches a second producer whose item
 * already ended, e.g. a line that failed at once.
 */
function ttsItems(): Map<string, string> {
  const lane = ttsLane()!;
  return new Map([...lane.history, ...(lane.current ? [lane.current] : []), ...lane.waiting].map(item => [item.id, item.label]));
}

/** The labels of the TTS items that appeared while `act` ran (and settled). */
async function newTtsItems(act: () => void): Promise<string[]> {
  const before = ttsItems();
  act();
  await settle();
  return [...ttsItems()].filter(([id]) => !before.has(id)).map(([, label]) => label);
}

beforeEach(() => {
  for (const table of OWN_TABLES) db.exec(`delete from ${table}`);
  db.exec(`delete from schema_migrations where id in ('${SEED_TTS_COMMAND_MIGRATION}', '${SEED_COMMANDS_LIST_MIGRATION}')`);
  engine.dropAll();
  restoreTtsQueue();
  setSpeech(true);
  spoken = [];
  const state = new RuntimeState();
  state.twitchBotLogin = 'naryabot';
  setChatRuntimeState(state);
  initAutomation(state, {
    updateRedemptionStatus: async () => {},
    speakText: async (text, options) => {
      spoken.push({ text, ...(options?.queueItemId ? { queueItemId: options.queueItemId } : {}) });
      return true;
    },
  });
});

afterEach(() => {
  engine.dropAll();
  restoreTtsQueue();
});

afterAll(() => {
  engine.dropAll();
  restoreTtsQueue();
  setChatRuntimeState(null);
  updateTtsSettings({ enabled: settingsBefore.enabled, voiceProfileId: settingsBefore.voiceProfileId, volume: settingsBefore.volume });
  for (const table of OWN_TABLES) db.exec(`delete from ${table}`);
});

describe('!tts from chat', () => {
  test('a mod\'s !tts speaks exactly once, through the TTS queue, with a run in the history', async () => {
    seedBuiltInViewerCommands();
    // Exactly one item, the seeded Action's: a second producer (the old chat.ts branch)
    // would add a "!tts · ada" item next to it.
    expect(await newTtsItems(() => { say('ada', '!tts hello there', 'moderator'); })).toEqual(['Speak · ada']);

    expect(spoken.map(line => line.text)).toEqual(['hello there']);
    const lane = ttsLane()!;
    expect(lane.current).toMatchObject({ label: 'Speak · ada', kind: 'tts', action: { name: 'Speak' }, trigger: { name: 'TTS', kind: 'viewer_command' } });
    expect(lane.waiting).toEqual([]);
    expect(spoken[0]!.queueItemId).toBe(`${lane.current!.id}-p1`);
    expect(runRows()).toEqual([{ status: 'queued', detail: expect.any(String), login: 'ada' }]);

    // The overlay reports the line done: the item ends, and nothing else speaks.
    getQueueParts().ack(spoken[0]!.queueItemId!);
    await settle();
    expect(ttsLane()!.current).toBeNull();
    expect(spoken).toHaveLength(1);
    expect(runRows().map(row => row.status)).toEqual(['played']);
  });

  test('chat.ts has no !tts of its own: with the trigger deleted, nothing speaks or queues', async () => {
    expect(await newTtsItems(() => { say('ada', '!tts anyone home', 'moderator'); })).toEqual([]);
    expect(spoken).toEqual([]);
  });

  test('two lines take turns in the queue; the second speaks when the first is done', async () => {
    seedBuiltInViewerCommands();
    say('ada', '!tts one', 'moderator');
    say('bo', '!TTS two', 'vip');
    await settle();
    expect(spoken.map(line => line.text)).toEqual(['one']);
    expect(ttsLane()!.waiting.map(item => item.label)).toEqual(['Speak · bo']);
    getQueueParts().ack(spoken[0]!.queueItemId!);
    await settle();
    expect(spoken.map(line => line.text)).toEqual(['one', 'two']);
  });

  test('roles: broadcaster, mod and VIP are heard; a subscriber and a plain viewer are refused', async () => {
    seedBuiltInViewerCommands();
    say('codeacula', '!tts from the streamer', 'broadcaster');
    say('ada', '!tts from a mod', 'moderator');
    say('bo', '!tts from a vip', 'vip');
    say('cy', '!tts from a sub', 'subscriber');
    say('di', '!tts from a viewer', null);
    await settle();

    const lane = ttsLane()!;
    const heard = [lane.current, ...lane.waiting].map(item => item?.label);
    expect(heard).toEqual(['Speak · codeacula', 'Speak · ada', 'Speak · bo']);
    expect(spoken.map(line => line.text)).toEqual(['from the streamer']);
    // The refused ones never claimed a run.
    expect(runRows().map(row => row.login).sort()).toEqual(['ada', 'bo', 'codeacula']);
  });

  test('!tts with nothing after it says nothing and queues nothing', async () => {
    seedBuiltInViewerCommands();
    say('ada', '!tts   ', 'moderator');
    await settle();
    expect(spoken).toEqual([]);
    expect(ttsLane()!.current).toBeNull();
  });

  test('with Speech off, !tts is skipped when it arrives with a clear reason, even behind a paused TTS queue', async () => {
    seedBuiltInViewerCommands();
    setSpeech(false);
    engine.pause('tts');
    say('ada', '!tts are you there', 'moderator');
    await settle();

    const lane = ttsLane()!;
    expect(lane.current).toBeNull();
    expect(lane.waiting).toEqual([]);
    expect(runRows()).toEqual([{ status: 'skipped', detail: SPEECH_OFF_DETAIL, login: 'ada' }]);

    // Nothing was held to fail later: switching Speech on and resuming plays nothing.
    setSpeech(true);
    engine.resume('tts');
    await settle();
    expect(spoken).toEqual([]);
  });

  test('with the TTS queue deleted before the seed, the Action has no queue and speaks at once', async () => {
    db.exec("delete from queues where id = 'tts'");
    seedBuiltInViewerCommands();
    const trigger = listAutomationTriggers().find(item => item.name === 'TTS')!;
    expect(getActionById(trigger.actions[0]!.actionId)!.queueId).toBeNull();

    say('ada', '!tts right now', 'moderator');
    await settle();
    expect(spoken).toEqual([{ text: 'right now' }]);
    expect(runRows().map(row => row.status)).toEqual(['succeeded']);
  });

  test('with the TTS queue gone after the seed, the line is spoken at once, not lost', async () => {
    seedBuiltInViewerCommands();
    db.exec("delete from queues where id = 'tts'");
    say('ada', '!tts still said', 'moderator');
    await settle();
    expect(spoken).toEqual([{ text: 'still said' }]);
  });

  test('an operator\'s own !tts trigger is the only one that answers: no seed, no double', async () => {
    const { createAction } = await import('./actions');
    const { createAutomationTrigger } = await import('./automationTriggers');
    const mine = createAction({
      name: 'My voice', description: '', enabled: true, queueId: 'tts',
      steps: [{ type: 'tts_speak', enabled: true, delayMs: 0, payload: { template: '{actor} says {input}' } }],
    });
    createAutomationTrigger({
      kind: 'viewer_command', name: 'Mine', moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
      config: { command: '!tts', aliases: [], roles: [] }, actions: [{ actionId: mine.id, position: 0, enabled: true }], conditions: [],
    });
    seedBuiltInViewerCommands();
    // A mod: the old chat.ts branch answered mods too, so this is where it doubled up.
    expect(await newTtsItems(() => { say('ada', '!tts hi', 'moderator'); })).toEqual(['My voice · ada']);
    expect(spoken.map(line => line.text)).toEqual(['ada says hi']);
    expect(listAutomationTriggers().filter(item => item.kind === 'viewer_command').map(item => item.name).sort()).toEqual(['Commands', 'Mine']);
  });
});

describe('!commands lists !tts', () => {
  function chat(overrides: Partial<ChatMessage>): ChatMessage {
    return {
      id: `cmds-${(messageSeq += 1)}`, channel: 'codeacula', username: 'ada', displayName: 'Ada', color: null,
      message: '!commands', receivedAt: '2026-12-14T19:00:00.000Z', deletedAt: null, deletedReason: null,
      badges: null, emotes: null, isFirstTimer: false, isFirstThisSession: false, isFirstEver: false,
      ...overrides,
    };
  }

  /** The real dispatcher and executor over the seeded rows; the chat send is a stub. */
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

  test('a mod sees !tts; a plain viewer does not', async () => {
    seedBuiltInViewerCommands();
    const { sent, dispatcher } = wire();
    await dispatcher.handleChatMessage(chat({ username: 'ada', displayName: 'Ada', badges: { moderator: '1' } }));
    // !commands has a 5 s global cooldown; the viewer asking is a separate moment.
    db.exec('delete from automation_runs');
    await dispatcher.handleChatMessage(chat({ username: 'di', displayName: 'Di', badges: null }));
    expect(sent.map(entry => entry.message)).toEqual([
      '@Ada you can use: !commands, !tts',
      '@Di you can use: !commands',
    ]);
  });
});
