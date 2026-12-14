import type { Database } from 'bun:sqlite';
import type { TtsEngine, TtsPlayback, TtsSettings, TtsSettingsUpdate, TtsStatus, TtsVoice } from '../shared/api';
import { TTS_SPEED_MAX, TTS_SPEED_MIN } from '../shared/api';
import { kokoroVoiceGroup } from '../shared/kokoroVoices';
import { appConfig } from './appConfig';
import { db, runOnce } from './db';
import { HttpRouteError } from './http';
import { clampFinite } from './numeric';
import { broadcast } from './realtime';

/**
 * The speaker ids Tengwar ships. It 400s on anything else, so this set — not a
 * blacklist of the ids we happen to know Chatterbox wrote — is what a stored value
 * is checked against: an install carrying any custom Chatterbox voice would
 * otherwise fail every synthesis.
 */
const TENGWAR_SPEAKERS = new Set(['usMale', 'usFemale', 'ukMale', 'ukFemale']);
/** One of TENGWAR_SPEAKERS: 'zombiechicken', the Chatterbox-era default, 400s. */
const DEFAULT_VOICE_PROFILE_ID = 'usFemale';
/**
 * Kokoro's best-graded voice (A in the model card) and the container's own default.
 * Also what a stale stored voice falls back to while the container still lists it.
 */
export const DEFAULT_KOKORO_VOICE = 'af_heart';
const DEFAULT_SPEED = 1;
/** Kokoro ids are short (af_heart); anything this long is not one. */
const MAX_KOKORO_VOICE_LENGTH = 100;
/**
 * Tengwar is English-only and takes no language argument. Kept solely to fill
 * TtsVoice.languageId, which is narya's own shape, not part of TTS settings.
 */
const DEFAULT_LANGUAGE_ID = 'en';
const MAX_TEXT_LENGTH = 500;

/** Reachability and voice-list calls sit on the operator's path through Settings. */
const PROBE_TIMEOUT_MS = 4000;
/** Synthesis runs a model; a cold GPU load is slow but not broken. */
const SYNTHESIZE_TIMEOUT_MS = 30000;
/**
 * How long Kokoro's voice list is trusted before a synthesis re-reads it. The list
 * only changes when the container is rebuilt, and re-reading it before every
 * redemption would double the requests for nothing.
 */
const KOKORO_VOICE_LIST_TTL_MS = 5 * 60 * 1000;

/**
 * Tengwar has no per-request tuning knobs, so the Chatterbox-era tone_preset,
 * exaggeration, cfg_weight and temperature columns describe nothing the engine can
 * act on. Dropped rather than left behind, so the table matches TtsSettings exactly.
 *
 * Runs before the prepared statements below so they never compile against a shape
 * that is about to change.
 */
runOnce('2026-07-drop-chatterbox-tts-tuning-columns', () => {
  const columns = new Set(
    (db.prepare('pragma table_info(tts_settings)').all() as Array<{ name: string }>).map(column => column.name),
  );
  for (const column of ['tone_preset', 'exaggeration', 'cfg_weight', 'temperature']) {
    if (columns.has(column)) db.exec(`alter table tts_settings drop column ${column}`);
  }
});

/**
 * language_id is the same class of dead knob: it was stored, validated and rendered
 * as an editable field, but never reached Tengwar, whose synthesize body is
 * {text, speakerId} and which is English-only. A separate key from the migration
 * above because that one has already run on existing installs.
 */
runOnce('2026-07-drop-tts-language-id-column', () => {
  const columns = (db.prepare('pragma table_info(tts_settings)').all() as Array<{ name: string }>)
    .map(column => column.name);
  if (columns.includes('language_id')) db.exec('alter table tts_settings drop column language_id');
});

