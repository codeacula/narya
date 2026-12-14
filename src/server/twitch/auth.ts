import type express from 'express';
import { TOKEN_EXPIRY_REFRESH_BUFFER_MS } from '../../shared/constants';
import { appConfig } from '../appConfig';
import { config, isLoopbackHost } from '../config';
import { db } from '../db';
import { parseCookies } from '../http';
import type { RuntimeState, TwitchTokenResponse, TwitchUserToken } from '../runtime';
import { clearTwitchIdentity, setTwitchIdentity } from '../twitchIdentity';

export const REQUIRED_TWITCH_OAUTH_SCOPES = [
  'moderator:read:followers',
  'moderator:read:chatters',
  'channel:read:subscriptions',
  'bits:read',
  'channel:manage:redemptions',
  'channel:read:ads',
  'channel:edit:commercial',
  'channel:manage:broadcast',
  'moderator:manage:banned_users',
  'moderator:manage:automod',
  'moderator:manage:shoutouts',
  // The twitch_clear_chat step. A token granted before this was added lacks it, and the
  // step says to re-authorize rather than failing obscurely.
  'moderator:manage:chat_messages',
  'channel:manage:vips',
  'channel:manage:moderators',
  'user:read:chat',
  'user:write:chat',
  'user:manage:whispers',
  'user:read:whispers',
] as const;

export const REQUIRED_TWITCH_BOT_OAUTH_SCOPES = [
  'user:read:chat',
  'user:write:chat',
] as const;

type TwitchAuthAccount = 'user' | 'bot';

const TWITCH_AUTH_PROVIDERS: Record<TwitchAuthAccount, string> = {
  user: 'twitch',
  bot: 'twitch_bot',
};

const TWITCH_AUTH_SCOPES: Record<TwitchAuthAccount, readonly string[]> = {
  user: REQUIRED_TWITCH_OAUTH_SCOPES,
  bot: REQUIRED_TWITCH_BOT_OAUTH_SCOPES,
};

const loadTwitchToken = db.prepare(`
  select access_token as accessToken,
         refresh_token as refreshToken,
         scopes_json as scopesJson,
         token_type as tokenType,
         expires_at as expiresAt
  from twitch_oauth
  where provider = ?
`);

const saveTwitchToken = db.prepare(`
  insert into twitch_oauth (provider, access_token, refresh_token, scopes_json, token_type, expires_at, updated_at)
  values (?, ?, ?, ?, ?, ?, ?)
  on conflict(provider) do update set
    access_token = excluded.access_token,
    refresh_token = excluded.refresh_token,
    scopes_json = excluded.scopes_json,
    token_type = excluded.token_type,
    expires_at = excluded.expires_at,
    updated_at = excluded.updated_at
`);

const deleteTwitchToken = db.prepare(`delete from twitch_oauth where provider = ?`);
const twitchOAuthStateCookie = 'streamer_tools_twitch_oauth_state';

/**
 * The redirect URI's origin when `requestHost` is a different loopback name for the
 * same port (127.0.0.1:5173 vs localhost:5173), else null. Deliberately narrow: a
 * different port or a non-loopback host is a different server, and bouncing there
 * could send the operator to something that is not running.
 */
export function loopbackAliasRedirect(requestHost: string | undefined, redirectUri: string): string | null {
  if (!requestHost) return null;
  let request: URL;
  let redirect: URL;
  try {
    request = new URL(`http://${requestHost}`);
    redirect = new URL(redirectUri);
  } catch {
    return null;
  }
  const bare = (hostname: string) => hostname.replace(/^\[|\]$/g, '');
  const requestName = bare(request.hostname);
  const redirectName = bare(redirect.hostname);
  if (requestName === redirectName) return null;
  if (!isLoopbackHost(requestName) || !isLoopbackHost(redirectName)) return null;
  const effectivePort = (url: URL) => url.port || (url.protocol === 'https:' ? '443' : '80');
  if (effectivePort(request) !== effectivePort(redirect)) return null;
  return redirect.origin;
}

function parseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch (error) {
    console.error('OAuth: failed to parse cached scopes JSON:', error);
    return [];
  }
}

function loadCachedTwitchToken(account: TwitchAuthAccount): TwitchUserToken | null {
  const row = loadTwitchToken.get(TWITCH_AUTH_PROVIDERS[account]) as {
    accessToken: string;
    refreshToken: string | null;
    scopesJson: string | null;
    tokenType: string | null;
    expiresAt: string | null;
  } | null;

  if (!row?.accessToken) return null;
  const expiresAtMs = row.expiresAt ? new Date(row.expiresAt).getTime() : null;
  return {
    accessToken: row.accessToken,
    refreshToken: row.refreshToken,
    scopes: parseJsonArray(row.scopesJson),
    tokenType: row.tokenType,
    expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : null,
  };
}

