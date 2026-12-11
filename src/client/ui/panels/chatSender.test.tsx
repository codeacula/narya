import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatInput } from './Chat';

// UX review #8: the composer's "send as" select read "user" / "bot". The operator
// reads "as codeacula" / "as bot"; the values the server gets stay user / bot.

const render = (channel: string) => renderToStaticMarkup(React.createElement(ChatInput, { channel }));

const options = (html: string) =>
  [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map(m => [m[1], m[2]]);

describe('ChatInput sender select', () => {
  test('names the channel account and the bot, values unchanged', () => {
    expect(options(render('codeacula'))).toEqual([
      ['user', 'as codeacula'],
      ['bot', 'as bot'],
    ]);
  });

  test('before the channel is known, the first choice is "as you"', () => {
    expect(options(render(''))).toEqual([
      ['user', 'as you'],
      ['bot', 'as bot'],
    ]);
  });

  test('never the bare "user" / "bot" labels', () => {
    for (const [, label] of options(render('codeacula'))) {
      expect(label).not.toMatch(/^(user|bot)$/);
    }
  });
});
