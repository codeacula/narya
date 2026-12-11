import { afterEach, describe, expect, test } from 'bun:test';
import { ApiError, allowAutomodHold, denyAutomodHold, sendViewerShoutout } from './dashboard';

type Call = { url: string; method: string };

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Answer every request with `status` and `body`, recording what was asked. */
function stubFetch(status: number, body: unknown): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET' });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return calls;
}

describe('ApiError', () => {
  test('a failed call keeps the server message and adds the HTTP status', async () => {
    stubFetch(429, { error: 'The broadcaster may not send a Shoutout more than once every 2 minutes.' });
    const caught = await sendViewerShoutout('nebulanest').catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ApiError);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as ApiError).status).toBe(429);
    expect((caught as ApiError).message).toBe('The broadcaster may not send a Shoutout more than once every 2 minutes.');
  });

  test('a body without an error string falls back to the status line', async () => {
    stubFetch(502, {});
    const caught = await sendViewerShoutout('nebulanest').catch((error: unknown) => error) as ApiError;
    expect(caught.status).toBe(502);
    expect(caught.message).toStartWith('502');
  });
});

describe('AutoMod resolve calls', () => {
  const hold = { id: 'hold 1', resolution: 'allowed' };

  test('Allow posts to the hold\'s allow endpoint', async () => {
    const calls = stubFetch(200, hold);
    await allowAutomodHold('hold 1');
    expect(calls).toEqual([{ url: expect.stringMatching(/\/api\/automod\/hold%201\/allow$/), method: 'POST' }]);
  });

  test('Deny posts to the hold\'s deny endpoint', async () => {
    const calls = stubFetch(200, { ...hold, resolution: 'denied' });
    await denyAutomodHold('hold 1');
    expect(calls).toEqual([{ url: expect.stringMatching(/\/api\/automod\/hold%201\/deny$/), method: 'POST' }]);
  });
});
