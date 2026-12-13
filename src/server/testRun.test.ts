import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type {
  Action,
  ActionStep,
  ActionStepType,
  ActionRunResult,
  AutomationTriggerKind,
  TemplateContext,
  TriggerRunResult,
  TestValuesResponse,
} from '../shared/api';
import {
  BUILT_IN_TEST_VALUES,
  buildTestContext,
  describeTestContext,
  resolveTestValues,
  STEP_TEST_BEHAVIOR,
  TEST_SKIP_PREFIX,
  TEST_VALUE_KEYS,
  type TestContextTrigger,
} from '../shared/testRun';
import { STEP_TYPES as CLIENT_STEP_TYPES, TRIGGER_KINDS } from '../client/pages/settings/automation';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor';
import { createAction, registerActionRoutes, STEP_TYPES as SERVER_STEP_TYPES } from './actions';
import { getOverlayToken, requireDashboardToken } from './auth';
import { createAutomationTrigger, registerAutomationTriggerRoutes } from './automationTriggers';
import { config } from './config';
import { db } from './db';
import { RuntimeState } from './runtime';
import { getResolvedTestValues, registerTestValueRoutes, saveTestValueOverrides } from './testValues';
import { createTriggerDispatcher } from './triggerDispatcher';
import { getWindDownState } from './windDown';

// Settings "Test" runs: placeholder values per trigger kind, operator overrides, and
// the dry-run rule that keeps a test with fake data off Twitch and out of the database.

beforeEach(() => {
  db.exec('delete from automation_test_values');
});

afterAll(() => {
  db.exec('delete from automation_test_values');
});

// --- Classification -----------------------------------------------------------------

describe('step classification', () => {
  test('every step type the server accepts is classified, and nothing else is', () => {
    expect(Object.keys(STEP_TEST_BEHAVIOR).sort()).toEqual([...SERVER_STEP_TYPES].sort());
  });

  test('every step type the Actions editor offers is classified', () => {
    for (const type of CLIENT_STEP_TYPES) expect(STEP_TEST_BEHAVIOR[type]).toBeDefined();
    expect(Object.keys(STEP_TEST_BEHAVIOR).sort()).toEqual([...CLIENT_STEP_TYPES].sort());
  });

  test('only overlay-only output runs for real in a test', () => {
    const live = Object.entries(STEP_TEST_BEHAVIOR).filter(([, mode]) => mode === 'live').map(([type]) => type).sort();
    expect(live).toEqual(['play_media', 'show_text', 'tts_speak']);
  });

  test('the clear steps from /clear are dry runs, though one of them is only visual', () => {
    expect(STEP_TEST_BEHAVIOR.clear_overlay_chat).toBe('dry_run');
    expect(STEP_TEST_BEHAVIOR.twitch_clear_chat).toBe('dry_run');
  });
});

// --- Executor dry runs -----------------------------------------------------------------

/** One realistic payload per step type. A Record, so a new type fails the typecheck here too. */
const SAMPLE_PAYLOADS: Record<ActionStepType, unknown> = {
  show_text: { template: '{actor} cheered {amount}', durationMs: 5000, style: 'banner' },
  play_media: { assetIds: ['asset-1'], selection: 'first' },
  tts_speak: { template: '{actor} says hi' },
  send_chat: { template: 'thanks {actor}', sender: 'bot' },
  llm_response: {
    template: '{message}', systemPrompt: '', systemPromptMode: 'enhance', chatHistoryLines: 0,
    interactionHistory: 0, examples: [], allowTags: [], denyTags: [], allowDecline: false, mention: true,
  },
  obs_scene: { sceneName: 'Scene - BRB' },
  obs_transition: {},
  twitch_shoutout: { loginTemplate: '{arg1}' },
  twitch_whisper: { loginTemplate: '{arg1}', template: '{rest}' },
  twitch_timeout: { loginTemplate: '{arg1}', secondsTemplate: '{arg2}', reasonTemplate: '{rest2}' },
  twitch_ban: { loginTemplate: '{arg1}', reasonTemplate: '{rest}' },
  set_wind_down: { active: true },
  set_pinned_topic: { template: '{input}' },
  clear_pinned_card: {},
  clear_overlay_chat: {},
  twitch_clear_chat: {},
  adjust_counter: { counterId: 'counter-1', mode: 'add', amountTemplate: '1' },
  quote_add: { textTemplate: '{input}', slugTemplate: '', replyTemplate: 'Saved #{quoteNumber}' },
  quote_show: { queryTemplate: '{arg1}', messageTemplate: '#{quoteNumber}: {quoteText}' },
};

