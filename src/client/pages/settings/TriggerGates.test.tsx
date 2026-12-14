import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { TriggerGate, TriggerGateReason } from '../../../shared/api';
import { GATE_REASON_LABELS, gateSentence, TriggerGatesList } from './TriggerGates';

// C2: the trigger editor's "Didn't fire" list says why a matched trigger didn't run.

const gate = (overrides: Partial<TriggerGate> = {}): TriggerGate => ({
  at: new Date(Date.now() - 5_000).toISOString(),
  reason: 'global_cooldown',
  detail: 'global cooldown, 12 s left',
  login: 'ada',
  remainingMs: 12_000,
  ...overrides,
});

describe('the "Didn\'t fire" list', () => {
  test('each skip shows what stopped it, the reason as a sentence, and when', () => {
    const html = renderToStaticMarkup(<TriggerGatesList gates={[
      gate(),
      gate({ reason: 'condition', detail: "its conditions weren't met", remainingMs: null }),
    ]} />);
    expect(html).toContain('<span class="trigger-gate-reason">cooldown</span>');
    expect(html).toContain('Global cooldown, 12 s left.');
    expect(html).toContain('<span class="trigger-gate-reason">condition</span>');
    expect(html).toContain('Its conditions weren&#x27;t met.');
    expect(html).toContain('just now');
    expect(html.match(/<li /g)).toHaveLength(2);
  });

  test('an empty list says nothing was skipped', () => {
    expect(renderToStaticMarkup(<TriggerGatesList gates={[]} />)).toContain('Nothing skipped since Narya started.');
  });

  test('every reason has a label', () => {
    const reasons: TriggerGateReason[] = ['module_inactive', 'role', 'condition', 'no_enabled_action', 'global_cooldown', 'user_cooldown', 'duplicate'];
    expect(Object.keys(GATE_REASON_LABELS).sort()).toEqual([...reasons].sort());
  });

  test('gateSentence capitalizes and ends the server\'s detail', () => {
    expect(gateSentence({ detail: 'none of its actions are enabled' })).toBe('None of its actions are enabled.');
  });
});
