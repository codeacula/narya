import { describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AutomodHold } from '../shared/api';
import { AutomodDetails, AutomodNotices, automodSummary } from './automod';
import { DEFAULT_ATTENTION_SETTINGS, projectAttentionItems } from './attention';
import { AttentionPanel } from './ui/panels/AttentionPanel';
import { RIGHT_TABS } from './rightTab';

/**
 * The dashboard's AutoMod tab folded into Needs you. Pending holds were already rows
 * there with Allow and Deny; what only the tab had (hold detail, recently resolved, the
 * missing-scope warning, a failed load) now sits in Needs you too, and the tab is gone.
 */

function hold(id: string, extra: Partial<AutomodHold> = {}): AutomodHold {
  return {
    id,
    channel: 'codeacula',
    username: `user_${id}`,
    displayName: `User${id}`,
    message: `message ${id}`,
    category: null,
    level: null,
    heldAt: '2026-12-14T18:00:00.000Z',
    resolvedAt: null,
    resolution: null,
    resolvedBy: null,
    ...extra,
  };
}

const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(m => m[1]);

describe('the dashboard has no AutoMod tab', () => {
  test('the tabbed panel is Viewers, Activity, Shoutouts and Queues', () => {
    expect([...RIGHT_TABS]).toEqual(['chatters', 'activity', 'shoutouts', 'queues']);
  });
});

describe('automodSummary', () => {
  test('says what the closed disclosure holds', () => {
    expect(automodSummary(2, 3)).toBe('AutoMod: 2 held · 3 recently resolved');
    expect(automodSummary(1, 0)).toBe('AutoMod: 1 held');
    expect(automodSummary(0, 1)).toBe('AutoMod: 1 recently resolved');
  });
});

describe('AutomodDetails (the disclosure in Needs you)', () => {
  const pending = [hold('1', { message: 'free followers at https://evil.example/x now', category: 'spam', level: 3 })];
  const resolved = [hold('2', { resolution: 'denied', resolvedBy: 'codeacula', resolvedAt: '2026-12-14T18:01:00.000Z' })];

  test('is closed by default and summarised', () => {
    const html = renderToStaticMarkup(<AutomodDetails pending={pending} recentlyResolved={resolved} />);
    expect(html).toMatch(/^<details class="att-automod"/);
    expect(html).not.toMatch(/^<details[^>]* open/);
    expect(html).toContain('AutoMod: 1 held · 1 recently resolved');
  });

  test('shows each hold in full, with its category and level', () => {
    const html = renderToStaticMarkup(<AutomodDetails pending={pending} recentlyResolved={[]} />);
    expect(html).toContain('User1');
    expect(html).toContain('spam · L3');
    expect(html).toContain('free followers at');
  });

  test('a URL in a held message is marked, never a link', () => {
    const html = renderToStaticMarkup(<AutomodDetails pending={pending} recentlyResolved={resolved} />);
    expect(html).toContain('<span class="automod-link" title="https://evil.example/x">');
    expect(html).not.toContain('<a ');
  });

  test('carries no Allow or Deny: the decision stays on the row, one place per hold', () => {
    const html = renderToStaticMarkup(<AutomodDetails pending={pending} recentlyResolved={resolved} />);
    expect(buttons(html)).toEqual([]);
  });

  test('lists what was recently resolved, how, and by whom', () => {
    const html = renderToStaticMarkup(<AutomodDetails pending={[]} recentlyResolved={resolved} />);
    expect(html).toContain('Recently resolved');
    expect(html).toContain('User2');
    expect(html).toContain('denied · codeacula');
  });

  test('draws nothing when nothing is held or resolved', () => {
    expect(renderToStaticMarkup(<AutomodDetails pending={[]} recentlyResolved={[]} />)).toBe('');
  });
});

describe('AutomodNotices', () => {
  test('the missing scope says what to grant and where', () => {
    const html = renderToStaticMarkup(<AutomodNotices scopeMissing error={null} retrying={false} onRetry={() => {}} />);
    expect(html).toContain('moderator:manage:automod');
    expect(html).toContain('href="/settings"');
  });

  test('a failed load says holds may be missing, with a Retry', () => {
    const html = renderToStaticMarkup(<AutomodNotices scopeMissing={false} error="boom" retrying={false} onRetry={() => {}} />);
    expect(html).toContain('held messages may be missing');
    expect(buttons(html)).toEqual(['Retry']);
  });

  test('nothing wrong, nothing drawn', () => {
    expect(renderToStaticMarkup(<AutomodNotices scopeMissing={false} error={null} retrying={false} onRetry={() => {}} />)).toBe('');
  });
});

describe('Needs you with an AutoMod hold', () => {
  const held = hold('9', { message: 'visit https://evil.example/y' });
  const items = projectAttentionItems({
    events: [], chat: [], viewers: {}, tag: 'needs-you', currentSessionId: null, channel: 'codeacula', automodHolds: [held],
  });
  const noop = async () => {};
  const html = renderToStaticMarkup(
    <AttentionPanel
      items={items}
      acked={new Set()}
      settings={DEFAULT_ATTENTION_SETTINGS}
      onAck={() => {}}
      deps={{ shoutout: async () => null, sendChat: noop, pin: noop, allow: noop, deny: noop }}
      before={<AutomodNotices scopeMissing error={null} retrying={false} onRetry={() => {}} />}
      after={<AutomodDetails pending={[held]} recentlyResolved={[]} />}
    />,
  );

  test('the row keeps Allow and Deny apart, and the notice and disclosure sit around the list', () => {
    expect(html).toMatch(/att-act--allow[^>]*>allow<\/button><span class="att-act-gap" aria-hidden="true"><\/span><button[^>]*att-act--deny/);
    expect(html.indexOf('moderator:manage:automod')).toBeLessThan(html.indexOf('att-list'));
    expect(html.indexOf('att-automod')).toBeGreaterThan(html.indexOf('att-list'));
  });

  test('nothing in the panel links to the suspect URL', () => {
    expect(html).not.toContain('href="https://evil.example');
  });
});