function stepOf(type: ActionStepType, index = 0): ActionStep {
  return { id: `step-${type}`, position: index, enabled: true, delayMs: 0, type, payload: SAMPLE_PAYLOADS[type] } as ActionStep;
}

function actionOf(steps: ActionStep[]): Action {
  return {
    id: 'action-1', name: 'Everything', description: '', enabled: true, quickDisable: false, queueId: null, steps,
    createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
  };
}

/** Every outward or stateful seam records its call, so a test run can prove it made none. */
function spiedExecutor(target: Action) {
  const outward: string[] = [];
  const broadcasts: string[] = [];
  const played: string[] = [];
  const spoken: string[] = [];
  const note = (name: string) => () => { outward.push(name); };
  const deps: ActionExecutorDeps = {
    state: new RuntimeState(),
    loadAction: () => target,
    resolveMedia: () => ({
      id: 'asset-1', label: 'Horn', kind: 'audio', sourceType: 'local', src: '/sounds/horn.mp3', volume: 1,
      maxDurationMs: null, enabled: true, available: true,
      createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
    }),
    delay: async () => {},
    broadcast: event => { broadcasts.push(event); },
    playMedia: media => { played.push(media.src); },
    speakText: async text => { spoken.push(text); },
    sendChat: async () => { outward.push('sendChat'); },
    askLlm: async () => { outward.push('askLlm'); return 'reply'; },
    recordInteraction: note('recordInteraction'),
    switchObsScene: async () => { outward.push('switchObsScene'); },
    triggerObsTransition: async () => { outward.push('triggerObsTransition'); },
    sendShoutout: async () => { outward.push('sendShoutout'); },
    sendWhisper: async () => { outward.push('sendWhisper'); },
    timeoutUser: async () => { outward.push('timeoutUser'); },
    banUser: async () => { outward.push('banUser'); },
    applyWindDownTitle: async () => { outward.push('applyWindDownTitle'); },
    setPinnedTopic: note('setPinnedTopic'),
    clearPinnedCard: note('clearPinnedCard'),
    clearScreenChat: note('clearScreenChat'),
    clearTwitchChat: async () => { outward.push('clearTwitchChat'); },
    adjustCounter: () => { outward.push('adjustCounter'); return null; },
    findCounter: () => ({ id: 'counter-1', key: 'deaths', label: 'Deaths', value: 4, createdAt: '', updatedAt: '' }),
    addQuote: () => { outward.push('addQuote'); throw new Error('unreachable'); },
    resolveQuote: () => { outward.push('resolveQuote'); return null; },
    recordQuoteShown: note('recordQuoteShown'),
  };
  return { executor: createActionExecutor(deps), outward, broadcasts, played, spoken };
}

const ALL_TYPES = Object.keys(SAMPLE_PAYLOADS) as ActionStepType[];
const GENERIC = buildTestContext(null);

