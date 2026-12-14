import { describe, expect, test } from 'bun:test';
import type React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConfirmProvider } from '../../ui/confirm';
import { DirtyGuardProvider } from '../../ui/dirtyGuard';
import { ConnectionsSection } from './ConnectionsSection';
import { RedisSection, redisConfigUpdate } from './RedisSection';

/**
 * The Redis URL moved from Connections to Apps, the only thing that uses it. Each page
 * saves only its own fields, so saving one can never clear or rewrite the other's.
 */
const render = (node: React.ReactNode) => renderToStaticMarkup(<ConfirmProvider><DirtyGuardProvider>{node}</DirtyGuardProvider></ConfirmProvider>);

describe('the Redis connection lives on Apps', () => {
  test('Connections no longer asks for a Redis URL', () => {
    const html = render(<ConnectionsSection statusKnown={false} eventSubConnected={false} />);
    expect(html).toContain('OBS WebSocket URL');
    expect(html).not.toContain('Redis');
  });

  test('Apps does, as a write-only field', () => {
    const html = render(<RedisSection statusKnown={false} redisConnected={false} />);
    expect(html).toContain('Redis URL');
    expect(html).toContain('type="password"');
  });

  test('the Apps save sends only the Redis fields', () => {
    expect(redisConfigUpdate({ redisUrl: ' redis://10.0.0.5:6379 ', redisConfigured: false, clearRedisUrl: false }))
      .toEqual({ redisUrl: 'redis://10.0.0.5:6379', clearRedisUrl: false });
    // Blank keeps what is stored; the server never sends the URL back to fill it in.
    expect(redisConfigUpdate({ redisUrl: '', redisConfigured: true, clearRedisUrl: false })).toEqual({ clearRedisUrl: false });
    expect(redisConfigUpdate({ redisUrl: '', redisConfigured: true, clearRedisUrl: true })).toEqual({ clearRedisUrl: true });
  });
});
