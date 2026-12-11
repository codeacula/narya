import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { saveAppConfig } from './appConfig';
import { db } from './db';
import { HttpRouteError } from './http';
import {
  addTtsEngineColumns,
  clearKokoroVoiceCache,
  getTtsEngineStatus,
  getTtsSettings,
  getTtsVoices,
  speakText,
  updateTtsSettings,
} from './tts';

const realFetch = globalThis.fetch;
const KOKORO = 'http://kokoro.test:8880';
const TENGWAR = 'http://tengwar.test:8008';

type Call = { url: string; init: RequestInit | undefined };

let calls: Call[] = [];
let respond: (url: string, init?: RequestInit) => Response;

/** The voices route of a container that lists af_heart, af_bella and bm_george. */
function voiceList(): Response {
  return Response.json({
    voices: [
      { id: 'af_bella', name: 'af_bella', target_quality: 'A', overall_grade: 'A-' },
      { id: 'af_heart', name: 'af_heart', overall_grade: 'A' },
      { id: 'bm_george', name: 'bm_george', overall_grade: 'C' },
      { id: 'ef_dora', name: 'ef_dora' },
    ],
    default_voice: 'af_heart',
  });
}

function wav(): Response {
  return new Response(new Uint8Array([82, 73, 70, 70]), { status: 200, headers: { 'Content-Type': 'audio/wav' } });
}

/** A healthy Kokoro: /health 200, the list above, WAV from /v1/audio/speech. */
function healthyKokoro(url: string): Response {
  if (url.endsWith('/health')) return Response.json({ status: 'healthy' });
  if (url.endsWith('/v1/audio/voices')) return voiceList();
  if (url.endsWith('/v1/audio/speech')) return wav();
  return new Response('not found', { status: 404 });
}

function useKokoro(kokoroVoice = 'am_michael', speed = 1) {
  updateTtsSettings({ enabled: true, engine: 'kokoro', voiceProfileId: 'ukMale', kokoroVoice, speed, volume: 0.8 });
}

function body(call: Call | undefined): unknown {
  return JSON.parse(String(call?.init?.body));
}

beforeEach(() => {
  calls = [];
  respond = healthyKokoro;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof fetch;
  clearKokoroVoiceCache();
  saveAppConfig({ tengwarBaseUrl: TENGWAR, kokoroBaseUrl: KOKORO, clearTengwarApiKey: true });
});

afterEach(() => {
  globalThis.fetch = realFetch;
  // Leave the shared row on Tengwar, which every other TTS test assumes.
  updateTtsSettings({ enabled: false, engine: 'tengwar', voiceProfileId: 'usFemale', volume: 0.8 });
});

describe('Kokoro status', () => {
  test('probes Kokoro\'s /health, not Tengwar\'s', async () => {
    useKokoro('af_bella');
    const status = await getTtsEngineStatus();
    expect(calls[0]?.url).toBe(`${KOKORO}/health`);
    expect(calls.some(call => call.url.startsWith(TENGWAR))).toBe(false);
    expect(status).toEqual({ ok: true, engine: 'kokoro', baseUrl: KOKORO });
  });

  test('disabled reports Kokoro\'s address without contacting it', async () => {
    updateTtsSettings({ enabled: false, engine: 'kokoro', voiceProfileId: 'usFemale', volume: 0.8 });
    expect(await getTtsEngineStatus()).toEqual({ ok: false, disabled: true, engine: 'kokoro', baseUrl: KOKORO });
    expect(calls).toHaveLength(0);
  });

  test('reports an unreachable Kokoro instead of throwing', async () => {
    useKokoro();
    respond = () => { throw new Error('connect ECONNREFUSED 127.0.0.1:8880'); };
    const status = await getTtsEngineStatus();
    expect(status.ok).toBe(false);
    expect(status.engine).toBe('kokoro');
    expect(status.error).toContain('ECONNREFUSED');
  });
});

describe('Kokoro voices', () => {
  test('GETs /v1/audio/voices and groups each voice by its id prefix', async () => {
    useKokoro();
    const voices = await getTtsVoices();
    expect(calls.map(call => call.url)).toEqual([`${KOKORO}/v1/audio/voices`]);
    expect(voices).toEqual([
      { id: 'af_bella', name: 'af_bella', category: 'US · female', languageId: 'en-us', createdAt: null, grade: 'A-' },
      { id: 'af_heart', name: 'af_heart', category: 'US · female', languageId: 'en-us', createdAt: null, grade: 'A' },
      { id: 'bm_george', name: 'bm_george', category: 'UK · male', languageId: 'en-gb', createdAt: null, grade: 'C' },
      { id: 'ef_dora', name: 'ef_dora', category: 'Spanish · female', languageId: 'es', createdAt: null },
    ]);
  });

  test('reads the pre-0.3 plain-string list as ids', async () => {
    useKokoro();
    respond = () => Response.json({ voices: ['af_heart', 'bm_lewis'] });
    expect((await getTtsVoices()).map(voice => [voice.id, voice.category])).toEqual([
      ['af_heart', 'US · female'],
      ['bm_lewis', 'UK · male'],
    ]);
  });

  test('rejects a response with no voice list', async () => {
    useKokoro();
    respond = () => Response.json({ detail: 'nope' });
    await expect(getTtsVoices()).rejects.toThrow('invalid voices response');
  });
});