describe('a test run', () => {
  test('dry-runs every outward or stateful step: no seam is called, each says what it would do', async () => {
    const h = spiedExecutor(actionOf(ALL_TYPES.map((type, index) => stepOf(type, index))));
    const windDownBefore = getWindDownState().active;

    const result = await h.executor.runAction('action-1', GENERIC, { test: true });

    expect(h.outward).toEqual([]);
    expect(getWindDownState().active).toBe(windDownBefore);
    for (const step of result.steps) {
      if (STEP_TEST_BEHAVIOR[step.type] === 'live') {
        expect(step.status).toBe('succeeded');
      } else {
        expect(step.status).toBe('skipped');
        expect(step.detail.startsWith(TEST_SKIP_PREFIX)).toBe(true);
      }
    }
  });

  test('still runs the overlay steps for real, with the placeholders filled in', async () => {
    const h = spiedExecutor(actionOf([stepOf('show_text', 0), stepOf('play_media', 1), stepOf('tts_speak', 2)]));

    const result = await h.executor.runAction('action-1', GENERIC, { test: true });

    expect(result.status).toBe('succeeded');
    expect(h.broadcasts).toEqual(['overlay:text']);
    expect(h.played).toEqual(['/sounds/horn.mp3']);
    expect(h.spoken).toEqual(['TestViewer says hi']);
  });

  test('a timeout step makes no Twitch call and records what it would have done', async () => {
    const h = spiedExecutor(actionOf([stepOf('twitch_timeout')]));

    const result = await h.executor.runAction('action-1', GENERIC, { test: true });

    expect(h.outward).toEqual([]);
    expect(result.steps[0]).toMatchObject({
      status: 'skipped',
      detail: 'Skipped in test: would time out test_viewer for 60s (reason: "testing")',
    });
  });

  test('the dry-run lines read back the rendered templates', async () => {
    const h = spiedExecutor(actionOf(ALL_TYPES.map((type, index) => stepOf(type, index))));
    const result = await h.executor.runAction('action-1', GENERIC, { test: true });
    const detail = (type: ActionStepType) => result.steps.find(step => step.type === type)!.detail.slice(TEST_SKIP_PREFIX.length);

    expect(detail('send_chat')).toBe('would send to chat as bot: "thanks TestViewer"');
    expect(detail('twitch_ban')).toBe('would ban test_viewer (reason: "60 testing")');
    expect(detail('twitch_shoutout')).toBe('would shout out test_viewer');
    expect(detail('twitch_whisper')).toBe('would whisper test_viewer: "60 testing"');
    expect(detail('obs_scene')).toBe('would switch OBS to the scene "Scene - BRB"');
    expect(detail('adjust_counter')).toBe('would add 1 to the counter "deaths"');
    expect(detail('clear_overlay_chat')).toBe('would clear the on-screen chat');
    expect(detail('twitch_clear_chat')).toBe('would clear Twitch chat for everyone');
    expect(detail('quote_show')).toBe('would look up the quote "test_viewer" and announce it in chat');
  });

  test('a real run (no test flag) still dispatches every step', async () => {
    const h = spiedExecutor(actionOf([stepOf('twitch_timeout')]));
    await h.executor.runAction('action-1', GENERIC);
    expect(h.outward).toEqual(['timeoutUser']);
  });
});

// --- Context per trigger kind ------------------------------------------------------------