export function loadCachedTwitchUserToken(): TwitchUserToken | null {
  return loadCachedTwitchToken('user');
}

export function loadCachedTwitchBotToken(): TwitchUserToken | null {
  return loadCachedTwitchToken('bot');
}

export function hydrateTwitchAuthState(state: RuntimeState) {
  state.runtimeUserToken = loadCachedTwitchUserToken();
  state.runtimeBotToken = loadCachedTwitchBotToken();
}

function persistTwitchToken(
  account: TwitchAuthAccount,
  state: RuntimeState,
  tokenData: Required<Pick<TwitchTokenResponse, 'access_token'>> & TwitchTokenResponse,
  fallbackRefreshToken: string | null = null,
): TwitchUserToken {
  const expiresAtMs = Date.now() + Math.max(60, tokenData.expires_in ?? 3600) * 1000;
  const token: TwitchUserToken = {
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token ?? fallbackRefreshToken,
    scopes: tokenData.scope ?? [],
    tokenType: tokenData.token_type ?? null,
    expiresAtMs,
  };

  saveTwitchToken.run(
    TWITCH_AUTH_PROVIDERS[account],
    token.accessToken,
    token.refreshToken,
    JSON.stringify(token.scopes),
    token.tokenType,
    new Date(expiresAtMs).toISOString(),
    new Date().toISOString(),
  );

  if (account === 'bot') {
    state.runtimeBotToken = token;
    state.twitchBotSenderId = null;
    state.twitchBotLogin = null;
    // Possibly another account: the chat pacer assumes an ordinary one until its next line.
    state.twitchBotChatRole = null;
  } else {
    state.runtimeUserToken = token;
    state.twitchSenderId = null;
    state.twitchSenderLogin = null;
    state.clearTwitchCaches();
  }
  return token;
}

function persistTwitchUserToken(
  state: RuntimeState,
  tokenData: Required<Pick<TwitchTokenResponse, 'access_token'>> & TwitchTokenResponse,
  fallbackRefreshToken: string | null = null,
): TwitchUserToken {
  return persistTwitchToken('user', state, tokenData, fallbackRefreshToken);
}

function persistTwitchBotToken(
  state: RuntimeState,
  tokenData: Required<Pick<TwitchTokenResponse, 'access_token'>> & TwitchTokenResponse,
  fallbackRefreshToken: string | null = null,
): TwitchUserToken {
  return persistTwitchToken('bot', state, tokenData, fallbackRefreshToken);
}

async function refreshTwitchToken(account: TwitchAuthAccount, state: RuntimeState, token: TwitchUserToken): Promise<TwitchUserToken | null> {
  const clientId = appConfig.twitchClientId;
  const clientSecret = appConfig.twitchClientSecret;
  if (!clientId || !clientSecret || !token.refreshToken) return null;

  try {
    const tokenRes = await fetch('https://id.twitch.tv/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'refresh_token',
        refresh_token: token.refreshToken,
      }),
    });

    const tokenData = await tokenRes.json() as TwitchTokenResponse;
    if (!tokenRes.ok || !tokenData.access_token) {
      console.error(`OAuth: ${account} token refresh failed: ${tokenData.message ?? tokenData.error ?? tokenRes.statusText}`);
      return null;
    }

    return persistTwitchToken(account, state, {
      ...tokenData,
      access_token: tokenData.access_token,
      scope: tokenData.scope ?? token.scopes,
    }, token.refreshToken);
  } catch (error) {
    console.error(`OAuth: ${account} token refresh errored:`, error);
    return null;
  }
}

/**
 * OAuth is the only way in. There used to be a TWITCH_USER_TOKEN / TWITCH_BOT_USER_TOKEN
 * environment fallback here for deployments that minted tokens elsewhere; it is gone.
 * A pasted token carries no refresh token and no expiry, so it silently rotted after a
 * few hours and reported itself as authenticated the whole time.
 */
