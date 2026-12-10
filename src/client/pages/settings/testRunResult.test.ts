import { describe, expect, test } from 'bun:test';
import type { ActionRunResult, ActionStepResult, TriggerRunResult } from '../../../shared/api';
import {
  actionRunResultTone,
  runResultTone,
  runStepLines,
  summarizeActionRunResult,
  summarizeRunResult,
  testValuesPreview,
} from './automation';

// How Settings reads a test run back: dry runs are expected, so they never make a
// test look broken, and the "would …" line is what the operator sees.

const ran: ActionStepResult = { stepId: 's1', type: 'show_text', status: 'succeeded', detail: '' };
const dry: ActionStepResult = {
  stepId: 's2', type: 'twitch_timeout', status: 'skipped',
  detail: 'Skipped in test: would time out test_viewer for 60s (reason: "testing")',
};
const emptySkip: ActionStepResult = { stepId: 's3', type: 'tts_speak', status: 'skipped', detail: 'The TTS template rendered empty.' };
const failed: ActionStepResult = { stepId: 's4', type: 'play_media', status: 'failed', detail: 'boom' };

function actionRun(steps: ActionStepResult[], test = true): ActionRunResult {
  return { actionId: 'a1', status: 'partial', steps, ranAt: '', ...(test ? { testContext: { actor: 'TestViewer' } } : {}) };
}

describe('test run results', () => {
  test('a test whose only skips are dry runs reads as clean', () => {
    expect(actionRunResultTone(actionRun([ran, dry]))).toBe('ok');
    expect(summarizeActionRunResult(actionRun([ran, dry]))).toBe('Test: 1 step ran for real, 1 dry run (not sent).');
  });

  test('a real skip or a failure inside a test still shows', () => {
    expect(actionRunResultTone(actionRun([ran, dry, emptySkip]))).toBe('warn');
    expect(actionRunResultTone(actionRun([ran, failed]))).toBe('error');
    expect(summarizeActionRunResult(actionRun([dry, emptySkip, failed])))
      .toBe('Test: 0 steps ran for real, 1 dry run (not sent), 1 skipped, 1 failed.');
  });

  test('a real run keeps the old wording', () => {
    const real: ActionRunResult = { actionId: 'a1', status: 'succeeded', steps: [ran], ranAt: '' };
    expect(summarizeActionRunResult(real)).toBe('Ran 1 step.');
  });

  test('the trigger variant flattens every action\'s steps', () => {
    const result: TriggerRunResult = {
      status: 'skipped',
      actions: [actionRun([dry]), actionRun([dry])],
      testContext: { actor: 'TestViewer' },
    };
    expect(runResultTone(result)).toBe('ok');
    expect(summarizeRunResult(result)).toBe('Test: 0 steps ran for real, 2 dry runs (not sent).');
  });

  test('step lines label dry runs and drop the prefix', () => {
    expect(runStepLines([ran, dry, emptySkip])).toEqual([
      { key: 's2', label: 'Twitch timeout', status: 'dry run', tone: 'dry', detail: 'would time out test_viewer for 60s (reason: "testing")' },
      { key: 's3', label: 'Speak (TTS)', status: 'skipped', tone: 'skipped', detail: 'The TTS template rendered empty.' },
    ]);
  });
});

describe('the Test button preview', () => {
  test('shows the kind\'s placeholders, with saved overrides winning', () => {
    const raid = { kind: 'twitch_event', config: { eventKind: 'raid' } } as const;
    expect(testValuesPreview(raid, {})).toBe('{actor}=TestViewer · {login}=test_viewer · {amount}=25');
    expect(testValuesPreview(raid, { raidViewers: '400', displayName: '' }))
      .toBe('{actor}=TestViewer · {login}=test_viewer · {amount}=400');
  });

  test('says so when a kind carries no viewer values', () => {
    expect(testValuesPreview({ kind: 'manual', config: { label: 'x' } }, {})).toBe('no viewer values: a real run of this kind carries none');
  });
});