describe('built-in sample context', () => {
  const t = (trigger: TestContextTrigger) => buildTestContext(trigger, resolveTestValues());

  test('covers every trigger kind', () => {
    const samples: Record<AutomationTriggerKind, TestContextTrigger> = {
      reward: { kind: 'reward', config: { rewardId: 'r1' } },
      twitch_event: { kind: 'twitch_event', config: { eventKind: 'cheer' } },
      chat_phrase: { kind: 'chat_phrase', config: { phrase: 'hello', match: 'contains', roles: [] } },
      viewer_command: { kind: 'viewer_command', config: { command: '!so', aliases: [], roles: [] } },
      dashboard_slash: { kind: 'dashboard_slash', config: { command: '/timeout', aliases: [] } },
      manual: { kind: 'manual', config: { label: 'Intermission' } },
      module_activate: { kind: 'module_activate', config: {} },
      module_deactivate: { kind: 'module_deactivate', config: {} },
      redis_event: { kind: 'redis_event', config: { appId: 'a', eventName: 'e' } },
    };
    expect(Object.keys(samples).sort()).toEqual([...TRIGGER_KINDS].sort());
    for (const sample of Object.values(samples)) expect(() => t(sample)).not.toThrow();
  });

  test('reward: viewer, reward title and the redeem input', () => {
    expect(t({ kind: 'reward', config: { rewardId: 'r1' } })).toEqual({
      actor: 'TestViewer', login: 'test_viewer', rewardTitle: 'Test Reward',
      input: 'This is a test', args: ['This', 'is', 'a', 'test'],
    });
  });

  test('twitch events: each kind carries its own amount', () => {
    const event = (eventKind: 'follow' | 'sub' | 'gift' | 'cheer' | 'raid') => t({ kind: 'twitch_event', config: { eventKind } });
    expect(event('follow')).toEqual({ actor: 'TestViewer', login: 'test_viewer' });
    expect(event('sub')).toEqual({ actor: 'TestViewer', login: 'test_viewer', tier: 'Tier 1', months: 3 });
    expect(event('gift')).toEqual({ actor: 'TestViewer', login: 'test_viewer', amount: 5 });
    expect(event('cheer')).toEqual({ actor: 'TestViewer', login: 'test_viewer', amount: 100 });
    expect(event('raid')).toEqual({ actor: 'TestViewer', login: 'test_viewer', amount: 25 });
  });

  test('chat phrase: the message contains the phrase, and the remainder follows the match rule', () => {
    const phrase = (match: 'exact' | 'contains' | 'starts_with') => t({ kind: 'chat_phrase', config: { phrase: 'hello', match, roles: [] } });
    expect(phrase('exact')).toMatchObject({ message: 'hello', input: '', args: [] });
    expect(phrase('starts_with')).toMatchObject({ message: 'hello This is a test message', input: 'This is a test message' });
    expect(phrase('contains')).toMatchObject({ message: 'This is a test message hello', input: 'This is a test message hello' });
    expect(phrase('exact')).toMatchObject({ actor: 'TestViewer', login: 'test_viewer', role: 'regular', tags: [] });
  });

  test('viewer command: {arg1} {arg2} {rest} come from the command arguments', () => {
    expect(t({ kind: 'viewer_command', config: { command: '!so', aliases: [], roles: [] } })).toMatchObject({
      actor: 'TestViewer', login: 'test_viewer', message: '!so test_viewer 60 testing',
      input: 'test_viewer 60 testing', args: ['test_viewer', '60', 'testing'],
    });
  });

  test('dashboard slash: the target is the first argument, like a real /command', () => {
    expect(t({ kind: 'dashboard_slash', config: { command: '/timeout', aliases: [] } })).toEqual({
      actor: 'test_viewer', login: 'test_viewer', message: '/timeout test_viewer 60 testing',
      input: 'test_viewer 60 testing', args: ['test_viewer', '60', 'testing'],
    });
  });

  test('manual: no viewer, like a Quick actions press', () => {
    expect(t({ kind: 'manual', config: { label: 'x' } })).toEqual({});
  });

  test('module lifecycle: the real module name when known, else the placeholder', () => {
    expect(buildTestContext({ kind: 'module_activate', config: {} }, resolveTestValues(), { moduleName: 'Factorio' }))
      .toEqual({ module: 'Factorio' });
    expect(t({ kind: 'module_deactivate', config: {} })).toEqual({ module: 'Test Module' });
  });

  test('redis event: a viewer and an empty data payload', () => {
    expect(t({ kind: 'redis_event', config: { appId: 'a', eventName: 'e' } })).toEqual({ actor: 'TestViewer', login: 'test_viewer', data: {} });
  });

  test('a bare Action gets every common token filled', () => {
    expect(GENERIC).toMatchObject({ actor: 'TestViewer', login: 'test_viewer', amount: 100, months: 3, tier: 'Tier 1', rewardTitle: 'Test Reward' });
  });

  test('the one-line preview names the filled tokens', () => {
    expect(describeTestContext(t({ kind: 'twitch_event', config: { eventKind: 'raid' } })))
      .toBe('{actor}=TestViewer · {login}=test_viewer · {amount}=25');
    expect(describeTestContext({})).toBe('');
  });
});

// --- Overrides ------------------------------------------------------------------------

describe('test value overrides', () => {
  test('an override beats the built-in; blank means the built-in', () => {
    saveTestValueOverrides({ displayName: 'Sorlus', bits: '500', login: '   ' });
    const values = getResolvedTestValues();
    expect(values.displayName).toBe('Sorlus');
    expect(values.bits).toBe('500');
    expect(values.login).toBe(BUILT_IN_TEST_VALUES.login);
    expect(buildTestContext({ kind: 'twitch_event', config: { eventKind: 'cheer' } }, values))
      .toEqual({ actor: 'Sorlus', login: 'test_viewer', amount: 500 });
  });

  test('a save replaces the set: a key left out goes back to the built-in', () => {
    saveTestValueOverrides({ displayName: 'Sorlus' });
    saveTestValueOverrides({ bits: '7' });
    expect(getResolvedTestValues().displayName).toBe('TestViewer');
    expect(getResolvedTestValues().bits).toBe('7');
  });

  test('typing the built-in back in stores nothing', () => {
    saveTestValueOverrides({ displayName: 'TestViewer' });
    expect(db.prepare('select count(*) as n from automation_test_values').get()).toEqual({ n: 0 });
  });

  test('rejects unknown keys and non-numeric numbers, all-or-nothing', () => {
    expect(() => saveTestValueOverrides({ nope: 'x' })).toThrow('Unknown test value "nope".');
    expect(() => saveTestValueOverrides({ displayName: 'Sorlus', bits: 'lots' })).toThrow('Bits cheered must be a whole number');
    expect(getResolvedTestValues().displayName).toBe('TestViewer');
  });

  test('every key has a built-in', () => {
    for (const key of TEST_VALUE_KEYS) expect(BUILT_IN_TEST_VALUES[key].length).toBeGreaterThan(0);
  });
});

