import React, { useEffect } from 'react';
import type { ActionStepResult, TemplateContext } from '../../../shared/api';
import {
  BUILT_IN_TEST_VALUES,
  describeTestContext,
  MAX_TEST_VALUE_LENGTH,
  NUMERIC_TEST_VALUE_KEYS,
  TEST_VALUE_KEYS,
  TEST_VALUE_LABELS,
  type TestValueKey,
  type TestValueOverrides,
  type TestValues,
} from '../../../shared/testRun';
import { getTestValues, saveTestValues } from '../../services/dashboard';
import { runStepLines } from './automation';
import { FormUnavailable, SettingsStatus, useSettingsForm } from './shared';

// --- Run result pieces ------------------------------------------------------------

/** Every step that did not simply succeed, with a test's dry runs reading "dry run". */
export function RunStepList({ steps }: { steps: ActionStepResult[] }) {
  const lines = runStepLines(steps);
  if (lines.length === 0) return null;
  return (
    <ul className="action-run-steps">
      {lines.map(line => (
        <li key={line.key}>
          <span className={`action-run-step-status action-run-step-status--${line.tone}`}>{line.status}</span>
          <b>{line.label}</b>
          <span>{line.detail}</span>
        </li>
      ))}
    </ul>
  );
}

/** The placeholders a finished test actually used. */
export function TestValuesUsed({ context }: { context: TemplateContext }) {
  return (
    <div className="test-values-used">
      <span className="test-values-used-label">Filled with</span>
      <code>{describeTestContext(context) || 'no viewer values (this kind carries none)'}</code>
    </div>
  );
}

// --- Editable test values -----------------------------------------------------------

const GROUPS: ReadonlyArray<{ label: string; keys: TestValueKey[] }> = [
  { label: 'Viewer', keys: ['displayName', 'login'] },
  { label: 'Chat and commands', keys: ['chatMessage', 'commandArgs'] },
  { label: 'Channel points', keys: ['rewardTitle', 'redeemInput'] },
  { label: 'Twitch events', keys: ['bits', 'raidViewers', 'giftCount', 'subMonths', 'subTier'] },
  { label: 'Modules', keys: ['moduleName'] },
];

const EMPTY: TestValues = Object.fromEntries(TEST_VALUE_KEYS.map(key => [key, ''])) as TestValues;

function toForm(overrides: Partial<Record<string, string>>): TestValues {
  const form = { ...EMPTY };
  for (const key of TEST_VALUE_KEYS) form[key] = overrides[key] ?? '';
  return form;
}

function toOverrides(form: TestValues): TestValueOverrides {
  const overrides: TestValueOverrides = {};
  for (const key of TEST_VALUE_KEYS) {
    const value = form[key].trim();
    if (value) overrides[key] = value;
  }
  return overrides;
}

/**
 * Settings → Triggers "Test values": the placeholders a Test press fills in. Each
 * field shows its built-in as the placeholder, so an empty field reads as "the
 * built-in is in use" and clearing one puts it back. Saved values reach `onConfirmed`
 * so the Test button's preview line always matches what the server will use.
 */
export function TestValuesSection({ onConfirmed }: { onConfirmed: (overrides: TestValueOverrides) => void }) {
  const form = useSettingsForm<TestValues>({
    initial: EMPTY,
    load: () => getTestValues().then(response => toForm(response.overrides)),
    loadError: 'Could not load the test values',
    save: next => saveTestValues(toOverrides(next)).then(response => toForm(response.overrides)),
    saveError: 'Could not save the test values',
    unsavedLabel: 'the test values',
  });
  const { value, setValue, loading, saving, message, error, confirmed } = form;
  const disabled = loading || saving || form.face !== 'form';
  const changed = TEST_VALUE_KEYS.filter(key => confirmed[key].trim()).length;

  useEffect(() => { onConfirmed(toOverrides(confirmed)); }, [confirmed, onConfirmed]);

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void form.submit(value, 'Test values saved');
  };

  return (
    <details className="set-group test-values">
      <summary className="set-group-label test-values-summary">
        Test values
        <span className="test-values-count">
          {changed === 0 ? 'built-ins' : `${changed} changed`}
        </span>
      </summary>
      <div className="set-sub">
        What the Test button fills in for {'{actor}'}, {'{amount}'}, {'{input}'} and the rest. Leave a field
        blank to use the built-in shown in grey. A test only runs overlay steps for real (text, media, TTS);
        everything that would reach Twitch, OBS, chat, an LLM or saved data is a dry run.
      </div>
      {form.face === 'unavailable' ? (
        <>
          <SettingsStatus error={error} announce={false} />
          <FormUnavailable title="Test values unavailable" onRetry={form.retry} retrying={loading} />
        </>
      ) : (
        <form onSubmit={handleSubmit}>
          {GROUPS.map(group => (
            <div className="test-values-group" key={group.label}>
              <div className="split-group-label">{group.label}</div>
              <div className="test-values-grid">
                {group.keys.map(key => (
                  <label className="field" key={key}>
                    <span>{TEST_VALUE_LABELS[key].label} <code className="test-values-token">{TEST_VALUE_LABELS[key].token}</code></span>
                    <input
                      value={value[key]}
                      disabled={disabled}
                      maxLength={MAX_TEST_VALUE_LENGTH}
                      inputMode={NUMERIC_TEST_VALUE_KEYS.has(key) ? 'numeric' : undefined}
                      placeholder={BUILT_IN_TEST_VALUES[key]}
                      onChange={event => setValue(current => ({ ...current, [key]: event.target.value }))}
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
          <SettingsStatus message={message} error={error} />
          <div className="command-settings-actions">
            <button className="modbtn gold" type="submit" disabled={disabled || !form.dirty}>
              {saving ? 'Saving...' : 'Save test values'}
            </button>
            <button
              className="modbtn"
              type="button"
              disabled={disabled || TEST_VALUE_KEYS.every(key => !value[key])}
              onClick={() => setValue({ ...EMPTY })}
            >
              Use all built-ins
            </button>
          </div>
        </form>
      )}
    </details>
  );
}
