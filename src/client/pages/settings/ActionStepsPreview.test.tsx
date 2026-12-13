import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Action, ActionStep, ActionStepType, MediaAsset } from '../../../shared/api';
import { STEP_TEST_BEHAVIOR } from '../../../shared/testRun';
import { inlineStepLine, STEP_TYPES, stepTestTag } from './automation';
import { ActionStepsPreview } from './ActionStepsPreview';

const step = (id: string, type: ActionStepType, payload: unknown, enabled = true): ActionStep =>
  ({ id, position: 0, enabled, delayMs: 0, type, payload } as ActionStep);

const raid: Action = {
  id: 'ac_raid',
  name: 'Raid alert',
  description: '',
  enabled: true,
  quickDisable: false,
  queueId: null,
  createdAt: '',
  updatedAt: '',
  steps: [
    step('s1', 'show_text', { template: '{actor} is raiding!', durationMs: 6000, style: 'banner' }),
    step('s2', 'play_media', { assetIds: ['horn'], selection: 'first' }),
    step('s3', 'twitch_shoutout', { loginTemplate: '{login}' }),
    step('s4', 'send_chat', { template: 'Welcome raiders', sender: 'bot' }, false),
  ],
};

const horn: MediaAsset = {
  id: 'horn', label: 'Air horn', kind: 'audio', sourceType: 'local', src: '/sounds/horn.mp3', volume: 1,
  maxDurationMs: null, enabled: true, available: true, createdAt: '', updatedAt: '',
};

describe('step test-behavior tags', () => {
  test('every step type is tagged from STEP_TEST_BEHAVIOR: live runs, everything else is a dry run', () => {
    for (const type of STEP_TYPES) {
      const tag = stepTestTag({ type, enabled: true });
      expect(tag.label).toBe(STEP_TEST_BEHAVIOR[type] === 'live' ? 'runs in test' : 'dry run in test');
    }
  });

  test('overlay-only steps run; Twitch, chat and stored-state steps are dry runs', () => {
    expect(stepTestTag({ type: 'show_text', enabled: true }).label).toBe('runs in test');
    expect(stepTestTag({ type: 'play_media', enabled: true }).label).toBe('runs in test');
    expect(stepTestTag({ type: 'tts_speak', enabled: true }).label).toBe('runs in test');
    expect(stepTestTag({ type: 'twitch_shoutout', enabled: true }).label).toBe('dry run in test');
    expect(stepTestTag({ type: 'clear_overlay_chat', enabled: true }).label).toBe('dry run in test');
    expect(stepTestTag({ type: 'adjust_counter', enabled: true }).label).toBe('dry run in test');
  });

  test('a step switched off says off, not what a test would do with it', () => {
    expect(stepTestTag({ type: 'show_text', enabled: false })).toMatchObject({ label: 'off', tone: 'off' });
  });
});

describe('inline step line', () => {
  test('a media step names its assets once they are known, and only counts them before', () => {
    expect(inlineStepLine(raid.steps[1]!, [horn])).toBe('Air horn');
    expect(inlineStepLine(raid.steps[1]!, undefined)).toBe('1 asset');
  });
});

describe('ActionStepsPreview', () => {
  const html = renderToStaticMarkup(
    <ActionStepsPreview action={raid} usedBy={2} assets={[horn]} onOpen={() => undefined} />,
  );

  test('lists the steps in order with their test tags', () => {
    const order = ['Show overlay text', 'Play media', 'Twitch shoutout', 'Send chat message'].map(label => html.indexOf(label));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html.match(/runs in test/g)).toHaveLength(2);
    expect(html.match(/dry run in test/g)).toHaveLength(1);
    expect(html).toContain('>off<');
    expect(html).toContain('{actor} is raiding!');
    expect(html).toContain('Air horn');
  });

  test('says how many steps and triggers, and links to the action', () => {
    expect(html).toContain('4 steps · used by 2 triggers');
    expect(html).toContain('open action →');
  });
});
