# Narya redesign (2026-12)

Mockups Code approved on 2026-12-11. They're the reference for the redesign build cards.
They're static HTML with fake data. Open them in a browser; the tabs at the top switch views.

- `dashboard-settings.html` — three dashboard concepts and two Settings concepts.
- `tablet.html` — the tablet: landscape live, landscape on a break, and portrait.
- `shots/` — 1920-wide screenshots of each view.

Background: `docs/ux-review-2026-12.md` (the findings these designs answer).

## What was picked

| Area | Build this | Notes |
|---|---|---|
| Dashboard | **A · Cockpit** (`shots/dashboard-a-cockpit.png`) | Plus two ideas from B: the Starting/BRB/Ending controls only appear in that act, and a pre-show "ready to go live" checklist. |
| Settings | **A · Workbench** (`shots/settings-a-workbench.png`) | B · Recipes (merging Triggers and Actions) is parked: it changes the data model. |
| Tablet | `tablet.html` (all three views) | |
| Later | C's Ctrl+K command bar, ad snooze, raid "follows since" info | Not in this batch. |

## Rules that hold across all of it

- Codeacula design tokens only (`src/client/styles/tokens.css`). The mockups lift them directly.
- Anything that ends the stream needs **hold to confirm** (about 1.5 s with a visible fill). A double-click must never fire it.
- Allow and Deny never sit side by side; Deny goes at the far edge.
- Touch targets on the tablet are at least 44 px (48 for AutoMod).
- A disarmed control says why, in visible text, not only in a tooltip.
- The mockups' numbers (viewers, kbps, counts) are fake. Show only data Narya really has; leave a slot out rather than invent a value.