/**
 * Kokoro arrives as a second engine. An install that predates it gets:
 *
 * - `engine`, defaulting to tengwar, so nothing changes until the operator picks Kokoro;
 * - `kokoro_voice`, its own column, so the Tengwar speaker in voice_profile_id survives
 *   a switch to Kokoro and back;
 * - `speed` reset to 1.0. The column has existed since the ElevenLabs era and nothing
 *   has read it since, so whatever it holds was never heard. Kokoro is the first engine
 *   to act on it, and it should start at normal speed, not at a forgotten value.
 *
 * runOnce, not every boot: the reset would otherwise undo the operator's speed on each
 * restart. Exported so a test can run it against an old-shaped table.
 */
export function addTtsEngineColumns(database: Database): void {
  const columns = new Set(
    (database.prepare('pragma table_info(tts_settings)').all() as Array<{ name: string }>).map(column => column.name),
  );
  if (!columns.has('engine')) {
    database.exec("alter table tts_settings add column engine text not null default 'tengwar'");
  }
  if (!columns.has('kokoro_voice')) {
    database.exec(`alter table tts_settings add column kokoro_voice text not null default '${DEFAULT_KOKORO_VOICE}'`);
  }
  if (columns.has('speed')) {
    database.exec('update tts_settings set speed = 1.0');
  } else {
    database.exec('alter table tts_settings add column speed real not null default 1.0');
  }
}

runOnce('2026-12-tts-engine-kokoro-voice-speed', () => addTtsEngineColumns(db));

const getTtsSettingsRow = db.prepare(`
  select
    enabled,
    engine,
    voice_profile_id as voiceProfileId,
    kokoro_voice as kokoroVoice,
    speed,
    volume,
    updated_at as updatedAt
  from tts_settings
  where id = 1
`);

const upsertTtsSettings = db.prepare(`
  insert into tts_settings (
    id, enabled, engine, voice_profile_id, kokoro_voice, speed, volume, updated_at
  )
  values (1, ?, ?, ?, ?, ?, ?, ?)
  on conflict(id) do update set
    enabled = excluded.enabled,
    engine = excluded.engine,
    voice_profile_id = excluded.voice_profile_id,
    kokoro_voice = excluded.kokoro_voice,
    speed = excluded.speed,
    volume = excluded.volume,
    updated_at = excluded.updated_at
`);

type TtsSettingsRow = {
  enabled: number;
  engine: string;
  voiceProfileId: string;
  kokoroVoice: string;
  speed: number;
  volume: number;
  updatedAt: string;
};

/**
 * Rows written before the move to Tengwar hold Chatterbox voice ids that Tengwar
 * rejects. Remapped on read rather than rewritten in a migration, so a settings row
 * the operator never revisits still speaks instead of 400ing.
 *
 * Validated against the known speaker set rather than against a blacklist of the two
 * legacy defaults: a Chatterbox install could hold any custom voice id, and letting
 * an unknown one through means every synthesize call 400s.
 */
function resolveVoiceProfileId(stored: string): string {
  return TENGWAR_SPEAKERS.has(stored) ? stored : DEFAULT_VOICE_PROFILE_ID;
}

function resolveEngine(value: unknown): TtsEngine | null {
  return value === 'tengwar' || value === 'kokoro' ? value : null;
}

/**
 * Kokoro's voices are not a fixed set like Tengwar's, so a stored id is only trimmed
 * and bounded here. Whether the container still has it is checked against its live
 * list at synthesis time (`resolveKokoroVoice`), where a stale id falls back instead
 * of failing every redemption.
 */
function normalizeKokoroVoice(value: string): string {
  return value.trim().slice(0, MAX_KOKORO_VOICE_LENGTH) || DEFAULT_KOKORO_VOICE;
}

function clampSpeed(value: unknown): number {
  return Math.round(clampFinite(Number(value), TTS_SPEED_MIN, TTS_SPEED_MAX, DEFAULT_SPEED) * 100) / 100;
}

