import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { breakStatusLine } from '../tabletBreak';
import { AD_RUNNING, adGaugeSub, RUN_AD_ARMED_TITLE, RUN_AD_IDLE_TITLE, runAdButtonText, tabletAdLine } from './statBarText';

// One set of ad words on every surface: "Run ad" on the button, "next ad in …" for a
// coming one, "ad running" for one that is on now. A running ad was also "ad break
// running" on the tablet's break sheet, and the button's tooltip said "3 minute ad break".

describe('tabletAdLine (the tablet top bar)', () => {
  test('a coming ad reads "next ad in …"', () => {
    expect(tabletAdLine({ mode: 'next', seconds: 16 * 60 + 56 })).toBe('next ad in 16m');
    expect(tabletAdLine({ mode: 'next', seconds: 45 })).toBe('next ad in 45s');
  });

  test('a running ad and the pre-roll window count down', () => {
    expect(tabletAdLine({ mode: 'active', seconds: 161 })).toBe('ad running · 2:41 left');
    expect(tabletAdLine({ mode: 'preroll', seconds: 180 })).toBe('pre-roll off · 3m left');
  });

  test('nothing known is no line at all', () => {
    expect(tabletAdLine(null)).toBeNull();
  });
});

describe('a running ad has one name', () => {
  test('the status bar, the tablet top bar and the break sheet all say AD_RUNNING', () => {
    expect(AD_RUNNING).toBe('ad running');
    expect(adGaugeSub({
      mode: 'active',
      adScheduleStatus: 'available',
      adScheduleError: null,
      adBreakDurationSeconds: null,
      snoozeCount: null,
    }).text).toBe(AD_RUNNING);
    expect(tabletAdLine({ mode: 'active', seconds: 30 })?.startsWith(`${AD_RUNNING} · `)).toBe(true);
    expect(breakStatusLine({ paused: true, pausedForBreak: true, waiting: 0, adRunning: true }))
      .toBe(`Media queue paused while away · ${AD_RUNNING}`);
    expect(breakStatusLine({ paused: null, pausedForBreak: false, waiting: 0, adRunning: true })).toBe(AD_RUNNING);
  });

  test('the Run ad tooltips use the button\'s words', () => {
    expect(runAdButtonText({ busy: false, armed: true })).toBe('Run 3m ad?');
    expect(RUN_AD_IDLE_TITLE).toBe('Run a 3m ad (press twice)');
    expect(RUN_AD_ARMED_TITLE).toBe('Press again to run a 3m ad');
  });

  test('no client copy still says "ad break running" or "3 minute ad break"', () => {
    const root = join(import.meta.dir, '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) { walk(path); continue; }
        if (!/\.(ts|tsx)$/.test(name) || /\.test\.(ts|tsx)$/.test(name)) continue;
        readFileSync(path, 'utf8').split('\n').forEach((line, i) => {
          if (/ad break running|3 minute ad break/i.test(line)) offenders.push(`${path}:${i + 1}`);
        });
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
  });
});