// --- Dispatcher test mode ----------------------------------------------------------------

describe('a trigger test run', () => {
  let actionId = '';
  beforeAll(() => {
    actionId = createAction({
      name: 'testRun.test raid thanks', description: '', enabled: true, quickDisable: false,
      steps: [{ type: 'send_chat', enabled: true, delayMs: 0, payload: { template: 'thanks {actor}', sender: 'bot' } }],
    }).id;
  });

  function setup() {
    const calls: Array<{ context: TemplateContext; test: boolean }> = [];
    const dispatcher = createTriggerDispatcher({
      runAction: async (id, context, options) => {
        calls.push({ context, test: options?.test === true });
        return { actionId: id, status: 'succeeded', steps: [], ranAt: '' };
      },
      getActiveModuleId: () => null,
      getBotLogin: () => null,
      getModuleName: id => (id === 'mod-x' ? 'Factorio' : null),
    });
    return { dispatcher, calls };
  }

  function makeTrigger(input: Record<string, unknown>) {
    return createAutomationTrigger({
      name: 'Raid', actions: [{ actionId, position: 0, enabled: true }], moduleId: null, enabled: true,
      globalCooldownMs: 60_000, userCooldownMs: 0, conditions: [], ...input,
    } as never);
  }

  test('fills the placeholders for its kind, ignoring any passed context, and flags the run as a test', async () => {
    const created = makeTrigger({ kind: 'twitch_event', config: { eventKind: 'raid' } });
    const { dispatcher, calls } = setup();

    const result = await dispatcher.runTriggerManually(created.id, { actor: 'ignored' }, { test: true });

    expect(calls).toEqual([{ context: { actor: 'TestViewer', login: 'test_viewer', amount: 25 }, test: true }]);
    expect(result.testContext).toEqual({ actor: 'TestViewer', login: 'test_viewer', amount: 25 });
  });

  test('uses the stored overrides', async () => {
    saveTestValueOverrides({ raidViewers: '1234' });
    const created = makeTrigger({ kind: 'twitch_event', config: { eventKind: 'raid' } });
    const { dispatcher, calls } = setup();

    await dispatcher.runTriggerManually(created.id, {}, { test: true });

    expect(calls[0]!.context.amount).toBe(1234);
  });

  test('writes no run row, so it can never put the real trigger on cooldown', async () => {
    const created = makeTrigger({ kind: 'twitch_event', config: { eventKind: 'raid' } });
    const { dispatcher } = setup();

    await dispatcher.runTriggerManually(created.id, {}, { test: true });

    expect(db.prepare('select count(*) as n from automation_runs where trigger_id = ?').get(created.id)).toEqual({ n: 0 });
  });

  test('a lifecycle trigger renders its own module name', async () => {
    db.prepare(`insert or ignore into category_modules (id, name, enabled, created_at, updated_at)
      values ('mod-x', 'Factorio', 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z')`).run();
    const created = makeTrigger({ kind: 'module_activate', moduleId: 'mod-x', config: {} });
    const { dispatcher, calls } = setup();

    await dispatcher.runTriggerManually(created.id, {}, { test: true });

    expect(calls[0]!.context).toEqual({ module: 'Factorio' });
  });

  test('a plain manual run is untouched: real context, no test flag, a run row', async () => {
    const created = makeTrigger({ kind: 'manual', config: { label: 'Go' } });
    const { dispatcher, calls } = setup();

    await dispatcher.runTriggerManually(created.id, { actor: 'Real' });

    expect(calls).toEqual([{ context: { actor: 'Real' }, test: false }]);
    expect(db.prepare('select count(*) as n from automation_runs where trigger_id = ?').get(created.id)).toEqual({ n: 1 });
  });
});

// --- Routes, end to end -------------------------------------------------------------------