async function getTwitchAccessToken(account: TwitchAuthAccount, state: RuntimeState): Promise<string | null> {
  const token = account === 'bot'
    ? state.runtimeBotToken ?? loadCachedTwitchBotToken()
    : state.runtimeUserToken ?? loadCachedTwitchUserToken();
  if (!token) return null;

  if (account === 'bot') state.runtimeBotToken = token;
  else state.runtimeUserToken = token;
  if (!token.expiresAtMs || token.expiresAtMs > Date.now() + TOKEN_EXPIRY_REFRESH_BUFFER_MS) {
    return token.accessToken;
  }

  const refreshed = await refreshTwitchToken(account, state, token);
  return refreshed?.accessToken ?? null;
}

export async function getTwitchUserAccessToken(state: RuntimeState): Promise<string | null> {
  return getTwitchAccessToken('user', state);
}

export async function getTwitchBotAccessToken(state: RuntimeState): Promise<string | null> {
  return getTwitchAccessToken('bot', state);
}

function getTwitchAccountAuthStatus(
  account: TwitchAuthAccount,
  state: RuntimeState,
): {
  authenticated: boolean;
  authSource: 'oauth' | null;
  tokenExpiresAt: string | null;
  missingScopes: string[];
} {
  const token = account === 'bot'
    ? state.runtimeBotToken ?? loadCachedTwitchBotToken()
    : state.runtimeUserToken ?? loadCachedTwitchUserToken();
  if (!token) {
    return { authenticated: false, authSource: null, tokenExpiresAt: null, missingScopes: [] };
  }

  if (account === 'bot') state.runtimeBotToken = token;
  else state.runtimeUserToken = token;
  return {
    authenticated: true,
    authSource: 'oauth' as const,
    tokenExpiresAt: token.expiresAtMs ? new Date(token.expiresAtMs).toISOString() : null,
    missingScopes: TWITCH_AUTH_SCOPES[account].filter(scope => !token.scopes.includes(scope)),
  };
}

export function getTwitchAuthStatus(state: RuntimeState) {
  const user = getTwitchAccountAuthStatus('user', state);
  const bot = getTwitchAccountAuthStatus('bot', state);
  return {
    twitchAuthenticated: user.authenticated,
    twitchAuthSource: user.authSource,
    twitchTokenExpiresAt: user.tokenExpiresAt,
    twitchMissingScopes: user.missingScopes,
    twitchBotAuthenticated: bot.authenticated,
    twitchBotAuthSource: bot.authSource,
    twitchBotTokenExpiresAt: bot.tokenExpiresAt,
    twitchBotMissingScopes: bot.missingScopes,
  };
}

