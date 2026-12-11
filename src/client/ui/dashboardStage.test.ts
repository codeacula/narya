import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ClassicLayoutToggle, DashboardStage } from './dashboardStage';
import type { DashboardLayout } from '../dashboardLayout';

const panel = (name: string) => React.createElement('section', { 'data-panel': name }, name);

const render = (layout: DashboardLayout) => renderToStaticMarkup(React.createElement(DashboardStage, {
  layout,
  chat: panel('chat'),
  controls: panel('controls'),
  attention: panel('attention'),
  tabs: panel('tabs'),
}));

/** The panels in each top-level column of the stage, in order. */
function columns(html: string): string[][] {
  const doc = html.replace(/^<div[^>]*>/, '').replace(/<\/div>$/, '');
  const out: string[][] = [];
  let depth = 0;
  let current: string[] | null = null;
  for (const match of doc.matchAll(/<(\/?)(div|section)([^>]*)>/g)) {
    const [, closing, tag, attrs] = match;
    const name = (attrs ?? '').match(/data-panel="(\w+)"/)?.[1] ?? '';
    if (tag === 'section' && !closing) {
      if (depth === 0) out.push([name]);
      else current?.push(name);
      continue;
    }
    if (tag !== 'div') continue;
    if (closing) {
      depth -= 1;
      if (depth === 0 && current) { out.push(current); current = null; }
    } else {
      if (depth === 0) current = [];
      depth += 1;
    }
  }
  return out;
}

describe('DashboardStage', () => {
  test('three columns: chat, then a wrapper whose grid puts controls on the right', () => {
    const html = render('three-column');
    expect(html).toContain('stage stage--three');
    expect(html).toContain('col-stack stage-rest');
    // Controls first: `.stage-rest > :nth-child(1)` is the right-hand Live controls column.
    expect(columns(html)).toEqual([['chat'], ['controls', 'attention', 'tabs']]);
  });

  test('two columns keep the old arrangement: chat | controls, attention, tabs', () => {
    const html = render('two-column');
    expect(html).toContain('stage stage--cockpit');
    expect(html).not.toContain('stage--three');
    expect(columns(html)).toEqual([['chat'], ['controls', 'attention', 'tabs']]);
  });

  test('every layout is the same element tree, so a resize or the switch remounts no panel', () => {
    const shape = (layout: DashboardLayout) => render(layout).replace(/ (class|data-layout)="[^"]*"/g, '');
    expect(shape('three-column')).toBe(shape('two-column'));
    expect(shape('classic')).toBe(shape('two-column'));
  });

  test('classic is the old arrangement, markup for markup', () => {
    const classic = render('classic');
    expect(classic.replace(' data-layout="classic"', '')).toBe(
      '<div class="stage stage--cockpit"><section data-panel="chat">chat</section>'
      + '<div class="col-stack attention-stack with-controls"><section data-panel="controls">controls</section>'
      + '<section data-panel="attention">attention</section><section data-panel="tabs">tabs</section></div></div>',
    );
  });
});

describe('ClassicLayoutToggle', () => {
  test('is a labelled checkbox reflecting the setting', () => {
    const off = renderToStaticMarkup(React.createElement(ClassicLayoutToggle, { checked: false, onChange: () => {} }));
    const on = renderToStaticMarkup(React.createElement(ClassicLayoutToggle, { checked: true, onChange: () => {} }));
    expect(off).toContain('Classic layout');
    expect(off).toContain('type="checkbox"');
    expect(off).not.toContain('checked=""');
    expect(on).toContain('checked=""');
  });
});
