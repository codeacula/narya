import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AttentionItem } from './attention';
import { DEFAULT_ATTENTION_SETTINGS } from './attention';
import {
  attentionActions,
  attentionContext,
  attentionLabel,
  attentionTone,
  DEFAULT_CHAT_LINES,
  renderChatLine,
  runAttentionAction,
  type AttentionActionDeps,
} from './attentionRows';
import { createOutwardAction } from './ui/outwardAction';
import { ARM_CONFIRM_DELAY_MS } from './ui/armedPress';
import { AttentionPanel, AttentionRow, resultLine } from './ui/panels/AttentionPanel';

function item(kind: string, extra: Partial<AttentionItem> = {}): AttentionItem {
  const source: AttentionItem['source'] = kind === 'automod'
    ? 'automod'
    : ['mention', 'first', 'chat'].includes(kind) ? 'chat' : 'event';
  return {
    id: `${kind}-1`, source, kind, actor: 'NebulaNest', login: 'nebulanest', detail: 'detail',
    at: '2026-12-11T10:00:00Z', amount: null, targetId: source === 'event' ? null : `${kind}-target`,
    ...extra,
  };
}

/** Records which call each action made, and with what. */
function spyDeps(overrides: Partial<AttentionActionDeps> = {}) {
  const calls: Array<[string, string]> = [];
  const deps: AttentionActionDeps = {
    shoutout: async login => { calls.push(['shoutout', login]); return `Shoutout sent to @${login}.`; },
    sendChat: async text => { calls.push(['sendChat', text]); },
    pin: async id => { calls.push(['pin', id]); },
    allow: async id => { calls.push(['allow', id]); },
    deny: async id => { calls.push(['deny', id]); },
    ...overrides,
  };
  return { deps, calls };
}

const open = { handled: false, canShoutout: true };

describe('attentionActions: each row kind maps to its actions', () => {
  test('raid, sub and gift: Shout out, Thank in chat, done', () => {
    for (const kind of ['raid', 'sub', 'gift']) {
      expect(attentionActions(item(kind), open)).toEqual(['shoutout', 'thank', 'done']);
    }
  });

  test('without a login to shout out, a raid offers Thank and done only', () => {
    expect(attentionActions(item('raid'), { handled: false, canShoutout: false })).toEqual(['thank', 'done']);
  });

  test('a question or mention, and tagged chat: Pin on screen, done', () => {
    expect(attentionActions(item('mention'), open)).toEqual(['pin', 'done']);
    expect(attentionActions(item('chat'), open)).toEqual(['pin', 'done']);
  });

  test('a first-ever message: Welcome, done', () => {
    expect(attentionActions(item('first'), open)).toEqual(['welcome', 'done']);
  });

  test('an AutoMod hold: Allow then Deny, and no done', () => {
    expect(attentionActions(item('automod'), open)).toEqual(['allow', 'deny']);
    // ✓ cannot clear a hold, so it keeps its decision even when "handled".
    expect(attentionActions(item('automod'), { ...open, handled: true })).toEqual(['allow', 'deny']);
  });

  test('follow, cheer and redeem: done only', () => {
    for (const kind of ['follow', 'cheer', 'redeem']) expect(attentionActions(item(kind), open)).toEqual(['done']);
  });

  test('a handled row offers nothing', () => {
    expect(attentionActions(item('raid'), { ...open, handled: true })).toEqual([]);
  });
});

describe('row labels', () => {
  test('kind lines say what happened, with the count Narya has', () => {
    expect(attentionLabel(item('raid', { amount: 34 }))).toBe('raid · 34 viewers');
    expect(attentionLabel(item('raid', { amount: 1 }))).toBe('raid · 1 viewer');
    expect(attentionLabel(item('raid'))).toBe('raid');
    expect(attentionLabel(item('sub', { detail: 'new sub · Tier 1' }))).toBe('new sub');
    expect(attentionLabel(item('sub', { detail: 'resub · Tier 2 · 7 months' }))).toBe('resub');
    expect(attentionLabel(item('gift', { amount: 3 }))).toBe('gifted · 3 subs');
    expect(attentionLabel(item('mention', { detail: '@codeacula LTN or vanilla?' }))).toBe('question · mentions you');
    expect(attentionLabel(item('mention', { detail: 'thanks codeacula' }))).toBe('mentions you');
    expect(attentionLabel(item('first'))).toBe('first message ever');
    expect(attentionLabel(item('automod'))).toBe('AutoMod held');
    expect(attentionLabel(item('follow'))).toBe('new follower');
  });

  test('context is the event detail, or the message in quotes', () => {
    expect(attentionContext(item('raid', { detail: 'raided with 34 viewers' }))).toBe('raided with 34 viewers');
    expect(attentionContext(item('first', { detail: 'back from lurking' }))).toBe('“back from lurking”');
  });

  test('a sub\'s context drops what its kind line already says', () => {
    expect(attentionContext(item('sub', { detail: 'new sub · Tier 1' }))).toBe('Tier 1');
    expect(attentionContext(item('sub', { detail: 'resub · Tier 2 · 7 months' }))).toBe('Tier 2 · 7 months');
  });

  test('tones follow the alert palette', () => {
    expect(attentionTone(item('raid'))).toBe('note');
    expect(attentionTone(item('sub'))).toBe('warning');
    expect(attentionTone(item('mention'))).toBe('info');
    expect(attentionTone(item('first'))).toBe('success');
    expect(attentionTone(item('automod'))).toBe('danger');
  });
});

