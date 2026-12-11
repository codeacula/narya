import type { Express } from 'express';
import { clampFinite } from './numeric';
import { getTwitchRoomId } from './chat';
import { getAutomodHold, getAutomodQueue, resolveAutomodHold } from './automod';
import { db } from './db';
import { getEmoteMap } from './emotes';
import { handle, HttpRouteError, parseJsonColumn } from './http';
import { searchChatHistory } from './retention';
import { getScreenChatCleared } from './screenChat';
import { getActiveStreamSession } from './streamSession';
import {
  createClipButton,
  deleteClipButton,
  getClipButtons,
  triggerClipButton,
  updateClipButton,
} from './clips';
import { clearManualMusic, getCurrentMusic, setManualMusic } from './music';
import { getObsStatus, isObsConnected, switchObsScene, triggerObsTransition } from './obs';
import { listMediaFiles } from './media';
import type { RuntimeState } from './runtime';
import {
  createSoundButton,
  deleteSoundButton,
  getSoundButtons,
  triggerSoundButton,
  updateSoundButton,
} from './sounds';
import { resolveAutomodMessage } from './twitch/api';
import {
  getTtsEngineStatus,
  getTtsSettings,
  getTtsVoices,
  speakText,
  updateTtsSettings,
} from './tts';
import { getTwitchChannel } from './twitchIdentity';

/** Twitch's limit on one chat message, in characters. */
const MAX_CHAT_MESSAGE_LENGTH = 500;

