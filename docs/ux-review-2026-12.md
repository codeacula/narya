# UX review: dashboard, tablet, settings, viewers (2026-12)

Review only. No product code changed. Each finding below is a candidate build card. Code
picks which ones to build.

**Lens.** A streamer running Narya *while live*: a glance from the game, one click or one
tap, nothing irreversible within reach of something routine. Setup-time screens
(Settings) are judged more lightly than the cockpit and the tablet.

**Out of scope.** Anything the build chain is already adding: `/clear`, test values for
triggers, game checklists.

## How this was checked

- A fresh clone of `main` at `db80df8`, run with Vite on 5399 and a Python mock API on
  4599 that serves plausible fake data for every GET these pages make. The mock has a
  `full` mode (30 chat lines, 13 events, 2 AutoMod holds, 16 triggers, 10 actions, 17 media
  assets, 10 rewards, 6 quotes, 4 counters, 2 modules) and an `empty` mode, each live or
  offline. The mock and the shooter are in `~/.cache/narya-scratch/t_899e93fa/mocks/`.
- **One deviation from the card.** The card put the WebSocket origin on a dead port
  (4598). With nothing listening there, `useSocketState` reads `closed`, so the stat bar
  dims and every gauge says "last known · Narya not answering". That would have made
  every live screenshot a stale-state screenshot. Instead, the mock serves a *silent*
  WebSocket on 4598: it accepts the connection and never sends anything.
- Headless Chromium over CDP at 1920×1080 and 2560×1440 (dashboard, settings, viewers) and
  1368×912 (tablet, plus 912×1368 portrait). Pixel numbers come from
  `getBoundingClientRect` in the page, not from eyeballing. They are in
  `~/.cache/narya-scratch/t_899e93fa/results.json`.