describe('routes', () => {
  const OPERATOR = 'test-run-operator-token';
  let server: Server;
  let base = '';
  let savedToken = '';
  const realFetch = globalThis.fetch;
  const outbound: string[] = [];
  let timeoutTriggerId = '';
  let timeoutActionId = '';

  beforeAll(async () => {
    savedToken = config.dashboardToken;
    config.dashboardToken = OPERATOR;

    // The real executor and its real Twitch defaults: only the network is watched.
    const executor = createActionExecutor({ resolveMedia: () => null, state: new RuntimeState() });
    const dispatcher = createTriggerDispatcher({
      runAction: (id, context, options) => executor.runAction(id, context, options),
      getActiveModuleId: () => null,
      getBotLogin: () => null,
    });

    timeoutActionId = createAction({
      name: 'testRun.test timeout', description: '', enabled: true, quickDisable: false,
      steps: [{
        type: 'twitch_timeout', enabled: true, delayMs: 0,
        payload: { loginTemplate: '{arg1}', secondsTemplate: '{arg2}', reasonTemplate: '{rest2}' },
      }],
    }).id;
    timeoutTriggerId = createAutomationTrigger({
      kind: 'dashboard_slash', name: 'Timeout', actions: [{ actionId: timeoutActionId, position: 0, enabled: true }],
      conditions: [], moduleId: null, enabled: true, globalCooldownMs: 0, userCooldownMs: 0,
      config: { command: '/testruntimeout', aliases: [] },
    } as never).id;

    const app = express();
    app.use(express.json());
    app.use('/api', requireDashboardToken);
    registerActionRoutes(app, executor);
    registerAutomationTriggerRoutes(app, dispatcher);
    registerTestValueRoutes(app);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith(base)) {
        outbound.push(url);
        throw new Error(`Unexpected outbound request in a test run: ${url}`);
      }
      return realFetch(input, init);
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    config.dashboardToken = savedToken;
    if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const operator = { Authorization: `Bearer ${OPERATOR}`, 'Content-Type': 'application/json' };

  test('a trigger Test of a timeout step makes no Twitch call and says what it would do', async () => {
    const response = await fetch(`${base}/api/automation/triggers/${timeoutTriggerId}/run`, {
      method: 'POST', headers: operator, body: JSON.stringify({ test: true }),
    });
    expect(response.status).toBe(200);
    const result = await response.json() as TriggerRunResult;

    expect(outbound).toEqual([]);
    expect(result.testContext?.login).toBe('test_viewer');
    expect(result.actions[0]!.steps[0]).toMatchObject({
      type: 'twitch_timeout',
      status: 'skipped',
      detail: 'Skipped in test: would time out test_viewer for 60s (reason: "testing")',
    });
  });

  test('an Action Test uses the generic placeholders and dry-runs too', async () => {
    const response = await fetch(`${base}/api/actions/${timeoutActionId}/run`, {
      method: 'POST', headers: operator, body: JSON.stringify({ test: true }),
    });
    const result = await response.json() as ActionRunResult;

    expect(outbound).toEqual([]);
    expect(result.testContext?.actor).toBe('TestViewer');
    expect(result.steps[0]!.detail).toBe('Skipped in test: would time out test_viewer for 60s (reason: "testing")');
  });

  test('the operator reads and saves test values', async () => {
    const saved = await fetch(`${base}/api/automation/test-values`, {
      method: 'PUT', headers: operator, body: JSON.stringify({ overrides: { bits: '250' } }),
    });
    expect(saved.status).toBe(200);
    const body = await saved.json() as TestValuesResponse;
    expect(body.overrides).toEqual({ bits: '250' });
    expect(body.builtIns.bits).toBe('100');

    const bad = await fetch(`${base}/api/automation/test-values`, {
      method: 'PUT', headers: operator, body: JSON.stringify({ overrides: { bits: '-1' } }),
    });
    expect(bad.status).toBe(400);
  });

  test('the overlay token can neither read nor write test values, nor run a test', async () => {
    const token = getOverlayToken();
    expect((await fetch(`${base}/api/automation/test-values?token=${token}`)).status).toBe(403);
    const put = await fetch(`${base}/api/automation/test-values?token=${token}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ overrides: { bits: '9' } }),
    });
    expect(put.status).toBe(403);
    const run = await fetch(`${base}/api/automation/triggers/${timeoutTriggerId}/run?token=${token}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ test: true }),
    });
    expect(run.status).toBe(403);
  });
});
