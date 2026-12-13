import { describe, expect, test } from 'bun:test';
import type { TemplateContext } from '../shared/api';
import { fitCommandList, renderActionTemplate, TWITCH_MESSAGE_MAX_LENGTH, type CommandsResolver } from './actionTemplates';

const list = (...commands: string[]): CommandsResolver => () => commands;

/** `count` distinct commands of a fixed width: !cmd001, !cmd002, … (7 chars each). */
function many(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `!cmd${String(index + 1).padStart(3, '0')}`);
}

describe('{commands}', () => {
  test('renders the list joined with commas', () => {
    expect(renderActionTemplate('@{actor} you can use: {commands}', { actor: 'Ada' }, undefined, list('!lurk', '!quote', '!so')))
      .toBe('@Ada you can use: !lurk, !quote, !so');
  });

  test('renders empty with nothing available, and with no resolver at all', () => {
    expect(renderActionTemplate('[{commands}]', {}, undefined, list())).toBe('[]');
    expect(renderActionTemplate('[{commands}]', {})).toBe('[]');
  });

  test('asks the resolver with the invocation context (the invoking viewer)', () => {
    const seen: TemplateContext[] = [];
    const context: TemplateContext = { actor: 'Mo', login: 'mo', roles: ['mod'] };
    renderActionTemplate('{commands}', context, undefined, ctx => { seen.push(ctx); return ['!so']; });
    expect(seen).toEqual([context]);
  });

  test('a template without {commands} never calls the resolver', () => {
    let calls = 0;
    renderActionTemplate('hi {actor}', { actor: 'Ada' }, undefined, () => { calls += 1; return []; });
    expect(calls).toBe(0);
  });

  test('a list that would push the message past 500 characters is cut by whole entries, with a count', () => {
    const commands = many(80); // 80 × "!cmdNNN" + ", " ≈ 718 characters: too long
    const message = renderActionTemplate('@{actor} you can use: {commands}', { actor: 'Ada' }, undefined, list(...commands));

    expect(message.length).toBeLessThanOrEqual(TWITCH_MESSAGE_MAX_LENGTH);
    const match = /^@Ada you can use: (.*) … and (\d+) more$/.exec(message);
    expect(match).not.toBeNull();
    const shown = match![1]!.split(', ');
    // Whole entries only, in order, and the count covers exactly the rest.
    expect(shown).toEqual(commands.slice(0, shown.length));
    expect(shown.length + Number(match![2])).toBe(commands.length);
    // As many as fit: one more entry would have gone over.
    const oneMore = `@Ada you can use: ${commands.slice(0, shown.length + 1).join(', ')} … and ${commands.length - shown.length - 1} more`;
    expect(oneMore.length).toBeGreaterThan(TWITCH_MESSAGE_MAX_LENGTH);
  });

  test('the budget counts the rest of the rendered message, viewer text included', () => {
    const commands = many(40); // 40 × 7 + 39 × 2 = 358 characters
    const short = renderActionTemplate('{commands}', {}, undefined, list(...commands));
    expect(short).toBe(commands.join(', '));

    // A 200-character {input} leaves too little room for all 40.
    const long = renderActionTemplate('{input} {commands}', { input: 'x'.repeat(200) }, undefined, list(...commands));
    expect(long.length).toBeLessThanOrEqual(TWITCH_MESSAGE_MAX_LENGTH);
    expect(long).toMatch(/ … and \d+ more$/);
  });

  test('a list that fits exactly is left whole', () => {
    const prefix = 'x'.repeat(TWITCH_MESSAGE_MAX_LENGTH - '!a, !b'.length);
    expect(renderActionTemplate(`${prefix}{commands}`, {}, undefined, list('!a', '!b'))).toBe(`${prefix}!a, !b`);
  });

  test('is single-pass: viewer text that looks like {commands} is not expanded', () => {
    expect(renderActionTemplate('{input} / {commands}', { input: '{commands}' }, undefined, list('!lurk')))
      .toBe('{commands} / !lurk');
  });

  test('other tokens around it still render as before', () => {
    expect(renderActionTemplate('{actor} {typo} {counter:deaths} {commands}', { actor: 'Ada' }, key => (key === 'deaths' ? 3 : undefined), list('!lurk')))
      .toBe('Ada {typo} 3 !lurk');
  });
});

describe('fitCommandList', () => {
  test('the whole list when it fits, empty for none', () => {
    expect(fitCommandList(['!a', '!b'], 100)).toBe('!a, !b');
    expect(fitCommandList([], 0)).toBe('');
  });

  test('cuts whole entries and ends with "… and N more"', () => {
    expect(fitCommandList(['!alpha', '!beta', '!gamma', '!delta'], 26)).toBe('!alpha, !beta … and 2 more');
  });

  test('with no room for even one entry, only the count is left', () => {
    expect(fitCommandList(['!alpha', '!beta'], 5)).toBe('… and 2 more');
  });
});
