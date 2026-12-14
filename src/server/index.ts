import { registerActionRoutes } from './actions';
import { registerAppConfigRoutes, type AppConfigChange } from './appConfig';
import { registerAppRewardRoutes } from './appRewards';
import { registerAppsRoutes } from './apps';
import { getOverlayToken, requireAppToken, requireDashboardToken } from './auth';
import { getActionExecutor, getTriggerDispatcher, initAutomation, recoverLostQueuedRuns } from './automation';
import { registerAutomationTriggerRoutes, seedBuiltInSlashCommands, seedBuiltInViewerCommands } from './automationTriggers';
import { registerTriggerOverrideRoutes } from './triggerOverrides';
import { registerTestValueRoutes } from './testValues';
import { startAutomaticAds } from './automaticAds';
import { registerCategoryModuleRoutes } from './categoryModules';
import { registerChattersRoutes } from './chatters';
import { registerChecklistRoutes } from './checklists';
import { registerCounterRoutes } from './counters';
import {
  migrateLegacyAlerts,
  migrateLegacyCategoryModules,
  migrateLegacyChatbotCommands,
  migrateLegacyMediaIntoAssets,
  migrateLegacyRewardBindings,
  migrateQuackCommandIntoAction,
} from './legacyMigration';
import { registerMediaAssetRoutes } from './mediaAssets';
import { registerMediaStopRoutes } from './mediaStop';
import { migrateActionsIntoQueues, migrateMediaMuteIntoPause, registerQueueRoutes } from './queues';
import { migratePadsIntoManualTriggers } from './padMigration';
import { registerHoldingSceneRoutes } from './holdingScenes';
import { registerPinnedCardRoutes } from './pinnedCard';
import { registerScreenChatRoutes } from './screenChat';
import { registerOverlayBarRoutes } from './overlayBars';
import { registerOverlayAdRoutes } from './overlayAds';
import { registerOverlayPlaceholderRoutes } from './overlayPlaceholders';
import { registerWindDownRoutes, setWindDownTitleApplier } from './windDown';
import { applyWindDownTitle, startWindDownLoop, windDownTitlePort } from './windDownLoop';
import { applyTwitchChannel, connectTwitchChat } from './chat';
import { config, isLoopbackHost } from './config';
import { registerDashboardRoutes, startDashboardHeartbeat } from './dashboard/status';
import { clearDiscordStatusCache, registerDiscordRoutes } from './discord';
import { connectEventSub, disconnectEventSub, registerEventSubRoutes } from './eventsub';
import { registerGoLiveRoutes } from './goLive';
import { registerLlmRoutes } from './llm';
import { restartMusicPolling, startMusicPolling } from './music';
import { broadcastObsStatus, connectObs, reconnectObs } from './obs';
import { app, broadcast, server } from './realtime';
import { reconcileRedis, startRedis } from './redis';
import { startRedisInbound, stopRedisInbound } from './redisInbound';
import { registerQuoteRoutes } from './quotes';
import { registerCoreRoutes } from './routes';
import { pruneChatHistory } from './retention';
import { RuntimeState } from './runtime';
import { registerStaticRoutes } from './static';
import { registerStreamCategoryRoutes } from './streamCategories';
import { registerStreamStatusRoutes } from './streamStatus';
import { pruneAutomationRuns } from './triggerDispatcher';
import { hydrateTwitchAuthState, registerTwitchAuthRoutes } from './twitch/auth';
import { fetchAuthenticatedTwitchUser, registerTwitchApiRoutes } from './twitch/api';
import { getAuthenticatedTwitchLogin } from './twitchIdentity';
import { registerViewerRewardRoutes } from './viewerRewards';
import { registerViewerRoleRoutes } from './viewers';

