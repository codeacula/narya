import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SessionShoutout } from '../../shared/api';
import { ApiError } from '../services/dashboard';
import { ARM_CONFIRM_DELAY_MS, createOncePress } from './armedPress';
import {
  actionLogin,
  createOutwardAction,
  outwardDisabled,
  outwardFailure,
  outwardLabel,
  SHOUTOUT_LABELS,
  ShoutoutButton,
} from './outwardAction';
import { ShoutoutsPanel } from './panels/ShoutoutsPanel';

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => { now += ms; } };
}

/** A request the test settles by hand. */
function deferred() {
  let resolve!: (value: string) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('createOncePress', () => {
  test('the first press fires at once', () => {
    let fired = 0;
    const press = createOncePress({ onFire: () => { fired += 1; }, scheduler: clock() });
    expect(press.press(1)).toBe('fired');
    expect(fired).toBe(1);
  });

  test('a double-click fires once', () => {
    let fired = 0;
    const time = clock();
    const press = createOncePress({ onFire: () => { fired += 1; }, scheduler: time });
    press.press(1);
    time.advance(80);
    expect(press.press(2)).toBe('ignored');
    expect(fired).toBe(1);
  });

  test('a second single press inside the window is ignored; after it, it fires', () => {
    let fired = 0;
    const time = clock();
    const press = createOncePress({ onFire: () => { fired += 1; }, scheduler: time });
    press.press(1);
    time.advance(ARM_CONFIRM_DELAY_MS - 1);
    expect(press.press(1)).toBe('ignored');
    time.advance(1);
    expect(press.press(1)).toBe('fired');
    expect(fired).toBe(2);
  });

  test('keyboard activation (detail 0) counts as a press', () => {
    const press = createOncePress({ onFire: () => {}, scheduler: clock() });
    expect(press.press(0)).toBe('fired');
  });
});

describe('outwardFailure', () => {
  test('Twitch\'s 429 is a cooldown', () => {
    const state = outwardFailure(new ApiError('Too soon.', 429), 'fallback');
    expect(state).toEqual({ phase: 'cooldown', message: 'Too soon.' });
  });

  test('Twitch\'s shout-out limit wording is a cooldown even without a status', () => {
    expect(outwardFailure(new Error('The broadcaster may not send a Shoutout more than once every 2 minutes.'), 'x').phase)
      .toBe('cooldown');
    expect(outwardFailure(new Error('may not give the same streamer a Shoutout within 60 minutes'), 'x').phase)
      .toBe('cooldown');
  });

  test('anything else is a failure, with the message kept', () => {
    expect(outwardFailure(new ApiError('Missing scope moderator:manage:shoutouts', 403), 'x'))
      .toEqual({ phase: 'failed', message: 'Missing scope moderator:manage:shoutouts' });
    expect(outwardFailure('not an error', 'Shout-out failed')).toEqual({ phase: 'failed', message: 'Shout-out failed' });
  });
});

describe('createOutwardAction', () => {
  test('a press runs once and ends sent, with the server\'s confirmation', async () => {
    const time = clock();
    let calls = 0;
    const action = createOutwardAction({
      run: async () => { calls += 1; return 'Shoutout sent to @nebulanest.'; },
      failureFallback: 'Shout-out failed',
      scheduler: time,
    });
    expect(action.press(1)).toBe('fired');
    expect(action.state().phase).toBe('busy');
    await action.settled();
    expect(calls).toBe(1);
    expect(action.state()).toEqual({ phase: 'sent', message: 'Shoutout sent to @nebulanest.' });
  });

  test('a double-click sends one request', async () => {
    const time = clock();
    let calls = 0;
    const action = createOutwardAction({ run: async () => { calls += 1; }, failureFallback: 'x', scheduler: time });
    action.press(1);
    time.advance(90);
    expect(action.press(2)).toBe('ignored');
    await action.settled();
    expect(calls).toBe(1);
  });

  test('a press while the request is in flight is ignored, however late', async () => {
    const time = clock();
    const request = deferred();
    let calls = 0;
    const action = createOutwardAction({
      run: () => { calls += 1; return request.promise; },
      failureFallback: 'x',
      scheduler: time,
    });
    action.press(1);
    time.advance(5_000);
    expect(action.press(1)).toBe('ignored');
    request.resolve('ok');
    await action.settled();
    expect(calls).toBe(1);
  });

  test('sent is final: a later press does nothing', async () => {
    const time = clock();
    let calls = 0;
    const action = createOutwardAction({ run: async () => { calls += 1; }, failureFallback: 'x', scheduler: time });
    action.press(1);
    await action.settled();
    time.advance(10_000);
    expect(action.press(1)).toBe('ignored');
    expect(calls).toBe(1);
  });

  test('a cooldown shows as cooldown and can be retried', async () => {
    const time = clock();
    let calls = 0;
    const states: string[] = [];
    const action = createOutwardAction({
      run: async () => {
        calls += 1;
        if (calls === 1) throw new ApiError('The broadcaster may not send a Shoutout more than once every 2 minutes.', 429);
        return 'sent';
      },
      onChange: state => states.push(state.phase),
      failureFallback: 'x',
      scheduler: time,
    });
    action.press(1);
    await action.settled();
    expect(action.state().phase).toBe('cooldown');
    time.advance(ARM_CONFIRM_DELAY_MS);
    expect(action.press(1)).toBe('fired');
    await action.settled();
    expect(states).toEqual(['busy', 'cooldown', 'busy', 'sent']);
  });

  test('a failure shows as failed', async () => {
    const action = createOutwardAction({
      run: async () => { throw new ApiError('Twitch shoutout failed.', 502); },
      failureFallback: 'x',
      scheduler: clock(),
    });
    action.press(1);
    await action.settled();
    expect(action.state()).toEqual({ phase: 'failed', message: 'Twitch shoutout failed.' });
  });
});

describe('outward button faces', () => {
  test('each phase has its own label', () => {
    expect(outwardLabel('idle', SHOUTOUT_LABELS)).toBe('shout out');
    expect(outwardLabel('busy', SHOUTOUT_LABELS)).toBe('sending…');
    expect(outwardLabel('sent', SHOUTOUT_LABELS)).toBe('shouted out ✓');
    expect(outwardLabel('cooldown', SHOUTOUT_LABELS)).toBe('on cooldown');
    expect(outwardLabel('failed', SHOUTOUT_LABELS)).toBe('failed · retry');
  });

  test('only busy and sent disable the button', () => {
    expect(['idle', 'busy', 'sent', 'cooldown', 'failed'].filter(p => outwardDisabled(p as never))).toEqual(['busy', 'sent']);
  });

  test('the idle Shout out button names who it shouts out', () => {
    const html = renderToStaticMarkup(<ShoutoutButton login="nebulanest" />);
    expect(html).toContain('>shout out</button>');
    expect(html).toContain('aria-label="shout out: nebulanest"');
    expect(html).not.toContain('disabled');
  });
});

describe('actionLogin', () => {
  test('uses the login Twitch sent, lowercased', () => {
    expect(actionLogin('NebulaNest')).toBe('nebulanest');
  });
  test('without a login there is nothing to act on: no guess from the display name', () => {
    expect(actionLogin(null)).toBeNull();
    expect(actionLogin(undefined)).toBeNull();
    expect(actionLogin('')).toBeNull();
  });
  test('refuses anything that is not login-shaped', () => {
    expect(actionLogin('two words')).toBeNull();
    expect(actionLogin('ネビュラ')).toBeNull();
    expect(actionLogin('a/b')).toBeNull();
  });
});

describe('Shoutouts tab', () => {
  const rows: SessionShoutout[] = [
    { actor: 'NebulaNest', login: 'nebulanest', kinds: ['raid'], detail: 'raided with 34 viewers', firstAt: 'a', lastAt: 'b' },
    { actor: 'fernwood', login: 'fernwood', kinds: ['sub'], detail: 'new sub · Tier 1', firstAt: 'a', lastAt: 'b' },
    { actor: 'ネビュラ', login: null, kinds: ['follow'], detail: 'followed', firstAt: 'a', lastAt: 'b' },
    // An anonymous gift or cheer: EventSub sends no user, so there is no login.
    { actor: 'Anonymous', login: null, kinds: ['gift', 'cheer'], detail: 'gifted 5 subs to the channel', firstAt: 'a', lastAt: 'b' },
    // A row with no stored login never borrows its display name as one.
    { actor: 'Copper_Plate', login: null, kinds: ['cheer'], detail: 'cheered 100 bits', firstAt: 'a', lastAt: 'b' },
  ];
  const html = renderToStaticMarkup(
    <ShoutoutsPanel shoutouts={rows} streamActive={true} onOpenViewer={() => {}} />,
  );

  test('every row with a login gets an inline Shout out button', () => {
    expect(html).toContain('aria-label="shout out: nebulanest"');
    expect(html).toContain('aria-label="shout out: fernwood"');
    expect(html.match(/>shout out<\/button>/g)).toHaveLength(2);
  });

  test('an anonymous row and a row without a login get no Shout out button', () => {
    expect(html).not.toContain('shout out: anonymous');
    expect(html).not.toContain('shout out: copper_plate');
  });

  test('the button sits beside the row\'s open button, not inside it', () => {
    expect(html).not.toMatch(/<button[^>]*class="shout-open"[^>]*>(?:(?!<\/button>).)*<button/);
    expect(html.match(/class="shout-open"/g)).toHaveLength(5);
  });
});