describe('Kokoro synthesis', () => {
  test('POSTs /v1/audio/speech with the OpenAI-compatible body, WAV, unstreamed', async () => {
    useKokoro('bm_george', 1.25);
    await speakText('  hello there  ');
    const speech = calls.find(call => call.url.endsWith('/v1/audio/speech'));
    expect(speech?.url).toBe(`${KOKORO}/v1/audio/speech`);
    expect(speech?.init?.method).toBe('POST');
    expect((speech?.init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(body(speech)).toEqual({
      model: 'kokoro',
      input: 'hello there',
      voice: 'bm_george',
      response_format: 'wav',
      speed: 1.25,
      stream: false,
    });
    expect(speech?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(calls.some(call => call.url.startsWith(TENGWAR))).toBe(false);
  });

  // Kokoro has no key. Tengwar's must not leak to a different service.
  test('never sends Tengwar\'s API key to Kokoro', async () => {
    saveAppConfig({ tengwarApiKey: 'sekrit' });
    useKokoro('af_heart');
    await speakText('hi');
    for (const call of calls) {
      expect(JSON.stringify(call.init?.headers ?? {})).not.toContain('sekrit');
    }
  });

  test('reads the voice list once, then trusts it for later lines', async () => {
    useKokoro('af_heart');
    await speakText('one');
    await speakText('two');
    expect(calls.filter(call => call.url.endsWith('/v1/audio/voices'))).toHaveLength(1);
    expect(calls.filter(call => call.url.endsWith('/v1/audio/speech'))).toHaveLength(2);
  });

  test('a Kokoro 400 stays a 400 and carries FastAPI\'s detail message', async () => {
    useKokoro('af_heart');
    respond = url => url.endsWith('/v1/audio/speech')
      ? Response.json({ detail: { error: 'validation_error', message: 'Voice not found: af_heart' } }, { status: 400 })
      : healthyKokoro(url);
    const error = await speakText('hello').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HttpRouteError);
    expect((error as HttpRouteError).status).toBe(400);
    expect((error as HttpRouteError).message).toBe('Voice not found: af_heart');
  });

  test('any other Kokoro failure is a 502', async () => {
    useKokoro('af_heart');
    respond = url => url.endsWith('/v1/audio/speech')
      ? Response.json({ detail: [{ msg: 'Input should be a valid number' }] }, { status: 422 })
      : healthyKokoro(url);
    const error = await speakText('hello').catch((caught: unknown) => caught);
    expect((error as HttpRouteError).status).toBe(502);
    expect((error as HttpRouteError).message).toBe('Input should be a valid number');
  });
});

/**
 * A voice id the container no longer lists would 400 every redemption. It falls back
 * instead, and Settings is told, but the stored choice is left alone.
 */
describe('a stale Kokoro voice', () => {
  test('speaks with af_heart instead of the missing voice', async () => {
    useKokoro('af_retired');
    await speakText('hello');
    const speech = calls.find(call => call.url.endsWith('/v1/audio/speech'));
    expect((body(speech) as { voice: string }).voice).toBe('af_heart');
    expect(getTtsSettings().kokoroVoice).toBe('af_retired');
  });

  test('uses the container\'s default when af_heart is gone too', async () => {
    useKokoro('af_retired');
    respond = url => url.endsWith('/v1/audio/voices')
      ? Response.json({ voices: [{ id: 'bf_emma' }, { id: 'am_puck' }], default_voice: 'am_puck' })
      : healthyKokoro(url);
    await speakText('hello');
    expect((body(calls.find(call => call.url.endsWith('/v1/audio/speech'))) as { voice: string }).voice).toBe('am_puck');
  });

  test('the status says which voice is standing in', async () => {
    useKokoro('af_retired');
    const status = await getTtsEngineStatus();
    expect(status.voiceFallback).toEqual({ stored: 'af_retired', using: 'af_heart' });
  });

  test('a listed voice carries no fallback notice', async () => {
    useKokoro('bm_george');
    expect((await getTtsEngineStatus()).voiceFallback).toBeUndefined();
  });

  // An unreadable list says nothing about the voice, so it is sent as stored.
  test('an unreadable voice list sends the stored voice as-is', async () => {
    useKokoro('af_custom');
    respond = url => url.endsWith('/v1/audio/voices') ? new Response('boom', { status: 500 }) : healthyKokoro(url);
    await speakText('hello');
    expect((body(calls.find(call => call.url.endsWith('/v1/audio/speech'))) as { voice: string }).voice).toBe('af_custom');
  });
});

describe('switching engines', () => {
  test('each engine keeps its own voice, both ways', () => {
    updateTtsSettings({ enabled: true, engine: 'tengwar', voiceProfileId: 'ukMale', kokoroVoice: 'bm_george', volume: 0.8 });
    const kokoro = updateTtsSettings({ enabled: true, engine: 'kokoro', voiceProfileId: 'ukMale', volume: 0.8 });
    expect(kokoro).toMatchObject({ engine: 'kokoro', voiceProfileId: 'ukMale', kokoroVoice: 'bm_george' });
    const back = updateTtsSettings({ enabled: true, engine: 'tengwar', voiceProfileId: 'ukMale', volume: 0.8 });
    expect(back).toMatchObject({ engine: 'tengwar', voiceProfileId: 'ukMale', kokoroVoice: 'bm_george' });
  });

  test('switching to Tengwar sends Tengwar\'s request, with its own speaker', async () => {
    useKokoro('bm_george');
    updateTtsSettings({ enabled: true, engine: 'tengwar', voiceProfileId: 'ukMale', volume: 0.8 });
    respond = () => wav();
    await speakText('hello');
    expect(calls.map(call => call.url)).toEqual([`${TENGWAR}/synthesize`]);
    expect(body(calls[0])).toEqual({ text: 'hello', speakerId: 'ukMale' });
  });

  // A tab opened before the deploy saves without the new fields.
  test('an update without the engine fields keeps them', () => {
    useKokoro('bm_george', 1.5);
    const saved = updateTtsSettings({ enabled: true, voiceProfileId: 'usMale', volume: 0.5 });
    expect(saved).toMatchObject({ engine: 'kokoro', kokoroVoice: 'bm_george', speed: 1.5, voiceProfileId: 'usMale' });
  });

  test('speed is clamped to 0.5–2 and a bad value falls back to 1', () => {
    expect(updateTtsSettings({ enabled: false, voiceProfileId: 'usMale', volume: 0.5, speed: 9 }).speed).toBe(2);
    expect(updateTtsSettings({ enabled: false, voiceProfileId: 'usMale', volume: 0.5, speed: 0.1 }).speed).toBe(0.5);
    expect(updateTtsSettings({ enabled: false, voiceProfileId: 'usMale', volume: 0.5, speed: Number.NaN }).speed).toBe(1);
  });

  test('a blank Kokoro voice is stored as the default', () => {
    expect(updateTtsSettings({ enabled: false, voiceProfileId: 'usMale', volume: 0.5, kokoroVoice: '  ' }).kokoroVoice)
      .toBe('af_heart');
  });
});

describe('the Kokoro migration', () => {
  test('this database has the engine columns', () => {
    const columns = (db.prepare('pragma table_info(tts_settings)').all() as Array<{ name: string }>).map(c => c.name);
    expect(columns).toEqual(expect.arrayContaining(['engine', 'kokoro_voice', 'speed', 'voice_profile_id']));
  });

  // The shape a live install has today: speed from the ElevenLabs era, no engine.
  test('an old row stays on Tengwar, keeps its speaker, and starts Kokoro at af_heart and speed 1', () => {
    const old = new Database(':memory:');
    old.exec(`create table tts_settings (
      id integer primary key, enabled integer not null default 0,
      voice_id text not null default 'x', speed real not null default 1.0,
      voice_profile_id text not null default 'usFemale', volume real not null default 0.8,
      updated_at text not null default '')`);
    old.exec("insert into tts_settings (id, enabled, voice_id, speed, voice_profile_id, volume, updated_at) values (1, 1, 'x', 1.7, 'ukFemale', 0.6, 't')");
    addTtsEngineColumns(old);
    expect(old.prepare('select enabled, engine, voice_profile_id, kokoro_voice, speed, volume from tts_settings').get()).toEqual({
      enabled: 1, engine: 'tengwar', voice_profile_id: 'ukFemale', kokoro_voice: 'af_heart', speed: 1, volume: 0.6,
    });
  });

  test('a table that never had speed gets it', () => {
    const old = new Database(':memory:');
    old.exec("create table tts_settings (id integer primary key, enabled integer not null default 0, voice_profile_id text not null default 'usFemale', volume real not null default 0.8, updated_at text not null default '')");
    old.exec("insert into tts_settings (id, enabled) values (1, 0)");
    addTtsEngineColumns(old);
    expect(old.prepare('select engine, kokoro_voice, speed from tts_settings').get())
      .toEqual({ engine: 'tengwar', kokoro_voice: 'af_heart', speed: 1 });
  });
});