function rowToTtsSettings(row: TtsSettingsRow): TtsSettings {
  return {
    enabled: row.enabled === 1,
    engine: resolveEngine(row.engine) ?? 'tengwar',
    voiceProfileId: resolveVoiceProfileId(row.voiceProfileId),
    kokoroVoice: normalizeKokoroVoice(row.kokoroVoice ?? ''),
    speed: clampSpeed(row.speed),
    volume: row.volume,
    updatedAt: row.updatedAt || null,
  };
}

function defaultTtsSettings(): TtsSettings {
  return {
    enabled: false,
    engine: 'tengwar',
    voiceProfileId: DEFAULT_VOICE_PROFILE_ID,
    kokoroVoice: DEFAULT_KOKORO_VOICE,
    speed: DEFAULT_SPEED,
    volume: 0.8,
    updatedAt: null,
  };
}

export function getTtsSettings(): TtsSettings {
  const row = getTtsSettingsRow.get() as TtsSettingsRow | null;
  return row ? rowToTtsSettings(row) : defaultTtsSettings();
}

/**
 * The engine fields are optional in the update: absent means keep what is stored, so
 * a caller that only knows the Tengwar-era shape cannot reset the engine, the Kokoro
 * voice or the speed by saving.
 */
export function updateTtsSettings(update: TtsSettingsUpdate): TtsSettings {
  const prev = getTtsSettings();
  const updatedAt = new Date().toISOString();
  const voiceProfileId = resolveVoiceProfileId(update.voiceProfileId.trim());
  const engine = resolveEngine(update.engine) ?? prev.engine;
  const kokoroVoice = typeof update.kokoroVoice === 'string' ? normalizeKokoroVoice(update.kokoroVoice) : prev.kokoroVoice;
  const speed = update.speed !== undefined ? clampSpeed(update.speed) : prev.speed;
  const volume = clampFinite(Number(update.volume), 0, 1, 0.8);
  upsertTtsSettings.run(
    update.enabled ? 1 : 0,
    engine,
    voiceProfileId,
    kokoroVoice,
    speed,
    volume,
    updatedAt,
  );
  return getTtsSettings();
}

/** What a speech service is assumed to send when it names no audio type at all. */
const DEFAULT_AUDIO_MIME_TYPE = 'audio/wav';

/**
 * The audio type the overlay is told to decode, taken from the response rather than
 * assumed. A service that answers in MP3 (or any format but WAV) while narya labels
 * it audio/wav plays nothing, and nothing says why.
 *
 * A missing or generic type (application/octet-stream) keeps the WAV default, which
 * is what every engine is asked for. A JSON or text body on a 200 is not audio at
 * all, so it fails here, loudly, instead of reaching the overlay as noise.
 */
export function audioMimeType(response: Response, service: string): string {
  const type = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (type.startsWith('audio/')) return type;
  if (type === 'application/json' || type.startsWith('text/')) {
    throw new HttpRouteError(502, `${service} sent ${type} instead of audio.`);
  }
  return DEFAULT_AUDIO_MIME_TYPE;
}

export type SynthesizedSpeech = { audio: Buffer; mimeType: string };

/**
 * The upstream's own words for what went wrong. Tengwar answers {error}; Kokoro is
 * FastAPI, which answers {detail: {message}} for its own errors, {detail: "..."} for
 * an HTTPException and {detail: [{msg}]} for a request it could not validate.
 */
async function readEngineError(response: Response, fallback: string): Promise<string> {
  let text = '';
  try {
    text = await response.text();
  } catch (textError) {
    console.error('TTS: failed to read error response text:', textError);
    return fallback;
  }
  try {
    const parsed = JSON.parse(text) as { message?: unknown; error?: unknown; detail?: unknown };
    const detail = parsed.detail as { message?: unknown } | Array<{ msg?: unknown }> | string | null | undefined;
    const candidates: unknown[] = [
      parsed.message,
      parsed.error,
      typeof detail === 'string' ? detail : undefined,
      Array.isArray(detail) ? detail[0]?.msg : detail && typeof detail === 'object' ? detail.message : undefined,
    ];
    const message = candidates.find((value): value is string => typeof value === 'string' && value.trim() !== '');
    return message?.trim() || text.trim() || fallback;
  } catch {
    return text.trim() || fallback;
  }
}

