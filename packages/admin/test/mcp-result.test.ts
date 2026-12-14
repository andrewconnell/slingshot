import { describe, expect, it } from 'vitest';
import { plural, runTool, toolError, toolResult } from '../src/mcp/result';
import { ApiFailure } from '../src/service/errors';
import { captureLogs } from './helpers/fetch-mock';

describe('toolResult', () => {
  it('carries a summary, the data as text, and the data as structured content', () => {
    expect(toolResult('Hi', { a: 1 })).toEqual({
      content: [
        { type: 'text', text: 'Hi' },
        { type: 'text', text: '{"a":1}' },
      ],
      structuredContent: { a: 1 },
    });
  });

  it('leaves out the JSON text when asked', () => {
    expect(toolResult('Hi', { a: 1 }, { jsonText: false })).toEqual({
      content: [{ type: 'text', text: 'Hi' }],
      structuredContent: { a: 1 },
    });
  });
});

describe('toolError', () => {
  it('is an error result with the code and message', () => {
    expect(toolError('slug_taken', 'x')).toEqual({
      isError: true,
      content: [{ type: 'text', text: 'slug_taken: x' }],
      structuredContent: { error: { code: 'slug_taken', message: 'x' } },
    });
  });
});

describe('runTool', () => {
  it('returns the work result', async () => {
    const result = toolResult('ok', {});
    expect(await runTool('t', async () => result)).toBe(result);
  });

  it('answers a thrown ApiFailure with its code and message', async () => {
    const result = await runTool('t', async () => {
      throw new ApiFailure(409, 'conflict', 'm');
    });
    expect(result).toEqual(toolError('conflict', 'm'));
  });

  it('unexpected errors are generic and log no message', async () => {
    const logs = captureLogs();
    const result = await runTool('whoami', async () => {
      throw new TypeError('slt_' + 'A'.repeat(43));
    });
    expect(result).toEqual(toolError('internal_error', 'Something went wrong.'));
    expect(logs.text()).toContain('mcp tool failed');
    expect(logs.text()).toContain('whoami');
    expect(logs.text()).toContain('TypeError');
    expect(logs.text()).not.toContain('slt_');
  });

  it('names a thrown non-Error value without its content', async () => {
    const logs = captureLogs();
    const result = await runTool('whoami', async () => {
      throw 'slt_secret';
    });
    expect(result).toEqual(toolError('internal_error', 'Something went wrong.'));
    expect(logs.text()).toContain('mcp tool failed');
    expect(logs.text()).not.toContain('slt_');
  });
});

describe('plural', () => {
  it.each([
    [1, '1 link'],
    [0, '0 links'],
    [2, '2 links'],
  ])('%i → %s', (n, expected) => {
    expect(plural(n, 'link')).toBe(expected);
  });
});
