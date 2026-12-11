import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { StreamEvent } from '../shared/api';

/** Every `stream:event` broadcast. Cleared per case. */
const broadcasts: StreamEvent[] = [];

// Intercept the broadcast before anything imports it, so eventsub.ts binds to the spy.
// Static imports are hoisted above this, hence the dynamic imports below.
const realtime = await import('./realtime');
mock.module('./realtime', () => ({
  ...realtime,
  broadcast: (event: string, payload: unknown) => {
    if (event === 'stream:event') broadcasts.push(payload as StreamEvent);
  },
}));

const { db } = await import('./db');
const { handleEventSubNotification, resetSubMergeState } = await import('./eventsub');
const { RuntimeState } = await import('./runtime');
const { listRecentStreamEvents } = await import('./dashboard/status');

/**
 * The "Needs you" queue shouts out and thanks the person behind an event, which needs
 * their login (a localized display name does not lowercase to it), and labels a raid
 * with its viewer count. Both were stored but never sent to the dashboard.
 */
describe('stream events carry the actor login and amount', () => {
  beforeEach(() => {
    broadcasts.length = 0;
    resetSubMergeState();
    db.exec('delete from stream_events');
  });

  test('a raid broadcasts the raider login and viewer count', async () => {
    await handleEventSubNotification(new RuntimeState(), 'channel.raid', {
      from_broadcaster_user_name: 'ネビュラ', from_broadcaster_user_login: 'NebulaNest', viewers: 34,
    });
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ kind: 'raid', actor: 'ネビュラ', login: 'nebulanest', amount: 34 });
  });

  test('the REST seed returns the same login and amount', async () => {
    await handleEventSubNotification(new RuntimeState(), 'channel.subscription.gift', {
      user_name: 'Copperplate', user_login: 'copperplate', total: 3, tier: '1000',
    });
    const [event] = listRecentStreamEvents();
    expect(event).toMatchObject({ kind: 'gift', actor: 'Copperplate', login: 'copperplate', amount: 3 });
    expect(event?.ago).toBeString();
  });

  test('an event without a login or count says so with null', async () => {
    await handleEventSubNotification(new RuntimeState(), 'channel.follow', { user_name: 'Jane' });
    expect(broadcasts[0]).toMatchObject({ kind: 'follow', login: null, amount: null });
    expect(listRecentStreamEvents()[0]).toMatchObject({ kind: 'follow', login: null, amount: null });
  });
});