/**
 * Every call is bounded. Without a timeout an unreachable-but-not-refusing address
 * (a Tailscale peer that went to sleep, say) hangs the Settings page or a redemption
 * indefinitely instead of reporting that the service is down.
 */
async function engineFetch(service: string, url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    const message = await readEngineError(response, `${service} service error: ${response.status}`);
    // Keep the upstream status class. A 400 ("unknown speakerId", "voice not found")
    // is a configuration problem the operator can act on; collapsing it into a 500
    // hides the one part of the response that says what to fix. Anything else is the
    // upstream being broken, which is a 502 from narya's side, not narya's own failure.
    throw new HttpRouteError(response.status === 400 ? 400 : 502, message);
  }
  return response;
}

/**
 * The reachability probe. /health is unauthenticated on both engines, which makes it
 * the honest answer to "is the service up?" — probing a data endpoint instead would
 * report a misconfigured API key as an unreachable service.
 */
async function probeHealth(engine: TtsEngine, baseUrl: string): Promise<TtsStatus> {
  try {
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!response.ok) {
      return { ok: false, engine, baseUrl, error: `${response.status} ${response.statusText}` };
    }
    return { ok: true, engine, baseUrl };
  } catch (error) {
    return { ok: false, engine, baseUrl, error: error instanceof Error ? error.message : 'Unavailable' };
  }
}

/**
 * One speech engine. `speakText`, the Settings test and the step runner only ever
 * reach an engine through this shape, so which one runs is decided in one place.
 */
type SpeechEngine = {
  baseUrl(): string;
  status(settings: TtsSettings): Promise<TtsStatus>;
  voices(): Promise<TtsVoice[]>;
  synthesize(text: string, settings: TtsSettings): Promise<SynthesizedSpeech>;
};

/**
 * Tengwar authenticates with X-Api-Key, and only when a key is configured on its
 * side — an unkeyed instance accepts requests without the header, so sending an
 * empty one would be worse than sending none.
 */
function tengwarHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  const apiKey = appConfig.tengwarApiKey;
  if (apiKey) headers['X-Api-Key'] = apiKey;
  return headers;
}

const tengwar: SpeechEngine = {
  baseUrl: () => appConfig.tengwarBaseUrl,

  status: () => probeHealth('tengwar', appConfig.tengwarBaseUrl),

  /**
   * Tengwar's speaker list. Its shape is {voices:[{id,name}]}; the remaining TtsVoice
   * fields are narya's own, and Tengwar has nothing to say about them, so they carry
   * neutral values rather than invented ones.
   */
  async voices() {
    const response = await engineFetch('Tengwar', `${appConfig.tengwarBaseUrl}/voices`, { headers: tengwarHeaders() }, PROBE_TIMEOUT_MS);
    const body = await response.json() as { voices?: unknown };
    if (!Array.isArray(body.voices)) throw new Error('Tengwar returned an invalid voices response.');
    return body.voices.map(voice => {
      const entry = (voice ?? {}) as { id?: unknown; name?: unknown };
      if (typeof entry.id !== 'string' || !entry.id) {
        throw new Error('Tengwar returned an invalid voices response.');
      }
      return {
        id: entry.id,
        name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
        category: 'tengwar',
        languageId: DEFAULT_LANGUAGE_ID,
        createdAt: null,
      };
    });
  },

  async synthesize(text, settings) {
    const response = await engineFetch(
      'Tengwar',
      `${appConfig.tengwarBaseUrl}/synthesize`,
      {
        method: 'POST',
        headers: tengwarHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          text,
          speakerId: settings.voiceProfileId || DEFAULT_VOICE_PROFILE_ID,
        }),
      },
      SYNTHESIZE_TIMEOUT_MS,
    );
    const mimeType = audioMimeType(response, 'Tengwar');
    return { audio: Buffer.from(await response.arrayBuffer()), mimeType };
  },
};