const runtimeState = new RuntimeState();
hydrateTwitchAuthState(runtimeState);
// Convert the pre-automation tables before anything serves a request, so the
// first read of /api/media-assets already reflects the operator's existing media.
// Guarded by the migration ledger; a second boot is a no-op.
// Order matters: the chatbot migration binds sound steps to media-asset ids, which
// only exist once the media migration has run.
migrateLegacyMediaIntoAssets();
migrateLegacyChatbotCommands();
migrateLegacyRewardBindings();
migrateLegacyAlerts();
migrateLegacyCategoryModules();
// Same reason: !quack was a hard-coded chat branch, and is now an ordinary Action
// with a random-selection play_media step. Must follow the media migration, which
// is what gives the quack sounds the asset ids this binds to.
migrateQuackCommandIntoAction();
// Alerts, Media and TTS on first run (once per database), before anything can enqueue,
// then (once) every existing Action into its default queue. After every migration above
// that creates Actions, so a fresh install's !quack lands in Media too.
migrateActionsIntoQueues();
// The retired master media mute: if it was on at upgrade, Media starts paused (once).
// After the queues exist, before anything can enqueue.
migrateMediaMuteIntoPause();
// The tablet's sound and clip pads become Manual buttons running a no-queue play Action
// (once). After the queues and every migration that makes Actions, so nothing later
// moves a pad into the Media queue: pads still play while Media is paused.
migratePadsIntoManualTriggers();
initAutomation(runtimeState);
// Queue items live in memory: runs still `queued` from before this restart are `lost`,
// and their redeems on Narya's rewards are refunded in the background (lostRuns.ts).
// Before chat and EventSub connect, so nothing new can be queued yet.
recoverLostQueuedRuns(runtimeState);
// The four commands the dashboard chat bar used to parse client-side, seeded as
// ordinary editable Action + trigger rows rather than special-cased code paths.
seedBuiltInSlashCommands();
// !commands: a viewer asks which chat commands they can run (the {commands} token).
// Once per database, and not at all when a trigger already answers to !commands.
seedBuiltInViewerCommands();

// Apply a settings change by reconnecting only the services whose config changed,
// so the operator never has to restart the process after editing Settings.
function reconcileServices(changes: Set<AppConfigChange>) {
  if (changes.has('twitchChannel')) {
    runtimeState.clearTwitchChannelState();
    void applyTwitchChannel();
  }
  if (changes.has('twitchChannel') || changes.has('twitchCredentials')) {
    runtimeState.twitchAppToken = null;
    disconnectEventSub(runtimeState);
    void connectEventSub(runtimeState);
  }
  if (changes.has('obs')) {
    void reconnectObs();
  }
  // Display-only: the dashboard and tablet read the prefix off obs:status, so they
  // just need to be told. Reconnecting OBS to apply it would drop a live session.
  if (changes.has('obsScenePrefix')) {
    broadcastObsStatus();
  }
  if (changes.has('music')) {
    restartMusicPolling();
  }
  if (changes.has('discord')) {
    clearDiscordStatusCache();
  }
  if (changes.has('redis')) {
    reconcileRedis();
    // The inbound consumer binds to the same redisUrl, so a URL change (or a clear)
    // must re-point it too. stop-then-start is idempotent and gate-aware: it becomes a
    // no-op when consumeInbound is off or the URL was cleared.
    stopRedisInbound();
    startRedisInbound();
  }
}

// Auth is fail-closed on anything reachable off-box: an unauthenticated API here
// can ban viewers, drive OBS, rewrite Twitch rewards, and replace credentials, so
// serving it beyond loopback without a token is refused rather than warned about.
if (!config.dashboardToken && !isLoopbackHost(config.host)) {
  console.error(
    `Refusing to start: HOST=${config.host} exposes the API beyond loopback but DASHBOARD_TOKEN is not set.\n` +
    'Set DASHBOARD_TOKEN in .env (any long random string, e.g. `openssl rand -hex 32`), or drop HOST to bind loopback only.',
  );
  process.exit(1);
}

// Guard every /api/* route: operator token = full control, overlay token = the
// read-only allowlist in auth.ts. Unauthenticated only on a loopback-bound server.
app.use('/api', requireDashboardToken);

// The app-token surface. Mounted ONCE for the whole prefix, before any /api/ext route
// is registered: requireDashboardToken deliberately next()s /api/ext/* with zero auth
// and delegates here, so an ext route that is reachable without this guard is
// completely unauthenticated. Guarding the prefix rather than each route makes
// forgetting it impossible for every route added later.
app.use('/api/ext', requireAppToken);

// The URL an OBS browser source should use. Operator-only (the middleware above
// blocks overlay tokens from reaching it), so an overlay can't read it back.
app.get('/api/auth/overlay-token', (_request, response) => {
  response.json({ token: getOverlayToken() });
});