export function registerCoreRoutes(app: Express, state: RuntimeState) {
  app.get('/api/health', (_request, response) => {
    response.json({
      ok: true,
      twitchChannel: getTwitchChannel(),
      obsConnected: isObsConnected(),
      twitchRoomId: getTwitchRoomId(),
      eventSubConnected: state.eventSubConnected,
    });
  });

  app.get('/api/obs/status', (_request, response) => {
    response.json(getObsStatus());
  });

  app.get('/api/music/current', (_request, response) => {
    response.json(getCurrentMusic());
  });

  app.put('/api/music/current', (request, response) => {
    const music = setManualMusic(request.body);
    if (!music) {
      response.status(400).json({ error: 'status must be playing, paused, or stopped' });
      return;
    }

    response.json(music);
  });

  app.delete('/api/music/current', async (_request, response) => {
    response.json(await clearManualMusic());
  });

  // The overlays' chat seed (only the overlays read this). Scoped to the stream that is
  // live right now: a browser source that loads before or between streams must not put
  // the last stream's chat back on screen. Off stream there is nothing to show; chat
  // that arrives meanwhile still reaches the overlay over the socket.
  app.get('/api/chat/recent', (_request, response) => {
    const session = getActiveStreamSession();
    if (!session) {
      response.json([]);
      return;
    }
    // Twitch's started_at has no milliseconds ("…:02Z") and received_at does
    // ("…:02.123Z"); as strings the first sorts after the second, so normalise before
    // comparing or a message from the stream's first second would be dropped.
    const since = new Date(session.startedAt).toISOString();
    // And only what arrived after the operator last cleared the screen (/clear), so a
    // refreshed browser source does not bring the cleared chat back. Strictly after,
    // matching the overlays' own filter (chatAfterScreenClear). '' when never cleared
    // sorts below every timestamp.
    const clearedAt = getScreenChatCleared().clearedAt ?? '';
    const rows = db
      .prepare(`
        select
          id,
          channel,
          username,
          display_name as displayName,
          color,
          message,
          received_at as receivedAt,
          deleted_at as deletedAt,
          deleted_reason as deletedReason,
          badges_json as badgesJson,
          emotes_json as emotesJson,
          is_first_in_session as isFirstThisSession,
          is_first_ever as isFirstEver
        from chat_messages
        where received_at >= ? and received_at > ?
        order by received_at desc
        limit 40
      `)
      .all(since, clearedAt)
      .reverse()
      .map((row) => {
        const r = row as Record<string, unknown> & { badgesJson: string | null; emotesJson: string | null };
        const { badgesJson, emotesJson, ...rest } = r;
        return {
          ...rest,
          badges: parseJsonColumn<Record<string, string>>(badgesJson),
          emotes: parseJsonColumn<Record<string, string[]>>(emotesJson),
          isFirstTimer: Boolean(r.isFirstEver),
          isFirstThisSession: Boolean(r.isFirstThisSession),
          isFirstEver: Boolean(r.isFirstEver),
        };
      });

    response.json(rows);
  });

  app.get('/api/chat/events/recent', (_request, response) => {
    const rows = db
      .prepare(`
        select
          id,
          type,
          channel,
          message_id as messageId,
          username,
          payload_json as payloadJson,
          occurred_at as occurredAt
        from chat_events
        order by occurred_at desc
        limit 100
      `)
      .all()
      .reverse()
      .map((row) => {
        const event = row as Record<string, unknown> & { payloadJson: string };
        const { payloadJson, ...rest } = event;
        return { ...rest, payload: parseJsonColumn<Record<string, unknown>>(payloadJson) };
      });

    response.json(rows);
  });

  // Full-history chat search across the live database and the archive, with the
  // same substring rule on both (retention.ts searchChatHistory). Operator
  // surface — it rides the standing /api/* guard.
  app.get('/api/chat/search', (request, response) => {
    const raw = request.query.q;
    const query = typeof raw === 'string' ? raw.trim() : Array.isArray(raw) ? String(raw[0] ?? '').trim() : '';
    if (query === '') {
      response.status(400).json({ error: 'q is required (search across live and archived chat)' });
      return;
    }
    // Twitch caps a chat message at 500 characters, so a longer query can match
    // nothing — but would still cost a trigram lookup per character.
    if ([...query].length > MAX_CHAT_MESSAGE_LENGTH) {
      response.status(400).json({ error: `q can be at most ${MAX_CHAT_MESSAGE_LENGTH} characters, the length of a chat message` });
      return;
    }
    const limit = clampFinite(Number.parseInt(String(request.query.limit ?? ''), 10), 1, 100, 50);
    response.json(searchChatHistory(query, limit));
  });

  app.post('/api/obs/scenes/:sceneName', async (request, response) => {
    try {
      const obsStatus = await switchObsScene(request.params.sceneName);
      response.json({ ok: true, obsStatus });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'OBS scene switch failed';
      response.status(message.includes('was not found') ? 400 : 502).json({ error: message });
    }
  });

  app.post('/api/obs/transition', async (_request, response) => {
    try {
      const obsStatus = await triggerObsTransition();
      response.json({ ok: true, obsStatus });
    } catch (error) {
      response.status(502).json({ error: error instanceof Error ? error.message : 'OBS transition failed' });
    }
  });

  app.get('/api/media', (_request, response) => {
    response.json(listMediaFiles());
  });

  const labeledButtonRoutes = [
    {
      path: 'sounds',
      notFound: 'Sound button not found',
      list: getSoundButtons,
      create: createSoundButton,
      update: updateSoundButton,
      remove: deleteSoundButton,
      trigger: triggerSoundButton,
    },
    {
      path: 'clips',
      notFound: 'Clip button not found',
      list: getClipButtons,
      create: createClipButton,
      update: updateClipButton,
      remove: deleteClipButton,
      trigger: triggerClipButton,
    },
  ] as const;
  for (const route of labeledButtonRoutes) {
    app.get(`/api/${route.path}`, (_request, response) => {
      response.json(route.list());
    });

    app.post(`/api/${route.path}`, handle((request, response) => {
      response.status(201).json(route.create(request.body));
    }));

    app.put(`/api/${route.path}/:id`, handle<{ id: string }>((request, response) => {
      response.json(route.update(request.params.id, request.body));
    }));

    app.delete(`/api/${route.path}/:id`, handle<{ id: string }>((request, response) => {
      route.remove(request.params.id);
      response.status(204).end();
    }));

    app.post(`/api/${route.path}/:id/play`, (request, response) => {
      const playback = route.trigger(request.params.id);
      if (!playback) {
        response.status(404).json({ error: route.notFound });
        return;
      }
      response.json(playback);
    });
  }

  app.get('/api/automod/queue', (_request, response) => {
    response.json(getAutomodQueue());
  });

  const automodActions = [
    { path: 'allow', action: 'ALLOW', resolution: 'allowed' },
    { path: 'deny', action: 'DENY', resolution: 'denied' },
  ] as const;
  for (const { path, action, resolution } of automodActions) {
    app.post(`/api/automod/:id/${path}`, handle<{ id: string }>(async (request, response) => {
      const id = request.params.id;
      // Check locally first so an unknown id 404s without any Twitch side
      // effect, and an already-resolved hold (EventSub won the race) returns
      // idempotently instead of erroring.
      const existing = getAutomodHold(id);
      if (!existing) throw new HttpRouteError(404, 'AutoMod hold not found.');
      if (existing.resolvedAt) {
        response.json(existing);
        return;
      }
      const result = await resolveAutomodMessage(state, id, action);
      // 'gone' is a guess — Twitch no longer knows the hold, so we assume it aged
      // out. A later automod.message.update carrying the real verdict replaces it.
      const hold = result.outcome === 'gone'
        ? resolveAutomodHold(id, 'expired', null)
        : resolveAutomodHold(id, resolution, result.moderatorLogin, { authoritative: true });
      response.json(hold ?? existing);
    }));
  }

  app.get('/api/emotes', async (_request, response) => {
    response.json(await getEmoteMap(getTwitchRoomId()));
  });

  app.get('/api/tts/settings', (_request, response) => {
    response.json(getTtsSettings());
  });

  app.put('/api/tts/settings', handle((request, response) => {
    const body = request.body as {
      enabled?: unknown;
      engine?: unknown;
      voiceProfileId?: unknown;
      kokoroVoice?: unknown;
      speed?: unknown;
      volume?: unknown;
    };
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : false;
    const voiceProfileId = typeof body.voiceProfileId === 'string' ? body.voiceProfileId.trim() : '';
    const volume = typeof body.volume === 'number' ? body.volume : 0.8;
    // Absent or unrecognised engine fields keep what is stored (updateTtsSettings).
    const engine = body.engine === 'tengwar' || body.engine === 'kokoro' ? body.engine : undefined;
    const kokoroVoice = typeof body.kokoroVoice === 'string' ? body.kokoroVoice : undefined;
    const speed = typeof body.speed === 'number' ? body.speed : undefined;
    response.json(updateTtsSettings({ enabled, voiceProfileId, volume, engine, kokoroVoice, speed }));
  }));

  app.get('/api/tts/status', async (_request, response) => {
    response.json(await getTtsEngineStatus());
  });

  app.get('/api/tts/voices', handle(async (_request, response) => {
    response.json(await getTtsVoices());
  }));

  // Refuses rather than force-speaking. The test button used to bypass the enabled
  // flag, which meant "TTS is off" still reached out to the speech service — the one
  // thing a disabled module must never do.
  app.post('/api/tts/speak', handle(async (request, response) => {
    const body = request.body as { text?: unknown };
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) throw new HttpRouteError(400, 'text is required.');
    if (!getTtsSettings().enabled) {
      throw new HttpRouteError(409, 'Text-to-Speech is disabled. Enable it before testing.');
    }
    await speakText(text);
    response.json({ ok: true });
  }));

}