type KokoroVoiceList = { baseUrl: string; fetchedAt: number; ids: Set<string>; defaultVoice: string | null };

let kokoroVoiceCache: KokoroVoiceList | null = null;

/** Tests start each case from an empty cache; nothing else needs to clear it. */
export function clearKokoroVoiceCache(): void {
  kokoroVoiceCache = null;
}

/**
 * Kokoro's live voice list, from the cache while it is fresh and the address has not
 * changed. Null when the list cannot be read: the caller then sends the stored voice
 * as-is, because an unreadable list says nothing about whether that voice exists.
 */
async function kokoroVoiceList(): Promise<KokoroVoiceList | null> {
  const baseUrl = appConfig.kokoroBaseUrl;
  if (kokoroVoiceCache && kokoroVoiceCache.baseUrl === baseUrl
    && Date.now() - kokoroVoiceCache.fetchedAt < KOKORO_VOICE_LIST_TTL_MS) {
    return kokoroVoiceCache;
  }
  try {
    await kokoro.voices();
    return kokoroVoiceCache;
  } catch (error) {
    console.warn('TTS: could not read the Kokoro voice list; using the stored voice as-is:', error);
    return null;
  }
}

/**
 * The voice to send. A stored id the container no longer lists (it was renamed, or
 * the URL now points at a different container) would make Kokoro 400 every line a
 * viewer redeems, so it falls back to af_heart, or the container's own default, or
 * whatever it lists first. Settings shows the fallback (`voiceFallback`) until the
 * operator picks a voice; the stored id itself is never rewritten behind their back.
 */
function resolveKokoroVoice(
  stored: string,
  list: KokoroVoiceList | null,
): { voice: string; fallback?: { stored: string; using: string } } {
  if (!list || list.ids.size === 0 || list.ids.has(stored)) return { voice: stored };
  const first = list.ids.values().next().value as string;
  const using = list.ids.has(DEFAULT_KOKORO_VOICE)
    ? DEFAULT_KOKORO_VOICE
    : list.defaultVoice && list.ids.has(list.defaultVoice) ? list.defaultVoice : first;
  return { voice: using, fallback: { stored, using } };
}

