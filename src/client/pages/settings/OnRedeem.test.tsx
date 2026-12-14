import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Action, AutomationTrigger } from '../../../shared/api';
import { OnRedeem } from './OnRedeem';
import type { RedeemBinding } from './rewardRedeem';

const trigger = { id: 't1', kind: 'reward', name: 'Dino time', enabled: true, actions: [], conditions: [], moduleId: null, globalCooldownMs: 0, userCooldownMs: 0, config: { rewardId: 'r1' }, createdAt: '', updatedAt: '' } as AutomationTrigger;
const action = { id: 'a1', name: 'Play: dinosaur', description: '', enabled: true, queueId: 'media', steps: [], createdAt: '', updatedAt: '' } as Action;

const props = {
  needsInput: false,
  mediaOptions: [],
  listsLoaded: true,
  listsFailed: false,
  onRetry: () => {},
  busy: false,
  onCreate: () => {},
  onOpenTrigger: () => {},
  onOpenAction: () => {},
};
const buttons = (html: string) => [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(m => ({ attrs: m[1]!, text: m[2]! }));

describe('Viewer rewards → On redeem', () => {
  test('bound: names the trigger and the Action, each a button into its editor (never a form submit)', () => {
    const bindings: RedeemBinding[] = [{ trigger, actions: [action], missingActions: 0 }];
    const html = renderToStaticMarkup(<OnRedeem {...props} bindings={bindings} />);
    expect(html).toContain('data-testid="on-redeem-bound"');
    expect(buttons(html).map(b => b.text)).toEqual(['Dino time', 'Play: dinosaur']);
    for (const button of buttons(html)) expect(button.attrs).toContain('type="button"');
    expect(html).not.toContain('Create');
  });

  test('unbound: what it should do, and one Create', () => {
    const html = renderToStaticMarkup(<OnRedeem {...props} bindings={[]} />);
    expect(html).toContain('Nothing happens on redeem yet');
    expect(html).toContain('<option value="media" selected="">Play a clip or sound</option>');
    expect(html).toContain('Show a banner on stream');
    expect(html).not.toContain('Speak their message');
    expect(buttons(html).map(b => b.text)).toEqual(['Create']);
    expect(buttons(html)[0]!.attrs).toContain('type="button"');
  });

  test('a reward that asks for text can speak it', () => {
    expect(renderToStaticMarkup(<OnRedeem {...props} needsInput bindings={[]} />)).toContain('Speak their message (TTS)');
  });

  test('until the triggers are read, it claims nothing; a failed read offers Retry, not Create', () => {
    expect(renderToStaticMarkup(<OnRedeem {...props} listsLoaded={false} bindings={[]} />)).toContain('Reading what this reward does');
    const failed = renderToStaticMarkup(<OnRedeem {...props} listsLoaded={false} listsFailed bindings={[]} />);
    expect(buttons(failed).map(b => b.text)).toEqual(['Retry']);
  });

  test('the stale migration note is gone from the reward editor', () => {
    const source = readFileSync(join(import.meta.dir, '..', 'ViewerRewardsPage.tsx'), 'utf8');
    expect(source).not.toContain('migrated there automatically');
    expect(source).toContain('<OnRedeem');
  });
});
