import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';

// Spy on broadcast (static imports are hoisted, so the modules under test are imported
// dynamically after the mock is installed) — the same pattern as mediaStop.test.ts.
const emitted: Array<{ event: string; payload: unknown }> = [];
const realtime = await import('./realtime');
mock.module('./realtime', () => ({
  ...realtime,
  broadcast: (event: string, payload: unknown) => { emitted.push({ event, payload }); },
}));

const { saveAppConfig } = await import('./appConfig');
const { HttpRouteError } = await import('./http');
const { speakText, updateTtsSettings } = await import('./tts');

const realFetch = globalThis.fetch;
let respond: (url: string) => Response;

beforeEach(() => {
  emitted.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => respond(String(input))) as unknown as typeof fetch;
  saveAppConfig({ tengwarBaseUrl: 'http://tengwar.test:8008', clearTengwarApiKey: true });
  updateTtsSettings({ enabled: true, engine: 'tengwar', voiceProfileId: 'usFemale', volume: 0.5 });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  updateTtsSettings({ enabled: false, engine: 'tengwar', voiceProfileId: 'usFemale', volume: 0.8 });
});

function audio(contentType: string | null): Response {
  const headers = new Headers();
  if (contentType !== null) headers.set('Content-Type', contentType);
  return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers });
}

/**
 * tts:speak used to claim audio/wav whatever came back, so an engine answering in any
 * other format played nothing on the overlay and nothing said why.
 */
describe('tts:speak carries the audio type the engine sent', () => {
  test('an MP3 response is broadcast as audio/mpeg, not audio/wav', async () => {
    respond = () => audio('audio/mpeg');
    await speakText('hello');
    expect(emitted).toEqual([{
      event: 'tts:speak',
      payload: { id: expect.any(String), audioBase64: 'AQID', mimeType: 'audio/mpeg', volume: 0.5 },
    }]);
  });

  test('parameters on the type are dropped', async () => {
    respond = () => audio('audio/wav; codecs=1');
    await speakText('hello');
    expect((emitted[0]?.payload as { mimeType: string }).mimeType).toBe('audio/wav');
  });

  test('no type, or a generic binary one, keeps the WAV every engine is asked for', async () => {
    respond = () => audio(null);
    await speakText('hello');
    respond = () => audio('application/octet-stream');
    await speakText('hello');
    expect(emitted.map(entry => (entry.payload as { mimeType: string }).mimeType)).toEqual(['audio/wav', 'audio/wav']);
  });

  test('a JSON body on a 200 is a 502, never broadcast as audio', async () => {
    respond = () => Response.json({ error: 'not audio' });
    const error = await speakText('hello').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpRouteError);
    expect((error as InstanceType<typeof HttpRouteError>).status).toBe(502);
    expect(emitted).toHaveLength(0);
  });

  test('Kokoro\'s audio type rides through the same way', async () => {
    saveAppConfig({ kokoroBaseUrl: 'http://kokoro.test:8880' });
    updateTtsSettings({ enabled: true, engine: 'kokoro', voiceProfileId: 'usFemale', kokoroVoice: 'af_heart', volume: 0.5 });
    respond = url => url.endsWith('/v1/audio/voices') ? Response.json({ voices: [{ id: 'af_heart' }] }) : audio('audio/mpeg');
    await speakText('hello');
    expect((emitted[0]?.payload as { mimeType: string }).mimeType).toBe('audio/mpeg');
  });
});