- The double-click findings (#1) were reproduced with real CDP mouse events. The mock
  logged `POST /api/go-live/end` and `POST /api/twitch/users/copperplate/ban`.

Screenshots: `~/.cache/narya-scratch/t_899e93fa/shots/` (67 PNGs, none blank). Below,
`shots/` means that directory.

---

## Top 10, ranked by impact ÷ effort

### 1. A double-click gets past both "press twice" guards: End Stream and chat Ban

- **Surface:** dashboard stat bar; dashboard and tablet chat rows.
- **Screenshots:** `shots/verify-endstream-dblclick.png` (shows "OBS stream stopped"),
  `shots/verify-ban-dblclick.png`.
- **What's wrong:** Both guards arm on the first `click` and fire on the second. Nothing
  enforces a minimum gap between the two presses, and the confirming label ("Confirm
  end", "sure?") appears in the same spot. One double-click, a habit from the desktop, ends
  the stream or bans a chatter. In the test, a CDP double-click on **End Stream** (107×24
  px) sent `POST /api/go-live/end`. One on a chat row's **ban** (34×19 px) sent
  `POST /api/twitch/users/copperplate/ban`. The code says these are the two actions that
  "cannot be undone".
- **Change:** Factor the arm/confirm into one small hook (`useArmedPress`) used by both. It
  should:
  - ignore a confirming press that lands less than ~600 ms after arming (or require
    `event.detail === 1`);
  - keep the 4 s disarm;
  - for End Stream, also move the confirm target, so the second click has to *travel*:
    show "Confirm end" as a separate button that slides out beside the first.
- **Effort:** S.
- **Files:** `src/client/ui/shell.tsx` (`StatBar`), `src/client/ui/panels/Chat.tsx`
  (`ChatRowActions`), a new `src/client/ui/armedPress.ts` and its test.

### 2. Stream lifecycle buttons sit 6 px from routine ones, in a bar that's 30–47% empty

- **Surface:** dashboard stat bar (every page: dashboard, viewers, settings).
- **Screenshots:** `shots/dash-1920-live.png`, `shots/dash-1920-offline.png`,
  `shots/dash-2560-live.png`.
- **What's wrong:**
  - **End Stream / Go Live, 3m ads and Info form one cluster.** Each button is 24 px tall,
    with 10 px mono text and 6 px gaps (x = 691, 804, 890).
  - **Go Live fires on a single click.** It starts OBS and leads to the Discord
    announcement, and it sits next to **Info**, the button you use offline just before
    going live.
  - **3m ads runs an ad break immediately, with no confirm.**
  - **The bar's gauges end at x = 1358.** That leaves 562 px (29%) empty at 1920 and
    1202 px (47%) empty at 2560.
  - **The Actions label is wrong.** It reads "Twitch controls", but Go Live and End Stream
    are OBS controls.
  - **The ad countdown reads like a time of day.** It renders as `16:56` (mm:ss) right
    beside the clock's `3:48 PM`.
- **Change:**
  - Pin Go Live / End Stream to the far right of the stat bar, alone, 32 px tall.
  - Keep Info and 3m ads where they are.
  - Give 3m ads the same armed press as #1.
  - Label the countdown `in 16:56` (or `16m`).
  - Optional (M): fill the freed middle with a **live-state strip**: current scene,
    commands muted, wind-down on, pinned card up, BRB countdown. Today those are visible
    only inside Stream Controls, and not at all on the Settings and Viewers pages.
- **Effort:** S (move, relabel, arm); M with the live-state strip.
- **Files:** `src/client/ui/shell.tsx`, `src/client/ui/statBarText.ts`,
  `src/client/styles/panel.css` (`.statbar`, `.stat-action`); for the strip,
  `src/client/pages/Dashboard.tsx` (pass `obsStatus`, mute, wind-down, pinned state).

### 3. Tablet (landscape): the soundboard is below the fold

- **Surface:** `/tablet` at 1368×912.
- **Screenshots:** `shots/tablet-live.png`, `shots/tablet-live-scrolled.png`,
  `shots/tablet-row-tapped.png`, `shots/tablet-portrait-live.png` (portrait fits).
- **What's wrong:**
  - **The page is 1167 px tall in a 912 px viewport.** The first row of sound buttons sits
    at y = 899, so the soundboard (probably the most-tapped panel live) needs a 255 px
    scroll every time.
  - **The whole page scrolls as one.** Scrolling down to the sounds drags the chat and
    AutoMod column up with it, and leaves ~170 px of blank space under the chat
    (`tablet-live-scrolled.png`).
  - **Where the height goes:**
    - The page header ("Tablet Panel / Stream Controls" + Dashboard link) takes 58 px.
    - Each of the 7 panels opens with an eyebrow + Cormorant `h2` block of ~50 px, about
      350 px in total.
    - **Pinned card** spends 148 px on one sentence and one full-width (818 px) Clear
      button.
- **Change:**
  - Collapse each panel head to a single 24 px line (the eyebrow alone, or the `h2` alone).
  - Shrink the page header to a slim top bar, or fold it into the OBS panel head.
  - Fold Pinned card into one row inside Countdowns.
  - Reorder the left column: Scenes → Soundboard → Quick actions → Countdowns.
  - Make the right column `position: sticky; top: 0`, so chat and AutoMod stay in view
    while the left column scrolls.
  - These changes recover ~400 px, so all 12 sounds + 5 clips fit at 912 px.
- **Effort:** M.
- **Files:** `src/client/pages/Tablet.tsx`, `src/client/quickActions.tsx`,
  `src/client/styles.css` (`.tablet-shell`, `.tablet-panel-header`,
  `.tablet-control-grid`, `.tablet-chat-body`).

### 4. The attention feed gets 1½ rows at 1920 while chat text fills under 30% of its column

- **Surface:** dashboard cockpit.
- **Screenshots:** `shots/dash-1920-live.png`, `shots/dash-2560-live.png`,
  `shots/dash-1920-empty-offline.png`.
- **What's wrong:** `.stage--cockpit` is `1.15fr / 0.85fr`.
  - **Chat gets 1083 px of width at 1920 (1451 px at 2560).** Its messages end 270–390 px
    from the row start, so ~70% (1920) to ~80% (2560) of each row is blank.
  - **The right column stacks three things.** Stream Controls takes a fixed 420 px. Then
    come Attention (215 px at 1920: a 43 px head, then a ~65 px hint row "click an item to
    clear its highlight" + Settings, leaving room for ~1.5 of the 68 px rows, so "11 more
    below") and the tabbed Viewers/Activity panel (246 px for 454 px of content).
  - **Low-use controls take a permanent 43% of the column.** Holding-scene countdowns (used
    at the start and at BRB) and the next-stream line (used at the end) hold that space
    while the thank-you queue starves.
  - **The empty state clips.** The Attention empty-state text is cut mid-line
    ("…tagged chat land here").
- **Change:**
  - **Three columns from ~1600 px:**
    - chat at `minmax(420px, 34%)`;
    - a middle column of Attention (tall) over the tabbed panel;
    - Stream Controls on the right, with Countdowns / Next / Pinned collapsed into a
      "Scenes" disclosure that remembers its open state.
  - Move the Attention Settings button into the panel head, next to Dismiss all, and drop
    the hint row: +65 px.
  - Below 1600 px, keep today's two columns.
  - At 2560, the middle column has ~1300 px of height to split between Attention and the
    tabs. Today Attention gets 368 px.
- **Effort:** M.
- **Files:** `src/client/pages/Dashboard.tsx` (`dashboardLayout`),
  `src/client/ui/panels/ControlsPanel.tsx`, `src/client/ui/panels/AttentionPanel.tsx`,
  `src/client/styles/panel.css` (`.stage--cockpit`, `.attention-stack`, `.att-*`).

### 5. Tablet touch targets under 44 px, Allow beside Deny, and tooltip-only reasons

- **Surface:** `/tablet`.
- **Screenshots:** `shots/tablet-live.png`, `shots/tablet-chatters-tab.png`.
- **What's wrong:**
  - **AutoMod Allow / Deny are 71×36 and 69×36 px with an 8 px gap.** Allow and Deny, the
    pair whose mis-tap matters most, sit side by side.
  - **Chat / Chatters tabs and "latest" are 26 px tall. Usernames are 22 px.** The
    row-action buttons were already fixed to 44 px; these were not.
  - **A disarmed quick action is greyed out with no visible reason.** ("Rubber duck" in the
    mock: its module is idle.) The reason lives only in `title=` ("Only fires while Dev
    stream is the active module."), and a touch screen never shows a tooltip.
- **Change:**
  - Make AutoMod buttons ≥ 48 px tall on the tablet, with Allow at the left and Deny at the
    right edge of the card.
  - Make tabs and "latest" ≥ 44 px.
  - Under a disarmed quick-action button, print a small caption: `Dev stream only`.
- **Effort:** S.
- **Files:** `src/client/automod.tsx`, `src/client/tabletChat.tsx`,
  `src/client/quickActions.tsx`, `src/client/styles.css`.

### 6. A shout-out takes three clicks and opens a new window

- **Surface:** dashboard Attention, Shoutouts tab, Activity tab.
- **Screenshots:** `shots/dash-1920-tab-shoutouts.png`, `shots/viewer-popout.png`.
- **What's wrong:**
  - **Rows only open the viewer popout.** A raid row in Attention, and the rows on the
    Shoutouts tab ("5 to thank this stream"), do nothing else. A `/shoutout` takes three
    clicks: Shoutouts tab → row (opens a 420 px popout window) → "shout out".
  - **The popout covers the dashboard,** and has to be closed afterwards.
  - **The Shoutouts tab's only bulk action is "Copy names".**
- **Change:**
  - Add an inline `shout out` button on raid/sub/gift Attention rows and on every
    Shoutouts row. It reuses `sendViewerShoutout(login)`, the call `Spotlight.tsx`
    already makes.
  - Show the result in place (sent / on cooldown), because Twitch rate-limits shout-outs.
- **Effort:** S.
- **Files:** `src/client/ui/panels/AttentionPanel.tsx`,
  `src/client/ui/panels/ShoutoutsPanel.tsx`, `src/client/services/dashboard.ts`
  (`sendViewerShoutout`, unchanged).

### 7. The dashboard has no quick actions or soundboard

- **Surface:** dashboard.
- **Screenshots:** `shots/dash-1920-live.png` (Stream Controls), `shots/tablet-live.png`
  (where they live today).
- **What's wrong:** Manual triggers ("Quick actions") and the sound and clip buttons exist
  only on `/tablet`. At the desk, firing "Death +1" or "Hydrate" means one of:
  - Settings → Triggers → select → Test: 3 clicks, and it leaves the cockpit, so chat goes
    out of view;
  - typing a slash command, but only if one has been wired up.
- **Change:**
  - Add a compact "quick" row to Stream Controls that reuses `useQuickActions`.
  - Optionally, add a collapsible sounds row from `useSoundButtons`.
  - Both hooks already exist and own their loading and failure faces.
- **Effort:** S–M.
- **Files:** `src/client/ui/panels/ControlsPanel.tsx`, `src/client/quickActions.tsx`
  (export a compact variant), `src/client/styles/panel.css`.

### 8. One concept, three names; stale "Settings → …" pointers

- **Surface:** everywhere.
- **Screenshots:** `shots/dash-1920-live.png`, `shots/tablet-empty.png`,
  `shots/settings-actions-editor.png`, `shots/settings-rewards-full.png`,
  `shots/dash-1920-display-menu.png`.
- **What's wrong:**
  - **The master media mute has three names.** It's "Mute sound/video commands" on the
    dashboard, "Mute commands" / "Commands muted" on the tablet, and "Quick Disable" on the
    Action that it silences.
  - **"Category" means two things.**
    - In Settings → Categories, it's Twitch stream categories.
    - In Settings → Viewer rewards, it's the reward groups: "CATEGORIES / New category name
      / Add category", and the blurb says "Toggle a category".
    - Modules and the Categories page call these same objects "reward groups".
  - **In-app pointers name sections that no longer exist.** The rail says Media and
    Triggers, but:
    - "Add sound buttons in Settings → Content" appears in `Tablet.tsx` (×2), and "Settings
      → Content → Media library" in `ActionsPage.tsx`;
    - "Settings → Automation triggers → Channel point reward" appears in
      `ViewerRewardsPage.tsx`, and "Settings → Automation" in `quickActions.tsx`.
  - **The grid icon in the nav is called "Dev menu"** (`title` and `aria-label`) but opens
    a panel titled "Display".
  - **The chat sender select reads `user` / `bot`.**
- **Change:**
  - One name per concept: "Mute media commands", with the Action flag "Silenced by Mute
    media commands"; "reward groups" everywhere on the rewards page.
  - Make every cross-reference a real link built from `SETTINGS_SECTIONS`, so it cannot go
    stale again.
  - Rename the icon "Display".
  - Change the sender options to "as codeacula" and "as bot".
  - Copy only: no API or schema names change.
- **Effort:** S.
- **Files:** `src/client/pages/Tablet.tsx`, `src/client/ui/panels/ControlsPanel.tsx`,
  `src/client/pages/settings/ActionsPage.tsx`, `src/client/pages/ViewerRewardsPage.tsx`,
  `src/client/quickActions.tsx`, `src/client/ui/shell.tsx`,
  `src/client/ui/panels/Chat.tsx`, `src/client/pages/settings/sections.ts` (link helper).

### 9. Settings list/editor pages: a 540 px list box, three nested scrollers, Save below the fold

- **Surface:** Settings → Triggers, Actions, Media (the same `.settings-split` pattern is
  used by Modules).
- **Screenshots:** `shots/settings-triggers-full.png`, `shots/settings-triggers-2560.png`,
  `shots/settings-triggers-editor.png`, `shots/settings-actions-editor.png`,
  `shots/settings-media-full.png`.
- **What's wrong:**
  - **The list box is capped, and its cards are tall.** `.settings-split-list
    .settings-mini-list` caps at `min(56vh, 540px)`, and every row is a ~100 px card.
    Triggers shows 5 of 16 (1799 px of content in a 540 px box), and so does the
    2560×1440 view, which leaves ~800 px of empty page below the card.
  - **Actions has three nested scrollers:** the page, the list, and a 218 px media-asset
    checklist inside each Play media step (505 px of content).
  - **In the trigger editor, Delete is in view and Save is not.** Test / Delete / Close sit
    at the top, while **Save trigger** sits at y = 1092, below the 1080 fold.
  - **The editor's own sticky never sticks.** `panel.css`'s comment above
    `.settings-split-detail` already notes it is inert.
- **Change:**
  - Let the list run the full height of the viewport (`max-height: calc(100vh - <chrome>)`,
    sticky).
  - Compact rows to one line, the name plus kind and scope chips (~40 px), so 16 triggers
    fit in ~650 px.
  - Give the editor a sticky action bar, with Save on the right and Delete separated on the
    left.
  - Replace the asset checklist with a searchable multi-select whose chips show what's
    chosen.
- **Effort:** M.
- **Files:** `src/client/styles/panel.css` (`.settings-split*`, `.settings-mini-list`),
  `src/client/pages/settings/AutomationPage.tsx`,
  `src/client/pages/settings/ActionsPage.tsx`,
  `src/client/pages/settings/ContentSection.tsx`.

### 10. Empty states are doubled: Media shows six orbs at once

- **Surface:** Settings → Actions, Triggers, Modules, Media (empty).
- **Screenshots:** `shots/settings-media-empty.png`, `shots/settings-actions-empty.png`,
  `shots/settings-triggers-empty.png`.
- **What's wrong:** With nothing in a list, each split card shows two empty states side by
  side: "No actions yet" in the 320 px list, and "Nothing selected / Pick an action on the
  left…" in the detail pane. The detail one points at a list that's empty. Media has three
  such cards (Assets, Sound buttons, Clip buttons), so six orbs, before the first file.
- **Change:**
  - When the list is empty, drop the detail pane and render one centred empty state, with
    the New button and the one sentence that matters.
  - On Media, say which card to start with: assets first, then the buttons that point at
    them.
- **Effort:** S.
- **Files:** `src/client/pages/settings/ActionsPage.tsx`,
  `src/client/pages/settings/AutomationPage.tsx`,
  `src/client/pages/settings/ModulesPage.tsx`,
  `src/client/pages/settings/ContentSection.tsx`, `src/client/ui/emptyState.tsx`.

---

## Other findings (smaller, or need a decision first)

- **No snooze on ads.** The ad gauge says "3 snoozes" but nothing in the UI or the API can
  spend one (no snooze route on the server). Adding one is a Helix call plus a stat-bar
  button. M, server and client.
- **No UI scale at 2560.** Every size is in fixed px, so at 2560×1440 the cockpit draws
  the same 10 px control labels and button text and 15 px chat as at 1920, on a screen
  with 78% more pixels. A Display-panel scale (100 / 112 / 125%) would help if the
  dashboard monitor is the 1440p one. M, mostly CSS custom properties.
- **The right-panel tab is not remembered.** Viewers / Activity / Shoutouts / AutoMod
  resets to Viewers on every load (`useState('chatters')`). S.
- **Viewer page.** Flush (irreversible) sits beside Refresh in the same style. It is
  guarded by a typed confirm, so the risk is low. "Recent in chat" and "Chat history"
  repeat the same messages on one page. S.
- **Rewards.** Every reward row has Pause, Edit and Delete at equal weight, and the group
  head has Delete group between "Apply color to all" and "Add reward". Both deletes
  confirm, but making Delete an icon at the row's far end would lower the noise. S.
- **Dashboard chat row actions are 34×19 px.** The 10m timeout fires on the first click,
  4 px from pin. Timeouts expire, so this is lower risk than #1, but the hit area is
  small. S, once #1's hook lands.
- **Tablet chat has no input.** Possibly deliberate (the desk is where you type). Worth a
  decision rather than a card.

---

## Proposed implementation cards

**A. Live safety: hardened confirms and a stat bar that separates "end the stream" from
"edit the title".** Findings #1 and #2. Add one `useArmedPress` hook (minimum gap between
arm and confirm, a confirm target that moves, the existing 4 s lapse) and use it for End
Stream, chat Ban (dashboard and tablet) and 3m ads. Pin Go Live / End Stream to the far
right of the stat bar, alone and 32 px tall. Relabel the Actions sub-line and the ad
countdown. Tests: the hook (a fast second press does nothing, a deliberate one fires, and
the arm lapses), plus a CDP double-click check that `POST /api/go-live/end` is *not* sent.
The optional live-state strip can ride here or wait for card B.

**B. Cockpit layout: give the thank-you queue the room chat isn't using.** Findings #4,
#6 and #7, plus the remembered right-panel tab. A three-column cockpit from ~1600 px (chat
capped, Attention tall in the middle, Stream Controls on the right), with today's two
columns below that. Collapse Countdowns / Next / Pinned into a Scenes disclosure, and move
the Attention settings button into its head. Add inline shout-out buttons on the
Attention and Shoutouts rows. Add a compact quick-actions row to Stream Controls, reusing
`useQuickActions`. Verify with screenshots at 1440, 1920 and 2560, live and empty.

**C. Tablet: soundboard above the fold, and every target ≥ 44 px.** Findings #3 and #5.
Slim the panel heads and the page header. Fold Pinned card into Countdowns. Reorder the
left column to Scenes → Soundboard → Quick actions → Countdowns. Make the right column
sticky. Give AutoMod Allow/Deny 48 px and pull them apart. Make the chat tabs and "latest"
44 px. Print a visible caption for disarmed quick actions. Done when, at 1368×912 with 12
sounds + 5 clips, the page needs no scroll to reach a sound button (measured), and every
interactive element measures ≥ 44 px tall.

**D. Settings: lists use the screen, editors keep Save in view, one empty state per
card.** Findings #9 and #10. Full-height sticky list column with one-line rows. Sticky
editor action bar, with Save right and Delete left. Replace the asset checklist with a
searchable multi-select. Collapse the doubled empty states. Applies to the
`.settings-split` pages: Actions, Triggers, Modules, Media.

**E. Copy pass: one name per concept, and cross-references that cannot go stale.**
Finding #8. "Mute media commands" everywhere, "reward groups" on the rewards page, the
Display icon renamed, "as codeacula" / "as bot". Every "Settings → X" string becomes a
link generated from `SETTINGS_SECTIONS`. Add a unit test that fails when a link names a
section that doesn't exist.
