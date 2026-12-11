import React from 'react';
import type { DashboardLayout } from '../dashboardLayout';

/**
 * The Display menu's switch back to the pre-redesign layout (nav row + stat bar over two
 * columns). Saved in this browser only.
 */
export function ClassicLayoutToggle({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="twk-overlay-bounds">
      <label className="twk-toggle">
        <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
        <span>Classic layout</span>
      </label>
      <p className="twk-note">The old two-row header and two columns. Going away after January 2027.</p>
    </div>
  );
}

/**
 * Places the dashboard's panels for a layout.
 *
 * - three-column: chat | Attention (tall) over the tabbed panel | Live controls.
 * - two-column and classic: chat | controls, Attention and the tabbed panel stacked,
 *   the arrangement the dashboard has had since before the 2026-12 redesign.
 *
 * Every layout renders the same element tree (chat, then one column holding controls,
 * Attention and the tabs, in that order); only class names change, and the CSS grid
 * places the panels. So crossing the width breakpoint, or flipping the classic switch,
 * never remounts a panel: a pinned-topic draft or a scrolled feed survives a window
 * resize.
 */
export function DashboardStage({
  layout,
  chat,
  controls,
  attention,
  tabs,
}: {
  layout: DashboardLayout;
  chat: React.ReactNode;
  controls: React.ReactNode;
  attention: React.ReactNode;
  tabs: React.ReactNode;
}) {
  const three = layout === 'three-column';
  return (
    <div className={three ? 'stage stage--three' : 'stage stage--cockpit'} data-layout={layout}>
      {chat}
      {/* Stream Controls is always mounted. It used to show only while OBS was
          connected, so an OBS drop took the mute, wind-down, holding scenes and pinned
          card with it and threw away a typed draft without asking. */}
      <div className={three ? 'col-stack stage-rest' : 'col-stack attention-stack with-controls'}>
        {controls}
        {attention}
        {tabs}
      </div>
    </div>
  );
}
