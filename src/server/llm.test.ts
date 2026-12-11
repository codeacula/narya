import { describe, expect, test } from 'bun:test';
import { settingsSection } from '../client/pages/settings/sections';
import { extractResponseText, LLM_DISABLED_MESSAGE, LLM_UNCONFIGURED_MESSAGE } from './llm';

describe('why an AI step did not run', () => {
  test('names the settings page by its rail label', () => {
    const where = `in the ${settingsSection('ai').label} settings`;
    expect(LLM_DISABLED_MESSAGE).toContain(where);
    expect(LLM_UNCONFIGURED_MESSAGE).toContain(where);
  });
});

describe('extractResponseText', () => {
  test('uses the top-level output_text shortcut', () => {
    expect(extractResponseText({ output_text: 'hello there' })).toBe('hello there');
  });

  test('reads output[] parts with type output_text', () => {
    const data = { output: [{ type: 'message', content: [{ type: 'output_text', text: 'from output_text' }] }] };
    expect(extractResponseText(data)).toBe('from output_text');
  });

  test('reads output[] parts with type text (thinking models)', () => {
    const data = { output: [{ content: [{ type: 'text', text: 'from text part' }] }] };
    expect(extractResponseText(data)).toBe('from text part');
  });

  test('falls back to chat-completions choices[].message.content', () => {
    const data = { choices: [{ message: { content: 'chat completion reply' } }] };
    expect(extractResponseText(data)).toBe('chat completion reply');
  });

  test('strips <think>...</think> reasoning blocks', () => {
    expect(extractResponseText({ output_text: '<think>secret reasoning</think>visible answer' })).toBe('visible answer');
  });

  test('returns empty string when no usable content is present', () => {
    expect(extractResponseText({})).toBe('');
    expect(extractResponseText({ output_text: '   ' })).toBe('');
  });
});
