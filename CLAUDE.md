# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Verification

After code changes, run the relevant automated checks. Use `bun run typecheck` and `bun run build` as the baseline, run `bun test` when the affected behavior has test coverage, smoke-test relevant endpoints after backend changes, and perform visible Chromium/CDP validation for frontend behavior. Report any checks that were not run or could not be completed.

For dev servers, confirm the target port is free first (e.g. `lsof -i :PORT`) and stop stale project processes before restarting.

- **Queue state is shared across test files.** `bun test` runs every file in one process against one in-memory DB, and the queues table decides `createAction`'s default queue while the real engine (`getPlaybackEngine()`) holds queued items with real timers. A test file that deletes, renames or pauses queues, or enqueues into the real engine, must put back the three seeded queues and `stopAll()` in an `afterAll`; a file that assumes Actions run at once must make that true in its own `beforeEach` (`redeemOnce.test.ts` empties the queues table). Bun's file order differs between a fresh clone and a long-lived worktree, so verify a full `bun test` in a fresh `git clone` before handoff.
- **Mute headless browsers on mechadiggle.** It is Code's desktop, so Chrome audio goes to his real speakers. Always launch `chrome-headless-shell` with `--mute-audio`. Muted media still plays and `currentTime` still advances, so playback checks are unaffected. Never play test audio any other way (ffplay, paplay).
- The fixture media under `src/server/__fixtures__/media` is placeholder bytes and can't be decoded. For a browser playback check, generate real short files with ffmpeg in scratch (webm/ogg play in headless shell) and point both `STREAMER_TOOLS_MEDIA_ROOT` and a Vite proxy for `/clips` and `/sounds` at the backend. Vite serves `public/`, which a dev worktree doesn't have.

## Workflow

For non-trivial features, write a short plan before implementation. Request confirmation only when the available choices materially change behavior, architecture, security, or scope.

Superpowers skills write specs and plans under `docs/superpowers/`, and committing them is fine — no need to relocate them to `.claude/plans/`.

**"Make it so" means do as much of the work as possible.** When the operator says it, treat it as approval of the discussed plan and carry it through without checking in between steps: plan, implement, test, verify, fix what verification finds, and commit. Make reasonable calls yourself and record the assumptions in the handoff rather than stopping to ask. Stop only for something you cannot do or must not do on your own: credentials or OAuth sign-in, a decision that changes security or scope beyond the plan, or an irreversible outward-facing action (live Twitch moderation, real chat or Discord messages). Pushing to `main` is not one of these; see *Commit and PR guidelines*. "Make it so" does not lift any safety rule in this file. When you hand back, list anything you left undone and why.

**Subagent models.** Pick the cheapest model that can do the subtask reliably, and set it explicitly when spawning:

- **Haiku**: mechanical, well-specified work with easily checked output, such as file and symbol searches, inventorying call sites, summarizing logs or test output, and simple bulk edits that follow an exact pattern.
- **Sonnet**: scoped implementation of a planned task, writing tests, focused reviews of a single module or diff, and research that needs some judgment.
- **Opus**: architecture and design decisions, anything that touches authentication, authorization, secrets, or the overlay event allowlist, data migrations, multi-boundary debugging, and the final review before merge. Use Opus for these even when the main session runs on a cheaper model.

Verify a cheaper model's claims before you rely on them, especially "nothing found" results.

## Code review

When asked to review code, review the code that exists rather than implementing changes unless explicitly requested.

Determine the review mode first:

- **Diff mode** — review the staged diff, working-tree diff, commit, branch, or PR requested by the user. If changes are staged, inspect `git diff --cached`.
- **Codebase mode** — audit the requested repository, module, or directory by architectural blast radius rather than crawling every file equally.

Before reviewing a diff:

- Identify the intended behavior and conceptual scope.
- Set aside generated files, lockfiles, and formatting-only churn.
- Request a split when unrelated concerns make the change unsafe to reason about.
- Trace changed contracts through their producers and consumers. Do not limit review to changed lines when correctness depends on nearby code.
- Verify architectural claims against the current repository; do not assume this document is current.

Review in this order:

1. Correctness and data integrity
2. Security, authentication, authorization, and secret handling
3. Client/server and persistence boundaries
4. Failure behavior and operability
5. Maintainability and readability
6. Performance
7. Style

Every finding must identify a concrete failure mode and cite a file and location. Distinguish observed defects from inferred risks and preferences. Do not report speculative issues as defects.

Use exactly one severity per comment:

- **Blocking** — merge risks data integrity, security, or a durable contract.
- **Should fix** — a demonstrated defect or meaningful architectural erosion.
- **Suggestion** — an optional improvement or preference.
- **Question** — intent cannot be established from available evidence.

Cap suggestions at approximately five. Prioritize material findings over volume. If no material defects are found, say so directly rather than inventing comments.

For substantial changes, ask:

- What invariant or user-visible behavior is being protected?
- What happens on duplicate delivery, repeated rendering, or retry?
- What happens when the operation fails halfway through?
- What happens under concurrent execution?
- Are existing SQLite data and stored configuration still readable?
- Are REST and WebSocket payload changes compatible with every producer and consumer?
- Can stale asynchronous work overwrite newer state?
- Is authentication and authorization enforced at the backend boundary?
- Could secrets, tokens, chat content, or moderated content be exposed?
- How will a production failure be detected?
- Is the complexity proportional to the requirement?

For a diff review, use this output:

1. A verdict: Approve, Approve with changes, Request changes, Request split, or Unable to determine, followed by one sentence explaining why.
2. Findings grouped by severity, highest first.
3. A verification note stating what was and was not inspected or executed.
4. The one or two most important unanswered questions, when applicable.

For a codebase review, replace the verdict with a concise health summary, report systemic patterns with representative locations and rough instance counts, and order remediation by blast radius.

A review request does not authorize editing, committing, or pushing. If the user asks to fix findings, target the reported defects directly and validate the specific failure paths.

## Preferences

Prefer the simplest approach that preserves the required security and runtime behavior. Do not bypass established OAuth, authorization, secret-storage, or runtime-configuration boundaries merely to reduce implementation size. Ask before introducing materially heavier infrastructure that is not required by the existing architecture.

## Editing

Preserve file encoding and Unicode characters when editing. Inspect the resulting diff for unintended substitutions or normalization changes.

## Stack

Bun-powered Vite + React + TypeScript SPA with an Express/Bun backend. Validation is via typecheck, the `bun test` suite (`*.test.ts` colocated with source), and build.

A C#/.NET + Vue rewrite was attempted and abandoned on 2026-07-19. It is archived in the git tag `archive/csharp-vue-rewrite`; this stack is the only one that ships.

## Commands

```sh
bun install
bun run dev          # backend on :4317, Vite on :5173
bun run typecheck    # tsc --noEmit
bun test             # bun test suite (*.test.ts); uses an in-memory DB under NODE_ENV=test
bun run build        # typecheck + Vite production build → dist/
```

Set `STREAMER_TOOLS_DB=/path/to/scratch.sqlite` to point the backend at a throwaway database — useful for exercising the app end-to-end without touching the operator's `data/streamer-tools.sqlite`.

Smoke-test backend endpoints after backend changes:
```sh
curl http://localhost:4317/api/health
curl http://localhost:4317/api/chat/recent
curl http://localhost:4317/api/music/current
```

## Architecture

The following is a navigation aid, not a substitute for inspecting the current repository. Verify paths, ownership, contracts, and runtime behavior before relying on these descriptions during review.

