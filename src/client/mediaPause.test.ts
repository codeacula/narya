import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MEDIA_QUEUE_ID, type PlaybackQueuesState, type PlaybackQueueView } from '../shared/api';
import {
  MEDIA_PAUSE_LABEL,
  MEDIA_RESUME_LABEL,
  mediaPauseLabel,
  mediaPausedForBreak,
  mediaPausedLine,
  mediaQueueOf,
  mediaToggleCommand,
} from './mediaPause';

function queue(id: string, name: string, paused = false, waiting = 0): PlaybackQueueView {
  return {
    id,
    name,
    position: 0,
    paused,
    heldByStopAll: false,
    maxWaiting: null,
    current: null,
    waiting: Array.from({ length: waiting }, (_, index) => ({ id: `${id}-${index}` }) as never),
    waitingForVideo: false,
    history: [],
    createdAt: '',
    updatedAt: '',
  };
}

describe('Pause/Resume Media queue', () => {
  test('it is named for what a press does', () => {
    expect(MEDIA_PAUSE_LABEL).toBe('Pause Media queue');
    expect(MEDIA_RESUME_LABEL).toBe('Resume Media queue');
    expect(mediaPauseLabel(false)).toBe('Pause Media queue');
    expect(mediaPauseLabel(true)).toBe('Resume Media queue');
  });

  test('the toggle pauses a playing Media queue and resumes a paused one, and does nothing while unknown', () => {
    expect(mediaToggleCommand(false)).toEqual({ kind: 'pause', queueId: MEDIA_QUEUE_ID });
    expect(mediaToggleCommand(true)).toEqual({ kind: 'resume', queueId: MEDIA_QUEUE_ID });
    expect(mediaToggleCommand(null)).toBeNull();
  });

  test('it acts on the queue with the Media id, whatever it is called now', () => {
    const state: PlaybackQueuesState = { queues: [queue('alerts', 'Alerts'), queue(MEDIA_QUEUE_ID, 'Clips & sounds', true, 2)] };
    expect(mediaQueueOf(state)?.name).toBe('Clips & sounds');
    expect(mediaQueueOf({ queues: [queue('alerts', 'Media')] })).toBeNull();
  });

  test('says how many redeems the pause is holding', () => {
    expect(mediaPausedLine(0)).toBe('Media queue paused');
    expect(mediaPausedLine(3)).toBe('Media queue paused · 3 waiting');
  });

  test('the break reads unknown as unknown, and a missing Media queue as not paused', () => {
    expect(mediaPausedForBreak({ status: 'loading', exists: false, paused: null })).toBeNull();
    expect(mediaPausedForBreak({ status: 'failed', exists: false, paused: null })).toBeNull();
    expect(mediaPausedForBreak({ status: 'loaded', exists: true, paused: true })).toBe(true);
    expect(mediaPausedForBreak({ status: 'loaded', exists: true, paused: false })).toBe(false);
    expect(mediaPausedForBreak({ status: 'loaded', exists: false, paused: null })).toBe(false);
  });
});

/**
 * The master media mute (its old label, and the "media commands" it dropped) is gone;
 * the control is Pause/Resume Media queue, which holds them. No source shows the old
 * words any more. Comments may still say where the control came from.
 */
const SRC = join(import.meta.dir, '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

function copyLines(text: string): string[] {
  return text.split('\n').filter(line => !/^\s*(\/\/|\*|\/\*|\{\/\*|--)/.test(line));
}

const OLD_WORDING = [/mute\s+media/i, /media commands? (are )?muted/i, /\bmedia commands?\b/i, /MEDIA_MUTE_LABEL|MEDIA_COMMAND_LABEL/, /Quick[- ]Disable/i];

describe('the old media mute wording is gone', () => {
  test('no client, server or shared source shows it', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      for (const line of copyLines(readFileSync(file, 'utf8'))) {
        for (const pattern of OLD_WORDING) {
          if (pattern.test(line)) offenders.push(`${file.slice(SRC.length + 1)}: ${line.trim().slice(0, 100)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test('Live controls, the tablet and the break sheet use the shared names', () => {
    const client = import.meta.dir;
    for (const file of ['ui/panels/ControlsPanel.tsx', 'pages/Tablet.tsx']) {
      expect(readFileSync(join(client, file), 'utf8')).toContain('mediaPauseLabel(');
    }
    expect(readFileSync(join(client, 'tabletBreak.tsx'), 'utf8')).toContain('{MEDIA_PAUSE_LABEL} while away');
  });
});