const kokoro: SpeechEngine = {
  baseUrl: () => appConfig.kokoroBaseUrl,

  async status(settings) {
    const status = await probeHealth('kokoro', appConfig.kokoroBaseUrl);
    if (!status.ok) return status;
    const { fallback } = resolveKokoroVoice(settings.kokoroVoice, await kokoroVoiceList());
    return fallback ? { ...status, voiceFallback: fallback } : status;
  },

  /**
   * GET /v1/audio/voices answers {voices:[{id,name,overall_grade?,…}], default_voice}.
   * Older containers answered plain strings (still served under ?legacy=true), so a
   * string entry is read as an id. Every successful read refreshes the cache that
   * synthesis validates against.
   */
  async voices() {
    const baseUrl = appConfig.kokoroBaseUrl;
    const response = await engineFetch('Kokoro', `${baseUrl}/v1/audio/voices`, {}, PROBE_TIMEOUT_MS);
    const body = await response.json() as { voices?: unknown; default_voice?: unknown };
    if (!Array.isArray(body.voices)) throw new Error('Kokoro returned an invalid voices response.');
    const voices: TtsVoice[] = body.voices.map(voice => {
      const entry = (typeof voice === 'string' ? { id: voice } : voice ?? {}) as {
        id?: unknown;
        name?: unknown;
        overall_grade?: unknown;
      };
      if (typeof entry.id !== 'string' || !entry.id) {
        throw new Error('Kokoro returned an invalid voices response.');
      }
      const group = kokoroVoiceGroup(entry.id);
      return {
        id: entry.id,
        name: typeof entry.name === 'string' && entry.name ? entry.name : entry.id,
        category: group.label,
        languageId: group.languageId,
        createdAt: null,
        ...(typeof entry.overall_grade === 'string' && entry.overall_grade ? { grade: entry.overall_grade } : {}),
      };
    });
    kokoroVoiceCache = {
      baseUrl,
      fetchedAt: Date.now(),
      ids: new Set(voices.map(voice => voice.id)),
      defaultVoice: typeof body.default_voice === 'string' ? body.default_voice : null,
    };
    return voices;
  },

  /**
   * POST /v1/audio/speech, the OpenAI-compatible route. `stream: false` because the
   * container streams by default, sentence by sentence, and narya wants one whole WAV
   * to hand to the overlay rather than chunks behind a provisional header.
   */
  async synthesize(text, settings) {
    const { voice, fallback } = resolveKokoroVoice(settings.kokoroVoice, await kokoroVoiceList());
    if (fallback) {
      console.warn(`TTS: Kokoro has no voice "${fallback.stored}"; speaking with "${fallback.using}" until another voice is picked in the Speech settings.`);
    }
    const response = await engineFetch(
      'Kokoro',
      `${appConfig.kokoroBaseUrl}/v1/audio/speech`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'kokoro',
          input: text,
          voice,
          response_format: 'wav',
          speed: settings.speed,
          stream: false,
        }),
      },
      SYNTHESIZE_TIMEOUT_MS,
    );
    const mimeType = audioMimeType(response, 'Kokoro');
    return { audio: Buffer.from(await response.arrayBuffer()), mimeType };
  },
};

const ENGINES: Record<TtsEngine, SpeechEngine> = { tengwar, kokoro };

/** The chosen engine's reachability, plus a stale-voice notice for Kokoro. */
export async function getTtsEngineStatus(): Promise<TtsStatus> {
  const settings = getTtsSettings();
  const engine = ENGINES[settings.engine];
  // Switched off means switched off: no probe, no connection, nothing in the engine's
  // log. An operator who disabled TTS should not leave narya quietly polling it.
  if (!settings.enabled) {
    return { ok: false, disabled: true, engine: settings.engine, baseUrl: engine.baseUrl() };
  }
  return engine.status(settings);
}

/** The chosen engine's voices. Empty, without a request, while TTS is off. */
export async function getTtsVoices(): Promise<TtsVoice[]> {
  const settings = getTtsSettings();
  if (!settings.enabled) return [];
  return ENGINES[settings.engine].voices();
}

/**
 * Speaks `text` on the TTS overlay. Resolves true once `tts:speak` went out, false when
 * nothing was said (TTS off, or nothing to say). A queued line passes its part's ack id.
 *
 * No `force` escape hatch: the Test button used to pass one, which meant a disabled
 * module still opened a connection to the speech service. Disabled now means every
 * caller stops here.
 *
 * `stillWanted` is asked after synthesis, before the line goes out: a queued item that
 * was cut (Skip, Stop all) while its audio was being made resolves false and says nothing,
 * so a line Stop all put back in line is not heard twice.
 */
export async function speakText(text: string, options: { queueItemId?: string; stillWanted?: () => boolean } = {}): Promise<boolean> {
  const settings = getTtsSettings();
  if (!settings.enabled) return false;
  if (!text.trim()) return false;

  const sanitized = text.trim().slice(0, MAX_TEXT_LENGTH);
  const { audio, mimeType } = await ENGINES[settings.engine].synthesize(sanitized, settings);
  if (options.stillWanted && !options.stillWanted()) return false;
  const payload: TtsPlayback = {
    id: crypto.randomUUID(),
    audioBase64: audio.toString('base64'),
    mimeType,
    volume: settings.volume,
    ...(options.queueItemId ? { queueItemId: options.queueItemId } : {}),
  };
  broadcast('tts:speak', payload);
  return true;
}