describe('renderChatLine', () => {
  test('fills {name}, every time it appears', () => {
    expect(renderChatLine('Thanks {name}! {name} rocks', '', 'Fern')).toEqual({ ok: true, text: 'Thanks Fern! Fern rocks' });
  });
  test('a blank template uses the default', () => {
    expect(renderChatLine('  ', DEFAULT_CHAT_LINES.raid, 'Nebula')).toEqual({ ok: true, text: 'Thank you for the raid, Nebula!' });
  });
  test('never sends a slash command', () => {
    expect(renderChatLine('/ban {name}', '', 'x')).toMatchObject({ ok: false });
  });
  test('refuses a line over Twitch\'s 500 characters', () => {
    expect(renderChatLine('a'.repeat(501), '', 'x')).toMatchObject({ ok: false });
  });
});

describe('runAttentionAction calls the right thing', () => {
  const ctx = (deps: AttentionActionDeps, login: string | null = 'nebulanest') =>
    ({ login, templates: { ...DEFAULT_CHAT_LINES }, deps });

  test('Allow resolves the hold through allow, Deny through deny', async () => {
    const { deps, calls } = spyDeps();
    const hold = item('automod', { targetId: 'hold-7' });
    expect(await runAttentionAction('allow', hold, ctx(deps))).toBe('Allowed.');
    expect(await runAttentionAction('deny', hold, ctx(deps))).toBe('Denied.');
    expect(calls).toEqual([['allow', 'hold-7'], ['deny', 'hold-7']]);
  });

  test('Shout out calls the shout-out with the login', async () => {
    const { deps, calls } = spyDeps();
    expect(await runAttentionAction('shoutout', item('raid'), ctx(deps))).toBe('Shoutout sent to @nebulanest.');
    expect(calls).toEqual([['shoutout', 'nebulanest']]);
  });

  test('Thank in chat sends that kind\'s line; Welcome sends the welcome', async () => {
    const { deps, calls } = spyDeps();
    await runAttentionAction('thank', item('raid', { actor: 'NebulaNest' }), ctx(deps));
    await runAttentionAction('thank', item('sub', { actor: 'fernwood' }), ctx(deps));
    await runAttentionAction('thank', item('gift', { actor: 'copperplate' }), ctx(deps));
    await runAttentionAction('welcome', item('first', { actor: 'nightjar_io' }), ctx(deps));
    expect(calls).toEqual([
      ['sendChat', 'Thank you for the raid, NebulaNest!'],
      ['sendChat', 'Thank you for the sub, fernwood!'],
      ['sendChat', 'Thank you for the gifted subs, copperplate!'],
      ['sendChat', 'Welcome in, nightjar_io! Glad you found us.'],
    ]);
  });

  test('a template that would send a slash command sends nothing', async () => {
    const { deps, calls } = spyDeps();
    const run = runAttentionAction('thank', item('raid'), { login: 'x', templates: { ...DEFAULT_CHAT_LINES, raid: '/raid {name}' }, deps });
    await expect(run).rejects.toThrow('cannot start with');
    expect(calls).toEqual([]);
  });

  test('Pin on screen pins the row\'s message', async () => {
    const { deps, calls } = spyDeps();
    await runAttentionAction('pin', item('mention', { targetId: 'msg-42' }), ctx(deps));
    expect(calls).toEqual([['pin', 'msg-42']]);
  });

  test('a shout-out with no login fails rather than guessing', async () => {
    const { deps, calls } = spyDeps();
    await expect(runAttentionAction('shoutout', item('raid'), ctx(deps, null))).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe('outward row actions ignore a double-click', () => {
  test('Thank in chat sends one line for a double-click', async () => {
    const { deps, calls } = spyDeps();
    let now = 1_000_000;
    const thank = createOutwardAction({
      run: () => runAttentionAction('thank', item('raid'), { login: 'nebulanest', templates: { ...DEFAULT_CHAT_LINES }, deps }),
      failureFallback: 'x',
      scheduler: { now: () => now },
    });
    thank.press(1);
    now += 120;
    thank.press(2);
    await thank.settled();
    expect(calls).toHaveLength(1);
  });

  test('two single presses inside the window send one shout-out', async () => {
    let shoutouts = 0;
    const { deps } = spyDeps({ shoutout: async () => { shoutouts += 1; throw Object.assign(new Error('Too soon.'), { status: 429 }); } });
    let now = 1_000_000;
    const shout = createOutwardAction({
      run: () => runAttentionAction('shoutout', item('raid'), { login: 'nebulanest', templates: { ...DEFAULT_CHAT_LINES }, deps }),
      failureFallback: 'x',
      scheduler: { now: () => now },
    });
    shout.press(1);
    await shout.settled();
    now += ARM_CONFIRM_DELAY_MS - 100;
    expect(shout.press(1)).toBe('ignored');
    expect(shoutouts).toBe(1);
    expect(shout.state().phase).toBe('cooldown');
  });
});

describe('resultLine', () => {
  test('says sent, on cooldown or failed in place', () => {
    expect(resultLine({ phase: 'sent', message: 'Shoutout sent to @nebulanest.' })).toBe('Shoutout sent to @nebulanest.');
    expect(resultLine({ phase: 'cooldown', message: 'Wait 2 minutes.' })).toBe('On cooldown: Wait 2 minutes.');
    expect(resultLine({ phase: 'failed', message: 'Twitch shoutout failed.' })).toBe('Failed: Twitch shoutout failed.');
    expect(resultLine({ phase: 'busy', message: null })).toBeNull();
    expect(resultLine({ phase: 'idle', message: null })).toBeNull();
  });
});

describe('AttentionRow markup', () => {
  const render = (row: AttentionItem, handled = false) => renderToStaticMarkup(
    <AttentionRow item={row} handled={handled} chatLines={DEFAULT_CHAT_LINES} deps={spyDeps().deps} onAck={() => {}} />,
  );
  const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(m => m[1]);

  test('a raid shows its kind, name, context and actions in order', () => {
    const html = render(item('raid', { amount: 34, detail: 'raided with 34 viewers' }));
    expect(html).toContain('raid · 34 viewers');
    expect(html).toContain('<span class="att-actor">NebulaNest</span>');
    expect(html).toContain('raided with 34 viewers');
    expect(buttons(html)).toEqual(['shout out', 'thank in chat', '✓']);
  });

  test('an AutoMod row puts Deny last, after a gap, with no ✓', () => {
    const html = render(item('automod', { actor: 'halcyon_kid', detail: 'link to my discord' }));
    expect(buttons(html)).toEqual(['allow', 'deny']);
    expect(html).toMatch(/att-act--allow[^>]*>allow<\/button><span class="att-act-gap" aria-hidden="true"><\/span><button[^>]*att-act--deny/);
  });

  // EventSub sends an anonymous gift or cheer with no user; the row reads 'Anonymous'
  // and has no login. 'anonymous' is a real, unrelated Twitch channel.
  test('an anonymous gift offers Thank and ✓ but never Shout out', () => {
    const html = render(item('gift', { actor: 'Anonymous', login: null, amount: 5 }));
    expect(buttons(html)).toEqual(['thank in chat', '✓']);
    expect(html).not.toContain('shout out');
  });

  test('an event row without a stored login gets no Shout out, even for an ASCII name', () => {
    const html = render(item('sub', { actor: 'fernwood', login: null }));
    expect(buttons(html)).toEqual(['thank in chat', '✓']);
  });

  test('a handled row is labelled handled and offers nothing', () => {
    const html = render(item('gift', { amount: 3 }), true);
    expect(html).toContain('handled · gifted · 3 subs');
    expect(html).toContain('att-row--handled');
    expect(buttons(html)).toEqual([]);
  });
});

describe('AttentionPanel', () => {
  const base = {
    acked: new Set<string>(),
    settings: DEFAULT_ATTENTION_SETTINGS,
    onAck: () => {},
    deps: spyDeps().deps,
  };

  test('the hint row and its Settings button are gone from the body', () => {
    const html = renderToStaticMarkup(<AttentionPanel {...base} items={[item('raid')]} />);
    expect(html).not.toContain('click an item to clear its highlight');
    expect(html).not.toContain('att-hint');
    expect(html).not.toContain('>Settings<');
  });

  test('no row is a button any more: actions sit beside the text', () => {
    const html = renderToStaticMarkup(<AttentionPanel {...base} items={[item('raid')]} />);
    expect(html).toContain('<div class="att-row');
    expect(html).not.toContain('<button type="button" class="att-row');
  });

  test('the empty queue says what lands here', () => {
    const html = renderToStaticMarkup(<AttentionPanel {...base} items={[]} />);
    expect(html).toContain('Nothing needs you');
    expect(html).toContain('Raids, subs, questions, first messages and AutoMod holds land here.');
  });
});