export function registerTwitchAuthRoutes({
  app,
  state,
  connectEventSub,
  disconnectEventSub,
  resolveAccountIdentity,
  onResolvedChannelChanged,
}: {
  app: express.Express;
  state: RuntimeState;
  connectEventSub: () => void;
  disconnectEventSub: () => void;
  /**
   * Injected rather than imported: twitch/api.ts already imports this module, and
   * calling into it directly would close the cycle.
   */
  resolveAccountIdentity: (clientId: string, accessToken: string) => Promise<{ id: string; login: string } | null>;
  /**
   * Signing in (or out) can change the channel every service is keyed to, because
   * appConfig falls back to the authenticated login. That happens without a
   * PUT /api/config, so reconcileServices has to be told separately.
   */
  onResolvedChannelChanged: () => void;
}) {
  /**
   * Record who this token belongs to. Best-effort: a failed lookup leaves the token
   * working and the operator can still type the channel by hand, so it must not
   * fail the login.
   */
  async function captureAccountIdentity(account: TwitchAuthAccount, accessToken: string): Promise<boolean> {
    const clientId = appConfig.twitchClientId;
    if (!clientId) return false;
    const user = await resolveAccountIdentity(clientId, accessToken);
    if (!user?.login) {
      console.error(`OAuth: could not resolve the ${account} account's login.`);
      return false;
    }
    return setTwitchIdentity(account, { userId: user.id, login: user.login });
  }

  function startTwitchLogin(account: TwitchAuthAccount, request: express.Request, response: express.Response) {
    const clientId = appConfig.twitchClientId;
    if (!clientId) {
      response.status(500).send('TWITCH_CLIENT_ID not configured');
      return;
    }
    // The state cookie is host-only and Twitch always returns to the redirect URI's
    // host. A login started from a loopback alias of that host (127.0.0.1 vs
    // localhost — Vite prints the former, the default redirect URI says the latter)
    // would set the cookie where the callback can never read it, failing with
    // "invalid state". Hop to the redirect host first so the cookie lands there.
    const redirectTarget = loopbackAliasRedirect(request.headers.host, config.twitchRedirectUri);
    if (redirectTarget) {
      response.redirect(`${redirectTarget}${request.originalUrl}`);
      return;
    }
    const oauthState = crypto.randomUUID();
    response.cookie(twitchOAuthStateCookie, oauthState, {
      httpOnly: true,
      sameSite: 'lax',
      secure: request.secure,
      maxAge: 10 * 60 * 1000,
      path: '/api/auth/twitch/callback',
    });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: config.twitchRedirectUri,
      response_type: 'code',
      scope: TWITCH_AUTH_SCOPES[account].join(' '),
      state: `${account}:${oauthState}`,
    });
    if (request.query['force'] === '1') {
      params.set('force_verify', 'true');
    }
    response.redirect(`https://id.twitch.tv/oauth2/authorize?${params.toString()}`);
  }

  app.get('/api/auth/twitch', (request, response) => {
    startTwitchLogin('user', request, response);
  });

  app.get('/api/auth/twitch/bot', (request, response) => {
    startTwitchLogin('bot', request, response);
  });

  app.get('/api/auth/twitch/callback', async (request, response) => {
    const clientId = appConfig.twitchClientId;
    const clientSecret = appConfig.twitchClientSecret;
    const code = request.query['code'] as string | undefined;
    const error = request.query['error'] as string | undefined;
    const oauthStateParam = request.query['state'] as string | undefined;
    const expectedState = parseCookies(request.headers.cookie)[twitchOAuthStateCookie];

    response.clearCookie(twitchOAuthStateCookie, { path: '/api/auth/twitch/callback' });

    if (error || !code) {
      response.status(400).send(`Twitch OAuth error: ${error ?? 'missing code'}`);
      return;
    }
    if (!clientSecret) {
      response.status(500).send('TWITCH_CLIENT_SECRET not configured');
      return;
    }
    const [accountValue, oauthState] = oauthStateParam?.split(':', 2) ?? [];
    const account = accountValue === 'bot' ? 'bot' : accountValue === 'user' ? 'user' : null;
    if (!account || !oauthState || !expectedState || oauthState !== expectedState) {
      response.status(400).send('Twitch OAuth error: invalid state');
      return;
    }

    try {
      const tokenRes = await fetch('https://id.twitch.tv/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          grant_type: 'authorization_code',
          redirect_uri: config.twitchRedirectUri,
        }),
      });
      const tokenData = await tokenRes.json() as TwitchTokenResponse;
      if (!tokenRes.ok || !tokenData.access_token) {
        response.status(500).send(`Token exchange failed: ${tokenData.message ?? tokenData.error ?? tokenRes.statusText}`);
        return;
      }
      if (account === 'bot') {
        persistTwitchBotToken(state, { ...tokenData, access_token: tokenData.access_token });
        await captureAccountIdentity('bot', tokenData.access_token);
        console.log('OAuth: bot token cached.');
      } else {
        persistTwitchUserToken(state, { ...tokenData, access_token: tokenData.access_token });
        // Before EventSub: the channel it subscribes to is derived from this login
        // when no override is stored, so resolving it first is what lets a fresh
        // install work without the operator typing their own name.
        const channelChanged = await captureAccountIdentity('user', tokenData.access_token);
        if (channelChanged) onResolvedChannelChanged();
        console.log('OAuth: user token cached, reconnecting EventSub...');
        // A live socket makes connectEventSub a no-op, so newly granted scopes
        // would not get subscriptions until the next restart or socket drop.
        disconnectEventSub();
        connectEventSub();
      }
      response.redirect('/');
    } catch (err) {
      console.error('OAuth callback error:', err);
      response.status(500).send('Internal error during token exchange');
    }
  });

  app.get('/api/auth/twitch/status', (_request, response) => {
    response.json(getTwitchAuthStatus(state));
  });

  app.delete('/api/auth/twitch', (_request, response) => {
    deleteTwitchToken.run(TWITCH_AUTH_PROVIDERS.user);
    state.clearAuthenticatedUserState();
    // Signing out drops the derived channel too, unless an override is stored.
    clearTwitchIdentity('user');
    onResolvedChannelChanged();
    disconnectEventSub();
    response.json({ ok: true, ...getTwitchAuthStatus(state) });
  });

  app.delete('/api/auth/twitch/bot', (_request, response) => {
    deleteTwitchToken.run(TWITCH_AUTH_PROVIDERS.bot);
    state.clearAuthenticatedBotState();
    clearTwitchIdentity('bot');
    response.json({ ok: true, ...getTwitchAuthStatus(state) });
  });
}