**Modular backend** — `src/server/index.ts` wires the Express HTTP routes and startup sequence. Backend modules own narrower responsibilities: `config.ts` for boot/infra-only env values (`PORT`, `HOST`, `DASHBOARD_TOKEN`, OAuth redirect URIs), `appConfig.ts` for the database-backed runtime config (Twitch/OBS/Discord credentials, the Tengwar/Kokoro speech-engine URLs and Tengwar's optional key, channel, OBS scene prefix, music + sound volume) edited from Settings, `db.ts` for SQLite setup, `realtime.ts` for `/socket` broadcasts, `chat.ts` for Twitch chat ingestion and moderation persistence, `emotes.ts` for BTTV/7TV emote aggregation, `obs.ts` for OBS WebSocket calls and stats, `music.ts` for playerctl/manual now-playing state, `sounds.ts` for sound playback broadcasts, and `http.ts` for route helpers.

**Modular frontend** — `src/client/main.tsx` is a thin router (pathname-based, no router library): `/overlay` → `OverlayPage`, `/tablet` → `TabletPage`, default → `DashboardPage`. Source layout:

```
src/
  client/
    attention.ts        # useAttention: the "Needs you" queue (thank-worthy events, mentions, first-ever messages, tagged chat, AutoMod holds), ack set, chime, chat-line settings
    attentionRows.ts    # "Needs you" rows: kind → actions map, labels/context/tone, chat-line templates, runAttentionAction
    auth.ts             # dashboard token capture/storage, withToken(), rejection signalling
    automod.tsx         # useAutomodQueue hook + AutomodPanel + AutomodQuickActions
    breakPlan.ts        # the tablet's break: countdown → BRB scene → pause Media/ad, remembered choices, Media resumed when BRB ends (only if the break paused it)
    chat.tsx            # useChat hook + ChatPanel component
    chatFeed.ts         # useChatFeed hook: chat tail, viewer/chatter presence, older-page loading
    chatText.ts         # isMentionOf + URL link tokenizing for chat text
    checklists.ts       # useChecklistControls (operator state + writes), progress/show-face helpers
    checklistOverlay.tsx # checklistOverlayView (open-first, "+N more") + ChecklistCard for /overlay/checklist
    clips.tsx           # useMediaQueue hook + ClipStage (redeem clip/sound playback)
    dashboardLayout.ts  # pickDashboardLayout (three-column from 1600px / two-column / classic), classic-switch storage, useViewportWidth
    errors.ts           # errorMessage(caught, fallback) — shared catch-to-string helper
    eventKinds.ts       # event-kind verb/chip/tone presentation + attention kind set
    holdingDisclosure.ts # holdingAct (scene label → starting/brb/ending), the Scenes & holding open/close reducer, holdingSummary
    liveValue.ts        # useLiveValue: REST-seeded value replaced by a single WebSocket event
    mediaPause.ts       # useMediaPause (the Media queue's paused flag, from the page's one usePlaybackQueues) + MEDIA_PAUSE_LABEL / MEDIA_RESUME_LABEL ("Pause Media queue" / "Resume Media queue")
    music.tsx           # useMusic hook + MusicPanel + MusicControls
    overlayPlaceholders.tsx # useOverlayPlaceholders hook + OverlayPlaceholder outline
    overlayText.tsx     # overlay text queue helpers + useOverlayTextQueue + OverlayTextStage
    preShowChecks.ts    # preShowChecks: the offline "ready to go live" list (OBS, Twitch, title/category, Discord, checklist) + fixes
    queue.ts            # enqueueUnique / advanceHead: dedup-append/pop primitives for overlay queues
    quickActionFace.ts  # quickActionFace (state line under a quick action: counter, ready, held (waits in the paused Media queue), last run, "<module> only") + triggerActionFacts
    quickActions.tsx    # useQuickActions hook (triggers + modules + Actions + counters) + TabletQuickActions
    rightTab.ts         # the dashboard's tabbed panel (Viewers/Activity/…): tab ids + localStorage persistence
    scenes.ts           # switchableScenes / sceneLabel (OBS scene prefix filtering + ordering)
    shoutouts.tsx       # useSessionShoutouts hook + ShoutoutTicker (overlay)
    sounds.ts           # useSoundEvents hook + preloaded quack sources + playTone/playAttentionChime
    storage.ts          # loadStoredJson / saveStoredJson (localStorage that never throws)
    streamStatus.ts     # useStreamStatus hook (REST seed + status:updated)
    suggestions.ts      # useDebouncedSuggestions type-ahead + formatBoxArtUrl
    tabletBreak.tsx     # the tablet's break sheet (3/5/10 min, pause Media queue, 3m ad) and break card; logic in breakPlan.ts
    tabletChat.tsx      # TabletChatPanel (tablet-chrome chat surface)
    timeoutDuration.ts  # timeout preset minutes, label/seconds conversion for moderation UI
    tts.ts              # useTtsEvents hook (plays TTS audio from WebSocket)
    viewerPopout.ts      # openViewerPopout(login): opens a viewer's Spotlight in its own window
    viewerRoster.ts      # Person type + mergeRoster: stored roster merged with live Twitch VIP/mod/presence
    windDown.ts         # useWindDown (operator) / useWindDownOverlay (browser source)
    windDownCountdown.ts # relative countdown formatting for the overlay
    realtime.ts         # shared WebSocket singleton + useSocket hook
    routing.ts          # dashboardRouteFromPath / pathForDashboardRoute / overlayFromPath
    main.tsx            # thin path-based router → page components
    services/
      dashboard.ts      # dashboard data service backed by REST endpoints
    ui/
      armedPress.ts     # useArmedPress (press twice, double-click-proof) / useHoldPress (hold to confirm) / createOncePress
      authGate.tsx      # AuthGate: token-rejection screen in front of operator pages
      dashboardStage.tsx # DashboardStage (places chat/controls/attention/tabs per layout) + ClassicLayoutToggle
      icons.tsx         # Icon component
      outwardAction.tsx # createOutwardAction/useOutwardAction (sent / on cooldown / failed in place) + ShoutoutButton
      settingsLink.tsx  # <SettingsLink section>: "Settings → X" links built from SETTINGS_SECTIONS (settingsLink())
      shell.tsx         # NavBar + StatBar (classic layout only), Brand/NavLinks/NavTools, Panel, PopWindow, useDrag
      statBarModel.ts   # useStatBarModel: clock, uptime ticker, ad countdown, health, armed 3m-ads press (both top bars)
      statBarText.ts    # stat-bar wording: gauges, RUN_AD_LABEL / NEXT_AD_LABEL / AD_RUNNING (one name for ads)
      statusBar.tsx     # StatusBar: the one-row 64px header (brand, nav, readings, nav tools, End Stream zone)
      tweaks.tsx        # useTweaks (localStorage) + TweakSection/Radio/Toggle/Color controls
      notifications.tsx # ToastProvider + toast system
      serviceStatus.tsx # ServiceStatusToasts (settings:updated WebSocket events)
      panels/           # former single-file panels.tsx, split by component; index.ts re-exports
                         # the same surface so existing `from '../ui/panels'` imports are unchanged
        AttentionPanel.tsx  # "Needs you" queue: rows with inline actions, settings button (panel head), dismiss all
        badges.ts           # ROLE_BADGE glyphs + badgesFor(viewer) role-badge lookup
        ChattersPanel.tsx   # Twitch presence list merged with just-chatted senders
        ChecklistPanel.tsx  # active checklist: switch list, on-stream switch, tick, quick add (lives in Live controls)
        Chat.tsx            # ChatMessageRow/Chat/ChatInput + inline per-row timeout/ban actions
        context.ts          # PanelCtx/ModuleEntry types + session-boundary math
        ControlsPanel.tsx   # Live controls column: pre-show checks (offline), scenes, quick actions, sounds, checklist,
                            # Scenes & holding disclosure (countdowns, next stream, pinned card), wind-down + Pause/Resume Media queue
        EventFeed.tsx       # stream-event list with kind filter popover and session divider
        eventPresentation.ts # event icon/label/tone maps + hidden-kind filter persistence
        modules.tsx         # MODULES registry: module id -> {title, dot, count, render}
        PreShowChecks.tsx   # the pre-show section: reads stream info / go-live settings / Discord status, renders checks + fixes
        QuickActionsGrid.tsx # Live controls' quick actions (QuickActionButton shows quickActionFace)
        ShoutoutsPanel.tsx  # session shoutout list + inline Shout out per row + copy-names-to-clipboard
        SoundsRow.tsx       # Live controls' sounds: first 8, "more…" for the rest (visibleSounds)
        Spotlight.tsx       # one viewer's profile/roles/actions pane, backs the viewer modals
        viewerModals.tsx    # ViewerProfileModal + ViewerActionModal (profile-edit, whisper/timeout/ban)
        index.ts            # barrel re-exporting the directory's public surface
    pages/
      Dashboard.tsx         # dashboard page: status bar, three-column cockpit from 1600px, classic-layout switch, popout windows
      SettingsPage.tsx      # ConnectionsSettingsPage — Twitch sign-in + the Connections section
      StreamCategoriesPage.tsx # saved stream categories and their tags
      ViewerRewardsPage.tsx # Twitch viewer rewards management
      ViewersPage.tsx       # viewer roster (all/live/VIPs/mods) + ViewerOrb/RoleBadges
      ViewerDetailPage.tsx  # ViewerDetailPane: one viewer's details, messages, role actions
      ViewerWindow.tsx      # popout viewer info window
      StreamInfoModal.tsx   # go-live stream info editor
      Overlay.tsx           # browser-source overlays (transparent): combined frame plus
                            # per-widget routes
                            # /overlay/{chat,nowplaying,sounds,shoutouts,clips,status,text,checklist}
      Tablet.tsx            # surface stream-deck controls
      settings/
        SettingsShell.tsx     # settings shell: grouped rail with search (/), counts, dots; body by id
        sections.ts           # section/group registry (Stream, Automation, Media & voice, Channel), search
        Workbench.tsx         # settings workbench: full-height list + editor whose action bar never scrolls
        workbenchLogic.ts     # React-free: list filter/grouping, unsaved-change count, action-bar state
        railFacts.ts          # rail counts + attention dots from the list endpoints (only states Narya knows)
        settingsNav.tsx       # cross-section links (openIn / goTo) + the rail refresh, via context
        shared.tsx            # SettingsHeader / SettingsRow layout primitives
        ConnectionsSection.tsx # credentials + channel form (Twitch/OBS/Discord)
        ContentSection.tsx    # Media: assets, sound buttons, clip buttons as three lists on one workbench
        MediaAssetPicker.tsx  # play_media step asset picker: chips + capped search drop-down (assetPickerLogic.ts)
        GoLiveSection.tsx     # go-live settings (Discord guild/channel, OBS)
        WindDownSection.tsx   # lead-time/title-suffix/overlay wind-down settings form
        LlmSection.tsx        # LLM provider settings + connection test
        LlmStepFields.tsx     # llm_response Action-step editor (prompt mode, examples, tag gates)
        TtsSection.tsx        # Speech: engine picker (Tengwar/Kokoro), engine URL + status, grouped voices, speed, test speak
        ttsVoices.ts          # groupVoices / voiceOptionLabel: the voice picker's optgroups (Kokoro by language · gender)
        ttsVoiceCopy.ts       # empty-voice-list copy, in the same "Speech engine connected/offline" words as the alert
        QuotesPage.tsx        # quote book editor (add/edit/remove, keyword + counter)
        CountersPage.tsx      # operator-defined counter CRUD editor
        AppsPage.tsx          # registered external-app CRUD, token mint/revoke, declared events
        ActionsPage.tsx       # Action editor (ordered steps)
        ActionStepsPreview.tsx # a trigger's linked action, read-only, steps tagged from STEP_TEST_BEHAVIOR
        AutomationPage.tsx    # automation trigger editor
        ModulesPage.tsx       # category module editor
        automation.ts         # React-free step/trigger limits, validation, run-result formatting
        TestRunView.tsx       # Test values form + test-run result step list
    styles/
      tokens.css        # design tokens (colors, type, spacing, motion)
      panel.css         # cockpit layout + component styles
    styles.css          # overlay/tablet styles
  server/
    index.ts            # Express routes and server startup
    appConfig.ts        # database-backed runtime config store (GET/PUT /api/config)
    auth.ts             # dashboard/overlay token roles, OVERLAY_EVENTS allowlist, route guards
    automaticAds.ts     # ad-schedule loop + the pure evaluateAdSchedule decision
    automod.ts          # AutoMod held-message queue (record/resolve/sweep)
    chat.ts             # Twitch chat via @twurple/chat (anonymous), persistence, moderation events
    actions.ts          # Action repository + routes (reusable multi-step actions)
    actionExecutor.ts   # runs an Action's steps; media resolution is an injected port
    actionTemplates.ts  # {actor} {input} {arg1} {rest} … template renderer
    commandList.ts      # {commands}: which viewer !commands the invoking viewer can fire (availableCommands, createCommandsResolver)
    automation.ts       # composition root: executor + trigger dispatcher
    automationTriggers.ts # trigger repository, routes, seeded slash commands
    testValues.ts       # Settings test-value overrides (automation_test_values) repo + routes
    categoryModules.ts  # category modules + the reward-group switch coordinator
    clips.ts            # clip buttons over the shared labeled-button repo
    rewardMedia.ts      # the media:play broadcast (reward bindings are Actions now)
    labeledButtons.ts   # createLabeledButtonRepo: shared (id, label, filename) CRUD + trigger
    legacyMigration.ts  # one-shot conversions into the automation schema (runOnce)
    mediaAssets.ts      # configured media catalog (media_assets)
    mediaStop.ts        # the media:stop broadcast ("stop all"): sound and clip overlays stop what is playing
    playbackQueue.ts    # the queue engine: FIFO per queue, queues side by side, one video on screen, pause holds, timeout fallback
    queues.ts           # queues table (Alerts/Media/TTS seeded once), /api/queues operator REST, the overlay ack, getPlaybackEngine()
    triggerDispatcher.ts # matching, cooldowns, dedup, bot-loop prevention
    triggerConditions.ts # evaluateConditions: TriggerCondition predicate evaluation, fail-closed
    triggerOverrides.ts # per-(trigger, login) Action substitution repo + routes
    chatters.ts         # Helix presence poll + lazy identity backfill
    viewerIdentity.ts   # chatters presence/profile writes, ignore list, flush
    config.ts           # boot/infra-only env config (PORT, OAuth URIs)
    db.ts               # SQLite connection and schema migrations
    discord.ts          # Discord status integration
    emotes.ts           # BTTV/7TV emote fetching and cache
    eventsub.ts         # Twitch EventSub WebSocket
    goLive.ts           # go-live stream info updates
    http.ts             # HTTP route errors, helpers, and the handle() route wrapper
    llm.ts              # LLM (AI) routes
    llmContext.ts       # llm_response step context: per-viewer interaction history + recent chat
    llmPrompt.ts        # llm_response prompt/reply plumbing: request build, reply parse/format
    media.ts            # scans public/clips + public/sounds; validates binding srcs
    music.ts            # playerctl/manual now-playing state
    numeric.ts          # clamp / clampFinite arithmetic helpers
    obs.ts              # OBS WebSocket integration and dashboard stats
    overlayPlaceholders.ts # in-memory overlay bounds flag + routes
    redis.ts            # ioredis connection lifecycle, stream-key prefix resolution, client factories
    redisInbound.ts     # inbound consumer: per-app XREADGROUP loop -> redis_event trigger dispatch
    eventBus.ts         # outbound Redis event publisher (redeem/twitch_event/module_switch)
    apps.ts             # registered external-app repo + routes: CRUD, declared events, token mint/revoke
    appRewards.ts       # /api/ext/ app-facing reward surface, source-scoped by reward_provenance
    appEventCatalog.ts  # auto-learned advisory key->type map per declared app event
    realtime.ts         # Express app, HTTP server, WebSocket broadcasts
    quotes.ts           # quote book: repo, number allocation, lookup, routes
    counters.ts         # operator-defined counters: repo, validation, {counter:*} template scan
    routes.ts           # core REST route registrations
    retention.ts        # 90-day move of chat_messages/chat_events into data/streamer-tools.archive.sqlite + FTS search
    runtime.ts          # RuntimeState (Twitch auth token cache)
    rewardProvenance.ts # reward_id -> owning source; the per-app/operator reward isolation primitive
    screenChat.ts       # on-screen chat clear watermark (screen_chat_clear) + routes; hides, never moderates
    sounds.ts           # sound buttons + playback events (labeled-button repo)
    static.ts           # serves dist/ for production
    streamCategories.ts # saved stream categories, their tags, and routes
    streamSession.ts    # stream session tracking
    streamStatus.ts     # persisted stream status line + routes
    tags.ts             # tag normalization, tag history, suggestion merging
    tts.ts              # speech engines (Tengwar, Kokoro) behind one adapter (status/voices/synthesize), TTS settings, stale-voice fallback
    windDown.ts         # wind-down settings + state store, routes, title re-base
    windDownLoop.ts     # wind-down tick loop + Twitch title application
    windDownSchedule.ts # the pure evaluateWindDown decision
    windDownTitle.ts    # title composition + the 140-char truncation rule
    twitchIdentity.ts   # which Twitch account the stored OAuth tokens belong to
    viewerRewards.ts    # Twitch channel point reward management
    viewers.ts          # VIP/moderator roster and grant/revoke routes
    twitch/
      auth.ts           # Twitch OAuth flow
      api.ts            # Twitch API calls (stream info, ads, automod, etc.) + twitchFetch
    types/
    dashboard/
      status.ts         # dashboard heartbeat and status aggregation
    testSetup.ts        # bun test preload: forces in-memory DB path + fixture media root
  shared/
    api.ts              # client/server API and WebSocket payload contracts
    constants.ts        # shared timing constants
    roles.ts            # Twitch role inference from badges
    testRun.ts          # test-run step classification (STEP_TEST_BEHAVIOR) + placeholder context
    time.ts             # formatAgo relative-time formatting
    kokoroVoices.ts     # Kokoro voice id prefix -> "US · female" group, language id, sort rank, readable label
```

**Service boundary** — `src/client/services/dashboard.ts` is the dashboard's REST data boundary. Components and hooks import shared domain contracts from `src/shared/api.ts` and dashboard data from the service layer instead of calling `fetch` directly.

**Real-time data flow** — the backend broadcasts WebSocket events (`chat:message`, `chat:moderated`, `music:updated`, `sound:play`, `overlay:text`, `category-modules:updated`, and the operator-only `queues:updated`). The frontend's `useSocket` hook subscribes per event name and merges updates into local state seeded by initial REST fetches. `OVERLAY_EVENTS` in `auth.ts` is the allowlist of events an unauthenticated overlay browser source may receive — a new overlay event must be added there or it never arrives, and anything carrying operator configuration must stay off it.

**Automation platform** — three layers, deliberately separable, contracts in `src/shared/api.ts`:

- `media_assets` (`mediaAssets.ts`) — the configured catalog. Rewards, Actions, and commands reference **asset IDs**; raw filesystem entries appear only in the Content settings picker. `resolveMediaAssetForPlayback()` is the single choke point that stops a disabled, missing, or unconfigured asset from reaching an overlay.
- `actions` + `action_steps` (`actions.ts`, `actionExecutor.ts`) — named, reusable, ordered steps. **`delayMs` is relative to the start of the invocation, not the previous step**, so steps sharing a delay start together rather than queueing behind each other's playback. A failing step never aborts the others; the run rolls up to `succeeded`/`partial`/`failed`/`skipped`, and a `skipped` run broadcasts nothing. Pending delays are never replayed after a restart.
- `automation_triggers` (`automationTriggers.ts`, `triggerDispatcher.ts`) — typed sources: reward, Twitch event, chat phrase, viewer `!command`, dashboard `/command`, manual, module lifecycle. A trigger with no `moduleId` is global; a module-scoped one fires only while its module is active. Deduplication keys off the source event ID in `automation_runs` (partial unique index) so a redelivery cannot fire an Action twice.
- `trigger_overrides` (`triggerOverrides.ts`) — per-viewer Action substitution: `(trigger, login) → alternate Action`, resolved inside the dispatcher's `invoke()` after the gates and before the run. The base trigger still matches once, claims one dedupe key, and owns the cooldowns, so a double alert is structurally impossible. A `skipped` override run falls back to the base Action under the same run row (safe because a skipped run broadcasts nothing); `partial`/`failed` do not fall back. Anonymous events (no login) and flushed viewers never match; `flushViewer` deletes a viewer's overrides and reports the count.

- **Playback queues** (`playbackQueue.ts` engine, `queues.ts` table/REST, `queueParts.ts` acks) — an Action with a `queueId` does not run at once: `runAction` resolves its live steps (picks the asset, renders a queue-time preview of the text) and puts the **whole run in the queue as ONE item**, so a sub alert's banner and sound play together and the next alert waits for both. Steps keep their `delayMs` from the item's start. **Every template renders when the item plays, not when it is queued**: show_text/tts_speak render again at play time, so a banner after an `adjust_counter` shows the new value and agrees with its own chat line, even behind a paused queue (`queuedActions.test.ts`, "templates render when the item plays"). Only the asset pick and the video flag are queue-time (the engine needs them for the video slot and the timeout); `PlaybackItem.preview` is the queue-time text, for the queue panel only. The run result comes back at once with `queued: { queueId, queueName, itemId }` and steps marked `succeeded` (= queued); a run where nothing can play is `skipped` and never queued, which is what keeps the per-viewer override fallback working. Each overlay output carries `queueItemId` = a **part id** (`<itemId>-p<n>`); the item ends when every part is acked via `POST /api/overlay/queue-finished` and every step has been dispatched, or on the engine timeout (longest part: banner time, clip play limit, a TTS estimate of ~150 wpm + 3 s, or 60 s for media of unknown length). A part that never reached an overlay (TTS off, text that rendered empty at play time) is settled server-side. `queueId` null = runs immediately, as before. Settings Test runs, the tablet sound/clip pads and Stop all never go through a queue. `!tts` from chat goes through the TTS queue (`queuedSpeech.ts`). New Actions default their queue by steps (`defaultQueueIdForAction`: quickDisable → Media, show_text → Alerts, play_media → Media, tts_speak → TTS, else none); an update without `queueId` keeps the current one.

`automation.ts` is the composition root — `eventsub.ts` and `chat.ts` both need the executor and dispatcher, and neither can import `index.ts` (where `RuntimeState` is built) without a cycle.

**Redis / external-apps subsystem** — registered third-party apps (`apps.ts`) exchange events with Narya over Redis Streams, outbound and inbound, entirely optional: every publish and the inbound consumer are true no-ops when `app_config.redisUrl` is unset (`eventBus.ts`, `redisInbound.ts`). Outbound, `eventBus.ts` fire-and-forgets `redeem`/`twitch_event`/`module_switch` envelopes onto `narya:<prefix>:events`; inbound, each app XADDs to its own `narya:<prefix>:inbound:<appId>`, and `redisInbound.ts` consumes those streams as a `narya-inbound` consumer group, turning each entry into a `redis_event` trigger fire through the dispatcher. **Stream keys are dev/prod-isolated by a single prefix resolver** — `streamPrefix()` in `redis.ts` picks `STREAMER_TOOLS_REDIS_PREFIX`, else `NODE_ENV`, else `'prod'` — so the outbound `:events` stream and every inbound `:inbound:<appId>` stream derive from the same function and can never drift apart, and a dev box sharing a `redisUrl` with production cannot cross-deliver. **The inbound consumer is additionally gated by `STREAMER_TOOLS_CONSUME_INBOUND=1`** (`config.ts`), so a dev box never joins the operator's live consumer group by accident even with a shared `redisUrl`. Delivery is **at-least-once with per-entry dedup and poison-message isolation**: `handleEntry` always XACKs after dispatch (or after a caught error) so one malformed entry never stalls the stream, `XAUTOCLAIM` reclaims entries orphaned by a crash between dispatch and XACK, and the dispatcher's `automation_runs` dedup key — namespaced per-app as `${appId}:${envelope.id ?? streamEntryId}` — makes the inevitable XAUTOCLAIM replay a no-op rather than a double-fire. Inbound payloads cross a trust boundary and are bounded (serialized `data` size, field count) and only dispatched through the dispatcher's `REDIS_SAFE_STEP_TYPES` subset, never the full step surface. **Twitch's own reward `canManage` is true for every Narya-minted reward regardless of which app asked** — `reward_provenance.source` (enforced via `rewardProvenance.ts`'s `ownsReward`) is the *only* boundary that keeps one registered app from reading or managing another app's (or the operator's) rewards through `/api/ext/*`. `appEventCatalog.ts`'s per-event data-key catalog is purely advisory (autocomplete/condition-picker hints only) and is capped separately from the per-payload bounds so an app whose keys embed ids or timestamps can't grow the catalog forever.

**Clearing chat on screen is a watermark, not moderation.** `/clear` (the seeded dashboard slash command, Action step `clear_overlay_chat`) writes one row to `screen_chat_clear` (`cleared_at`) through `screenChat.ts` and broadcasts `overlay:chat-cleared { clearedAt }`. Nothing is deleted or marked deleted: `GET /api/chat/recent` returns only messages after both the session start and `cleared_at`, and `useChat` (which backs every on-stream chat surface: `/overlay`, `/overlay/chat`, the holding scenes and `/overlay/chatting`) filters at render time. The dashboard and tablet Chat panels keep every row and show a "Screen chat cleared" divider. `GET /api/overlay/chat-cleared` is on `OVERLAY_PATHS` so a source can seed itself; the POST is operator-only. **Never route an on-screen clear through `handleChatClear`** (`chat.ts`): that is the handler for a real Twitch CLEARCHAT, and it marks every message deleted and clears the pinned question. Clearing Twitch chat for everyone is the separate, opt-in step `twitch_clear_chat` (Helix DELETE /moderation/chat, scope `moderator:manage:chat_messages`), and the seeded `/clear` must stay hide-only. There is no undo: running `/clear` again moves the watermark forward.

**Settings "Test" runs are dry runs outside the overlays.** The Triggers and Actions Test buttons send `{ test: true }`. The server then builds a placeholder context for the trigger's kind (`buildTestContext` in `src/shared/testRun.ts`; the operator's overrides live in `automation_test_values`, `testValues.ts`) and ignores any context the client sent. Only the steps `STEP_TEST_BEHAVIOR` marks `live` run for real: `show_text`, `play_media` and `tts_speak`, whose whole effect is transient overlay output. Every other step is skipped with a `Skipped in test: would …` detail and never reaches Twitch, OBS, Discord, chat, an LLM or stored state, even when it looks visual (`clear_overlay_chat` persists a watermark that blanks the live chat overlay; `set_pinned_topic` replaces the card on stream). A test writes no `automation_runs` row, so it cannot put the real trigger on cooldown. **Every new step type must be classified in `STEP_TEST_BEHAVIOR`.** It is a `Record`, so the typecheck fails until it is, and `src/server/testRun.test.ts` checks it against both step-type lists. Default to `dry_run` unless the step's only effect is overlay output. Quick actions call the same run route without the flag and still run for real.

**List/editor settings pages are workbenches.** Triggers, Actions, Modules and Media set `workbench: true` in `sections.ts`, which drops the canvas scroll; the page renders `Workbench` (Workbench.tsx): a full-height list with its own scroll and an editor whose body scrolls and whose `EditorActionBar` sits outside that scroller, so Save is always on screen. Delete is the bar's far-left button; Save submits the editor `<form>` by id. Whether Save and Discard take a press comes from `actionBarState` (workbenchLogic.ts). An empty list renders `WorkbenchEmpty` instead of a list and an editor. The trigger editor's step tags come straight from `STEP_TEST_BEHAVIOR` via `stepTestTag`, so a newly classified step needs nothing else.

**Speech has two engines behind one adapter.** `tts_settings.engine` (`tengwar` default, `kokoro`) picks which one `speakText` — and so `!tts`, the `tts_speak` step and the Settings test — reaches; nothing outside `tts.ts` knows which runs. Each engine keeps its own voice column (`voice_profile_id` for Tengwar, `kokoro_voice` for Kokoro), so switching engines loses neither, and an update that omits the engine fields keeps them. Kokoro (Kokoro-FastAPI, default `http://127.0.0.1:8880`, no API key) is called at `POST /v1/audio/speech` with `stream: false` so it returns one whole WAV. **A stored Kokoro voice the container no longer lists never 400s a redemption**: synthesis checks it against the live voice list (cached 5 min per URL) and speaks with `af_heart`, else the container's `default_voice`, else its first voice; `GET /api/tts/status` reports `voiceFallback` so Settings can say so, and the stored id is not rewritten. An unreadable list sends the stored voice as-is. `tts:speak.mimeType` is the engine's `Content-Type` (WAV when absent or generic; a JSON/text 200 is a 502), never a hard-coded `audio/wav`.

**Slash commands are server-owned.** Anything the operator types starting with `/` goes to `POST /api/automation/slash` and is executed or **rejected there**. It is never forwarded to Twitch. The client must not parse them: the parser this replaced fell through to `sendChatMessage` on an unknown command, so a typo was published to chat.

**Irreversible one-tap actions go through `ui/armedPress.ts`, never a hand-rolled arm.** `useArmedPress` (chat-row Ban on dashboard and tablet, stat-bar 3m ads) ignores a confirming press under 600 ms after arming or with `event.detail > 1`, so a desktop double-click only arms; the arm lapses after 4 s and on blur. Anything that ends the stream uses `useHoldPress` instead: it fires only after a 1.5 s hold (pointer or Space/Enter) and releasing early cancels, so no click sequence can fire it. The old inline `if (!armed) { setArmed(true); return; }` pattern is what let one double-click ban a chatter and end the stream. End Stream / Go Live live alone in the status bar's End Stream zone (`.stat-endzone` in the classic stat bar), away from Info and the ad button.

**Dashboard layouts share one element tree.** `DashboardStage` renders chat, then one wrapper holding controls, Needs you and the tabbed panel, in every layout; only class names change and CSS grid places the panels (`.stage-rest` in three columns). Keep it that way: rendering a different tree per layout remounts the panels when the window crosses 1600px, which throws away a typed pinned-topic draft. The classic layout (old nav row + stat bar) is temporary — remove it after 2027-01 (`// TEMPORARY` marker in `Dashboard.tsx`; `NavBar`, `StatBar`, the `.navbar`/`.statbar` CSS, `ClassicLayoutToggle` and `dashboardLayout.ts`'s classic storage go with it).

**The "Needs you" queue acts inline, and only through existing calls.** The Attention panel ("Needs you" in copy only) lists thank-worthy events, chat that @mentions the channel, first-ever messages, tagged chat and pending AutoMod holds (`projectAttentionItems`). Each row's buttons call what the rest of the dashboard already calls: `sendViewerShoutout`, `sendChatMessage(…, 'user')`, `pinChatMessage`, and the AutoMod queue's `allow`/`deny`. Outward buttons go through `createOutwardAction` (once-press guard: a double-click sends once; in-flight and sent presses are ignored) and say how it went in place; a 429 from Twitch reads as "on cooldown" via `ApiError.status`. Shout out and Thank act only on the login Twitch sent (`actionLogin`), never one guessed from a display name, so an anonymous gift or cheer has no Shout out. AutoMod rows have no ✓ and Dismiss all skips them: only Allow or Deny clears a hold. The Thank/Welcome templates live in the attention settings (localStorage), and a rendered line starting with "/" is refused, so a template can never send a slash command.

**Live controls are act-aware, and say only what Narya knows.** The dashboard's controls column (ControlsPanel) folds the Starting/BRB countdowns, the next-stream line and the pinned card into one "Scenes & holding" disclosure that opens by itself while the OBS program scene is a holding act and is closed otherwise; a manual open/close lasts until the scene changes. There is no scene → act setting: `holdingAct` reads the scene's button label (`brb`/`be right back`/`break`, `start(ing)`/`intro`, `end(ing)`/`outro`), so a scene named differently just never auto-opens it. Closed is `hidden`, not unmounted, so drafts keep their unsaved-edit guard. Quick actions show a state line from `quickActionFace`, never a cooldown: manual runs bypass cooldowns (`enforceGates: false`). The pre-show checks (offline only) are derived by the pure `preShowChecks`; a source that could not be read is "unknown", never "failed". The tablet's BRB button opens a break sheet (`breakPlan.ts`): it sets the countdown, switches to BRB, and only then pauses the Media queue and runs the ad, so a failed switch leaves the stream as it was; the Media queue is resumed when the program scene leaves BRB, and only if the break paused it. "Stop all" is the `media:stop` broadcast (on `OVERLAY_EVENTS`), which the sound and clip overlays obey.

**Playback queues are inspectable, operator-only.** Every queue item carries display detail the engine never acts on (`PlaybackItem.preview/plays/action/trigger/viewer/expectedMs`), and each queue keeps its last 50 finished items in memory (`history`, newest first) with how they left: `played` (acked), `timed_out`, `skipped`, `removed`, `cleared`, `stopped` (Stop all) or `failed` (a run that threw or rejected, or a step that failed when the item played, reported through `ActionQueuePort.reportError`; an item that then ends on its own is `failed`, a skip keeps `skipped` and shows the error). All of it rides only on `GET /api/queues` and `queues:updated`, which are not on `OVERLAY_EVENTS`; no overlay payload gains a field (`queuedActions.test.ts` checks). The text in `preview`/`plays` is the queue-time render; the overlay gets the play-time render, and the UI says so. The dashboard's Queues tab and the tablet's Queues card are one component (`ui/panels/QueuesPanel.tsx`, logic in `playbackQueues.ts`); its controls go through `createInFlightGuard`, so a double-click's second click (`detail > 1`) and a repeat while in flight never send. On the tablet (`variant="tablet"`) it is a 55 px strip of 44 px chips at the top of the right column (`queueChip`), and an opened queue is a `.qp-sheet` absolutely positioned in `.tb-right` (top `--tb-queues-h`, stopping `--tb-queue-keep` above the bottom): keep it out of the flow, because chat's height is what the tablet is for (with Needs you at its cap chat keeps 245 px of messages at 1368×912). `ackProblem` is the "3 of the last 5 timed out — is the Text source loaded in OBS?" line: it looks only at items that ended on their own (played/timed_out). Settings → Queues (`QueuesPage.tsx`) creates, renames, reorders and deletes queues; a delete Actions still need is refused server-side with their names (`actionsUsingQueue`).

**One name per thing in UI copy.** **Pause/Resume Media queue** (`MEDIA_PAUSE_LABEL` / `MEDIA_RESUME_LABEL`, `mediaPause.ts`) is the Media queue's paused switch on Live controls and the tablet; it replaced the master media mute (2026-12). A paused queue **holds** runs and plays them in order on resume; nothing drops a run for being muted. The old Action flag `quickDisable` is gone from the API; the `actions.quick_disable` column and the `media_mute` table stay, unwritten, for the one-time migrations (`mapActionsToQueues`, `migrateMediaMuteIntoPause`). "Category" is the Twitch stream category only; Viewer-reward groupings are "reward groups" ("No group" for none), while stored/API names (`categoryId`, `/reward-categories`) are unchanged. The attention panel is "Needs you". Ads are "Run ad" / "Next ad in …" / "ad running" (`statBarText.ts`). **Never type "Settings → X" in copy**: use `<SettingsLink section="…">` (toasts: `link: SettingsRoute`), so the label and path always match the rail; `src/client/ui/settingsLink.test.tsx` fails on any typed-out pointer in client, server or shared source.

**Category modules** (`categoryModules.ts`) — a module owns Twitch categories and reward groups; switching game deactivates one and activates another. `category_module_games.game_id` is the **primary key**, which is what enforces "a category belongs to at most one module" in the database rather than in application code. The coordinator is fed by Narya's own stream-info update, EventSub `channel.update`, `stream.online`, every EventSub reconnect, and a manual reconcile — transitions are serialized by a generation number so a rapid A→B→C cannot let a stale transition land last. **A failed category lookup is not a null category**: null means "authoritatively no category" and stands every module down, while a lookup failure calls `onCategoryLookupFailed` and changes no remote reward state. A reward group with no module owner is never touched by switching.

**Redeem media and alerts are Actions.** There is no reward→file table and no alert settings table read at runtime any more. A redeem plays media because a `reward` trigger fires an Action with a `play_media` step; a sub alert shows text because a `twitch_event` trigger fires an Action with `show_text` + `play_media`. The legacy `reward_media`, `tts_reward_enabled`, and `alert_settings` tables still exist but are only read by `legacyMigration.ts`. **If you add a second path that plays a redeem, you will double-play it** — `src/server/redeemOnce.test.ts` exists to catch exactly that.

**Chat commands are Actions too — do not hard-code one.** `!quack` used to be a branch in `chat.ts` that picked a random file from a constant array; it is now an Action with a single `play_media` step in `random` selection, fired by a `viewer_command` trigger (`migrateQuackCommandIntoAction`). Randomness is a property of the step — `PlayMediaPayload` is `{ assetIds: string[], selection: 'first' | 'random' }` — so "play a random one of these" never needs new code. `!tts` is the only built-in chat branch left. Adding another hard-coded command both bypasses cooldowns, roles, and dedup, and leaves the operator unable to see or edit it.

**`!commands` is an Action too, built on the `{commands}` token.** `{commands}` (any template: send_chat, whisper, show_text, an LLM prompt) lists the viewer `!commands` the *invoking* viewer could fire right now: `commandList.ts` keeps a viewer_command trigger when it is enabled with an enabled action, armed (no module or the active one), admitted by "Who can fire it" (`roleAllowlistAdmits`, the one rule the dispatcher also uses), passing the conditions about who the viewer is (actor, login, role, roles, tags; conditions on what they typed count as passing) and has "Show in !commands" on (`automation_triggers.show_in_commands`, default 1; only the viewer_command shape carries `showInCommands`). Primary command only, sorted, de-duplicated; cooldowns and per-viewer overrides are ignored. It renders against the invocation context, so a queued item lists the invoker's commands, not whoever is current when it plays. The renderer fills `{commands}` last and cuts it by whole entries (`… and N more`) so the whole message stays within Twitch's 500 characters (`fitCommandList`). The executor gets the resolver from the composition root (`automation.ts`); without one, `{commands}` renders empty. The seeded "Commands" trigger (`!commands`, 30 s per viewer / 5 s global) and its queue-less "Command list" Action (`@{actor} you can use: {commands}`, as the bot) come from `seedBuiltInViewerCommands` (runOnce, skipped when a viewer command already answers to `!commands`).

**Quotes are Action steps, for the same reason.** `quotes.ts` owns the book; `quote_add` and `quote_show` are the only ways in and out at runtime. Nothing is seeded — a seeded `!quote` would need a Discord channel id that is not configured on a fresh install, so it would ship broken. Two invariants the code depends on:

- **Quote numbers come from `quote_sequence`, never `max(number) + 1`.** "Quote 12" gets repeated in Discord and screenshots long after the fact, so deleting the newest quote must not let the next one inherit its number. A gap in the sequence is correct; a reused number is not.
- **`shown_count` is bumped after delivery, not after lookup**, so a Discord outage cannot inflate the count for a quote nobody saw. A lookup that matches nothing is `skipped`, not `failed` — a viewer asking for a quote that isn't there is normal traffic.

Because steps run concurrently and cannot pass values to one another, a quote step resolves the quote AND emits its own message rather than feeding a downstream `send_chat` — the shape `llm_response` already uses. The message template renders against the invocation context extended with `{quoteNumber} {quoteText} {quoteSlug} {quoteSubmitter} {quoteShownCount} {quoteDate}`.

**Quotes announce to Twitch chat only.** There is deliberately no destination setting: a quote step always sends via the same `sendChat` seam every other step uses, so a step the operator just added works with nothing configured. Do not reintroduce a Discord destination here — `sendDiscordMessage` exists for the go-live announcement and nothing else.

**Flushing a viewer anonymizes their quotes rather than deleting them.** `flushViewer` clears the attribution (`submitted_by` → `unknown`, `submitted_by_login` → `''`) inside its existing transaction, so a `quote_show` step cannot keep announcing a flushed viewer on stream — but the quote and its number survive, because retiring a number already circulating in Discord is the failure the sequence counter exists to prevent. That half is one-way: `unflushViewer` has no login left to restore from. The count rides back on `ViewerFlushResult.quotesAnonymized` so a flush never edits the quote book silently.

**Discord is send-only.** `sendDiscordMessage(channelId, content)` over REST; there is no gateway connection, no registered slash commands, and no interactions endpoint. Discord can be announced *to*; it cannot trigger anything.

**Overlay sources** — **The overlays are players, not queues.** The playback queues (server) decide order and the one-video rule; `/overlay/clips` plays every `media:play` as it arrives (an alert's sound over a clip), `/overlay/sounds` speaks every `tts:speak`, and `/overlay/text` shows one card at a time for its own duration. The only hold left in `/overlay/clips` is the screen: a video arriving while another is visible (a tablet pad, an Action with no queue, a clip that outlived its queue timeout) waits for it (`nextClipScreen` in `clips.tsx`). Each player reports a queued part done (`queueItemId`) through `queueAcker` (`queueAck.ts`): on ended, error, a refused `play()`, the play limit, a banner's display time, or TTS audio that can't be decoded. Each page reports an id at most once and retries network failures; no `queueItemId` (tablet pads, Settings tests) means no report. **`playback:stop { itemId }`** (on `OVERLAY_EVENTS`) is sent for every item the engine cuts (Skip, Stop all, queue deleted; `onCut` in `playbackQueue.ts`). Each overlay stops only output whose `queueItemId` belongs to that item (`belongsToQueueItem` in `shared/queueIds.ts`) and never acks it. `media:stop` stops everything in `/overlay/clips` and every sound and TTS line in `/overlay/sounds`. Replayed socket events are ignored by payload id (`tts:speak` carries an `id` for this). `/overlay/text` receives `overlay:text` (Action `show_text` steps, including migrated alert banners, which carry an optional `tone` for their accent colour). Media files live in `public/clips` and `public/sounds` (Vite copies them into `dist/` on build; `public/clips/` is gitignored). Never put media directly in `dist/` — `vite build` empties it.

**Playback queues** (`playbackQueue.ts`, `queues.ts`). Everything that takes the screen or the speakers waits its turn in a queue. Each queue plays one item at a time, oldest first. Queues play side by side, but only one video is on screen at a time across all of them: a queue whose next item is a video waits while another video plays, and it does not let the audio behind it jump ahead. Audio in another queue never waits. A paused queue holds what arrives and plays it in order on resume; pausing never cuts the item already playing. Only the queues are stored (`queues` table: name unique ignoring case, position, paused). Waiting items are in memory, so a restart forgets them but keeps each paused switch. An item ends on the overlay's ack, an operator skip, Stop all, or its timeout: the asset's `maxDurationMs`, else the known duration (each plus 2 s grace), else 60 s. The timeout is what keeps a queue from wedging when no overlay is loaded. **The overlay token's only write is the ack**, `POST /api/overlay/queue-finished { itemId }`, listed alone in `OVERLAY_WRITE_PATHS` (exact path, POST only). It ends only the item playing under that id and answers 204 either way. Everything else lives under `/api/queues`, which the overlay token cannot reach, and `queues:updated` is not on `OVERLAY_EVENTS` (labels name viewers and triggers). Seeding is `runOnce`, so a deleted Alerts/Media/TTS queue stays deleted; a queue Actions still use, and the last queue, cannot be deleted. Stop all (`mediaStop.ts`) empties every queue and ends what each is playing, then broadcasts `media:stop`.

**An overlay URL is in someone's OBS scene collection — you cannot just delete it.** Overlay paths are resolved by `overlayFromPath` in `routing.ts`, and *everything* under `/overlay` resolves there: an unrecognized path returns `'unknown'` and renders an inert transparent notice. It must never fall through to the dashboard, which is exactly what the retired `/overlay/alerts` did — an OBS browser source rendered the operator's chat, controls, and viewer data into a live scene. `/overlay/alerts` is therefore **aliased to the text overlay**, not deleted, so the existing source keeps showing alert banners. It maps to text *only*: the alert's sound and clip are a `play_media` step and `/overlay/clips` is already a source in the same scene receiving `media:play`, so rendering media on both would **play every alert twice**. Retiring an overlay route means aliasing it and covering it in `routing.test.ts`.

**Overlay bounds** (`overlayPlaceholders.ts`) — most overlays are invisible until an event fires, so they cannot be positioned in OBS. The dashboard's Controls panel toggles `overlay:placeholders`, and every source draws a labelled outline of its own bounds; real content still renders on top. `OverlayPlaceholder` is attached **once, in `main.tsx`'s overlay branch**, not per page, so a new overlay cannot ship without one. The flag is **in memory and never persisted**: boxes drawn over a live stream are the bad state, so a restart must clear it rather than restore it, and `setOverlayPlaceholders` only accepts a literal `true`. The GET is on the overlay token's read allowlist so a source can seed itself; the PUT is operator-only (the token is GET-only), so a browser source cannot switch the boxes on for every other source.

**Game checklists** (`checklists.ts`) — operator-written goal lists, edited in Settings → Checklists, ticked from the dashboard's Live controls column and the tablet (the dashboard's Checklist tab was removed in the 2026-12 redesign), and drawn on stream by `/overlay/checklist`. At most one list is active and one global "show on stream" switch decides whether the overlay draws it. The overlay gets **only** `ChecklistOverlayState` (`getChecklistOverlay`, built field by field: title, item text, done flags, the switch; no ids, no linked games, no other lists) over `GET /api/overlay/checklist` and `overlay:checklist`, both on the overlay allowlists. The operator's `checklists:updated` (the full state) is **not** on `OVERLAY_EVENTS`, and every write lives under `/api/checklists`, which the GET-only overlay token cannot reach. Linking a game makes its list active when the stream **changes** to that category (`noteChecklistCategory`, fed by `onCategorySignal`, so a failed lookup never reaches it); a repeat of the category already seen (`last_game_id`) changes nothing, which is what lets a manual pick stand until the next real switch, and switching to an unlinked game leaves no list active. Item order is array order everywhere; the overlay keeps it up to eight items and past that puts open items first, then "+N more" (`checklistOverlayView`).

**Wind-down** (`windDown.ts`, `windDownLoop.ts`) — signals that the stream is wrapping up: a suffix on the Twitch title and a `/overlay/winddown` countdown. Fires automatically N minutes before `stream_sessions.planned_end_at`, or manually from the dashboard, or from a `set_wind_down` Action step.

**Twitch exposes no API to block an incoming raid.** Not Helix, not EventSub, not a chat command — `channel:manage:raids` is outbound-only, Shield Mode is an opaque container of broadcaster-configured overrides the API cannot read, and the Creator Dashboard's own "Stop Raids for 1 Hour" has no API. So wind-down *signals* a prospective raider rather than stopping one, and must never be described as blocking anything. **Raid alerts are deliberately NOT suppressed during wind-down** — a raid five minutes before the end is more worth celebrating, not less. Do not add a setting for it.

The scheduler is a pure `evaluateWindDown` decision plus a tick loop, the same split as `automaticAds.ts`. The rules that carry the weight, each of which cost a review round to find:

- **`base_title` and `applied_suffix` are persisted, and written only AFTER the Twitch write confirms.** They must always describe what is actually on the channel. Persisting first means a failed write records a suffix that never went up, and the next reconcile then strips a suffix the title does not carry and stacks a second one.
- **The live title is always recomputed as base + suffix**, never appended to the live value, so activating twice cannot stack suffixes.
- **Only a *manual* switch-off latches `dismissed_session_id`.** That is the operator deciding to keep streaming, and the scheduler honors it for the rest of the session. An Action or the scheduler switching off must not latch, or automation would permanently disarm the schedule.
- **`resetWindDownForStreamEnd` runs on `stream.offline`** and clears the whole row. Without it `active` survives into the next stream and `evaluateWindDown`'s `already_active` guard disarms the scheduler forever.
- **Both failure directions retry**, gated on `baseTitle === null` (activation never landed) and `baseTitle !== null` while inactive (restore never landed), with a burst-then-backoff so a revoked token does not log every 5 seconds.

`windDown.ts` must **not** import `windDownLoop.ts` — `windDownLoop.ts` imports `twitch/api.ts`, which imports `windDown.ts`, and all three prepare statements at load time, so the cycle is a boot-order failure rather than a clean error. That is why the title applier is an injected seam (`setWindDownTitleApplier`, registered in `index.ts`) rather than a direct call.

The title update calls `PATCH /helix/channels` with **only** the title, not the app's own `/api/twitch/stream-info` route — that route requires a category and fires `onCategorySignal`, so routing a title tweak through it would re-trigger category-module switching from a clock tick.

**Stream-session scoping** — `stream_events.session_id` stamps each event with the active `stream_sessions` row at emit time (null when off-stream, and for rows predating the column). The dashboard dims events whose `sessionId` differs from `DashboardStatus.streamSessionId`, the attention feed ignores them, and `GET /api/dashboard/session-shoutouts` groups the current session's events per actor to drive the Shoutouts tab and the `/overlay/shoutouts` ticker.

**Migrations** — the schema statements in `db.ts` are idempotent by construction (`create table if not exists`, the allowlisted `addColumnIfMissing`) and re-run every boot. **Data** migrations are not: deriving rows from other rows would duplicate them on every restart. Anything that writes rows computed from other rows goes through `runOnce(id, fn)` in `db.ts`, which shares a transaction with the ledger write. Legacy tables are left intact after migrating so a bad conversion is inspectable rather than unrecoverable.

**The media mute became a paused Media queue, once.** `migrateMediaMuteIntoPause` (queues.ts, `runOnce`) reads the retired `media_mute` row at boot and, if it was on, pauses the Media queue (fixed id `MEDIA_QUEUE_ID = 'media'`). After that the queue's own `paused` flag is the only switch: resuming is never undone by a restart. A Media queue the operator deleted is not recreated. Pause/Resume acts on the queue by id, so renaming Media keeps the control working.

When verifying a migration against real data, snapshot with `VACUUM INTO`, not `cp`. The database runs in WAL mode, so a plain file copy silently omits recent writes and will make a correct migration look like it is dropping rows.

**Never verify against the real database from an ad-hoc script.** `db.ts` resolves its path at import time, and ES imports are hoisted — a script that sets `NODE_ENV`/`STREAMER_TOOLS_DB` in its body has *already* opened `data/streamer-tools.sqlite` by the time that line runs, and any write lands in the operator's live data. Put the check in a `*.test.ts` file (`bun test` sets `NODE_ENV=test` before anything imports, so the DB is in-memory), or pass the override in the environment of the command itself.

**A `chatters` row is not "has chatted" — `message_count > 0` is.** The table used to be written only by chat ingestion, so row existence and "has spoken" were the same fact, and `hasSeenChatterBefore` (`streamSession.ts`) tested existence to drive the first-ever-chatter highlight. `GET /api/chatters` now also records **presence** from Helix Get Chatters, so a lurker who has never typed gets a row with `message_count = 0` — which is the whole point, since such a viewer previously could not be opened or managed at all. Keying the oracle off existence again would silently kill the first-timer highlight for every lurker who later speaks; `src/server/viewerIdentity.test.ts` covers both directions. Profile detail (display name, avatar, account age) is backfilled **lazily** from Get Users for rows missing it, riding the poll the dashboard already makes — do not add a second polling loop.

**Flushing a viewer needs the ignore list, not just a delete.** `flushViewer` removes the `chatters`, `viewer_profiles`, and `chat_messages` rows *and* records the login in `ignored_logins`. A delete alone is self-healing-hostile: the account's next chat message recreates the row via `chat.ts`'s upsert, and the next presence poll recreates it in `viewerIdentity.ts`. Both write paths check the ignore list. Append-only `chat_events` is deliberately left intact, so a flush is auditable and reversible (`unflushViewer`) rather than a hole in the record.

**Chat dual-layer storage** — `chat_events` is append-only (raw events). `chat_messages` is a mutable projection with soft-delete columns (`deleted_at`, `deleted_reason`, `moderation_event_id`). Dashboard shows moderated messages with a reason; overlay hides them entirely (the `compact` prop on `ChatPanel`).

**OBS connection** — lazy-connects in `src/server/obs.ts`; reconnects automatically on `ConnectionClosed`. Scene switch and studio-mode transition are the only supported OBS calls.

**Music** — `src/server/music.ts` polls `playerctl` at `MUSIC_POLL_INTERVAL_MS` (default 2000 ms). Only broadcasts when the fingerprint changes. Requires `playerctl` installed on the host desktop session.

## Coding conventions

- TypeScript strict mode; no linter or formatter configured — match existing two-space indentation.
- Client/server API and WebSocket contracts live in `src/shared/api.ts`; import those instead of duplicating payload interfaces.
- When a shared API or WebSocket contract changes, trace every producer and consumer. Check REST initialization and subsequent WebSocket updates together; they must agree on payload shape, ordering, deduplication, and stale-state behavior.
- React components in PascalCase, hooks in `useCamelCase`, CSS classes in kebab-case (`.chat-panel`, `.overlay-frame`).
- Overlay CSS must stay browser-source friendly: transparent background, fixed-position regions, no app chrome.
- Commits use semantic messages: `feat:`, `fix:`, `chore:`, `docs:`, `refactor:` prefix, short imperative description (e.g. `feat: add chat command replies`).

## Configuration

Runtime config (Twitch/OBS/Discord credentials, the Tengwar/Kokoro speech-engine URLs, channel, OBS scene prefix, music + sound volume) lives in the database (`app_config` table) and is edited from **Settings → Connections & credentials**. Secrets are never returned to the client — `getAppConfig()` exposes `*Configured` booleans (the LLM `apiKeyConfigured` pattern). Saving via `PUT /api/config` reconnects only the affected services (`reconcileServices` in `index.ts`) and broadcasts `settings:updated`; no restart needed. The app boots gracefully with nothing configured.

**`.env` seeds nothing.** Only `PORT`, `HOST`, `DASHBOARD_TOKEN`, the two OAuth redirect URIs, and `VITE_*` are read from the environment, and all of them are read on *every* boot. There is no `seedFromEnv`: `TWITCH_CLIENT_ID`, `OBS_SCENES`, `QUACK_VOLUME` and friends used to populate `app_config` once on first boot and then be ignored forever, which made `.env` read like live configuration when it was not. Defaults for a fresh install are code literals (`DEFAULTS` in `appConfig.ts`). **Do not reintroduce an env read for anything the Settings UI owns.**

The OAuth redirect URIs stay in the environment because they cannot be derived — they must match the Twitch/Discord app registration exactly — but they have working defaults, so `.env` need not set them.

**OBS owns the scene list.** `app_config.obs_scene_prefix` (default `Scene - `) decides which of OBS's scenes become switch buttons and is stripped from the label; it rides on `ObsStatus.scenePrefix` so the dashboard and tablet get it without a second fetch. An empty prefix means "every scene". There is deliberately no configured scene list to fall back on when OBS is down — the old `obs_scenes` column was a hand-maintained copy that went stale the moment a scene was renamed, and `switchObsScene` would then reject the button it had just offered. A prefix change is its own `AppConfigChange` (`obsScenePrefix`) that re-broadcasts `obs:status` rather than reconnecting OBS, so a display tweak cannot drop a live session.

**Twitch auth is OAuth-only.** The `TWITCH_USER_TOKEN` / `TWITCH_BOT_USER_TOKEN` env fallbacks are gone: a pasted token has no refresh token and no expiry, so it rotted silently while `authSource` still reported it as authenticated.

`data/streamer-tools.sqlite` is private runtime data — never commit it. Do not commit `.env` either; use `.env.example` for documented defaults.

## Commit and PR guidelines

Before handing work back, commit completed changes unless the user asks not to or the work is intentionally in progress.

**Work directly on `main`; no feature branches, and no need to ask before pushing** (operator decision, 2026-12-10). Once `bun run typecheck`, `bun test`, `bun run build` and `git diff --check` pass, commit on `main`, `git pull --rebase origin main`, and `git push origin main`. Each change is one focused commit that `git revert` undoes cleanly, because reverting is how an unwanted change is backed out. Never force-push or rewrite `main`. Review happens after the push, and review fixes land as new commits.

Keep changes conceptually focused. Judge scope by architectural surface area rather than line count. If unrelated changes cross enough boundaries that correctness cannot be established confidently, split them along those boundaries. Avoid mixing unrelated UI, backend, and config changes in one commit.

Pull requests should include a short summary, the verification commands run, and screenshots for any visible dashboard/tablet/overlay changes. Call out any required `.env`, OBS, or Twitch setup changes.