registerCoreRoutes(app, runtimeState);
registerAppConfigRoutes(app, ({ config: nextConfig, changes }) => {
  reconcileServices(changes);
  broadcast('settings:updated', { updatedAt: nextConfig.updatedAt ?? new Date().toISOString() });
}, getAuthenticatedTwitchLogin);
registerTwitchAuthRoutes({
  app,
  state: runtimeState,
  connectEventSub: () => { void connectEventSub(runtimeState); },
  disconnectEventSub: () => disconnectEventSub(runtimeState),
  resolveAccountIdentity: fetchAuthenticatedTwitchUser,
  // Logging in or out moves the derived channel, which is the same blast radius as
  // editing the channel in Settings — so it goes through the same reconcile path.
  // EventSub is left to the caller, which already reconnects it around a login.
  onResolvedChannelChanged: () => {
    runtimeState.clearTwitchChannelState();
    void applyTwitchChannel();
  },
});
registerTwitchApiRoutes(app, runtimeState);
registerViewerRewardRoutes(app, runtimeState);
registerAppRewardRoutes(app, runtimeState);
registerAppsRoutes(app);
registerMediaAssetRoutes(app);
registerActionRoutes(app, getActionExecutor());
registerAutomationTriggerRoutes(app, getTriggerDispatcher());
registerTestValueRoutes(app);
registerTriggerOverrideRoutes(app);
registerCategoryModuleRoutes(app, runtimeState);
registerStreamCategoryRoutes(app);
registerCounterRoutes(app);
registerQuoteRoutes(app);
registerStreamStatusRoutes(app);
registerOverlayPlaceholderRoutes(app);
registerOverlayBarRoutes(app);
registerOverlayAdRoutes(app, runtimeState);
registerHoldingSceneRoutes(app);
registerPinnedCardRoutes(app);
registerChecklistRoutes(app);
registerScreenChatRoutes(app);
registerMediaStopRoutes(app);
registerQueueRoutes(app);
registerWindDownRoutes(app);
registerLlmRoutes(app);
registerDiscordRoutes(app);
registerGoLiveRoutes(app);
registerChattersRoutes(app, runtimeState);
registerViewerRoleRoutes(app, runtimeState);
registerEventSubRoutes(app, runtimeState);
registerDashboardRoutes(app, runtimeState);
registerStaticRoutes(app);

server.listen(config.port, config.host, () => {
  console.log(`Streamer Tools backend listening on http://${config.host}:${config.port}`);
  if (!config.dashboardToken) {
    console.log('Auth is disabled (no DASHBOARD_TOKEN); the server is bound to loopback only.');
  }
  connectTwitchChat(runtimeState);
  void connectObs();
  startRedis();
  // Inbound consumer: gated on config.consumeInbound && appConfig.redisUrl, so this is a
  // true no-op on a box that is not the designated consumer. Never throws (see the boot
  // note in redisInbound.ts) — it runs ahead of music/heartbeat/ads/wind-down/EventSub.
  startRedisInbound();
  startMusicPolling();
  startDashboardHeartbeat(runtimeState);
  startAutomaticAds(runtimeState);
  // windDown.ts cannot import windDownLoop.ts directly — windDownLoop.ts imports
  // twitch/api.ts, which imports windDown.ts, so that would close a cycle between
  // modules that all prepare SQLite statements at import time. Register the real
  // Twitch-title applier here instead, where both modules are already in scope.
  setWindDownTitleApplier(active => applyWindDownTitle(windDownTitlePort(runtimeState), active));
  startWindDownLoop(runtimeState);
  void connectEventSub(runtimeState);

  // automation_runs is both the invocation log and the dedupe table, so it grows
  // with every trigger that fires. Prune on boot and daily thereafter; the window
  // is well clear of the longest cooldown and any EventSub redelivery gap.
  // Guarded: the deletes are boot diagnostics, and an I/O failure on the archive
  // sidecar must not take down a server that is otherwise ready to listen.
  try {
    const pruned = pruneAutomationRuns();
    if (pruned > 0) console.log(`Automation: pruned ${pruned} expired run record(s).`);
    // chat_messages / chat_events older than the cutoff move into the archive
    // database (retention.ts). Beyond the cutoff the dashboard's recent-window
    // consumers stop; full history lives in the archive and /api/chat/search.
    const chatPruned = pruneChatHistory();
    if (chatPruned > 0) console.log(`Chat: archived ${chatPruned} row(s) past the cutoff.`);
  } catch (error) {
    console.error('Startup: could not prune/archived chat records (will retry in 24h):', error);
  }
  setInterval(() => {
    try {
      pruneAutomationRuns();
      pruneChatHistory();
    } catch (error) {
      console.error('Retention: daily prune pass failed:', error);
    }
  }, 24 * 60 * 60 * 1000).unref();
});
