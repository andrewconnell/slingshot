import type { CallToolResult } from '@modelcontextprotocol/server';
import { ApiFailure } from '../service/errors';

// The name of a thrown value, safe to log: never its message.
export function errorName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

// A tool's success: a one-line summary, then the data as JSON text for
// clients that ignore structured content, then the data itself. With
// jsonText false the JSON text is left out, for a result too large to
// send twice (an image as a data URL).
export function toolResult(
  summary: string,
  data: Record<string, unknown>,
  options: { jsonText?: boolean } = {},
): CallToolResult {
  const content: CallToolResult['content'] = [{ type: 'text', text: summary }];
  if (options.jsonText ?? true) {
    content.push({ type: 'text', text: JSON.stringify(data) });
  }
  return { content, structuredContent: data };
}

// A tool's refusal, with the same code and message the REST API uses.
export function toolError(code: string, message: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `${code}: ${message}` }],
    structuredContent: { error: { code, message } },
  };
}

// Runs a tool's work. A thrown ApiFailure becomes its tool error; any
// other error a generic one, logged with the tool and error names only,
// because its message may carry a token or other input.
export async function runTool(
  tool: string,
  work: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof ApiFailure) {
      return toolError(err.code, err.message);
    }
    console.error('mcp tool failed', { tool, error: errorName(err) });
    return toolError('internal_error', 'Something went wrong.');
  }
}

// A count with its noun: `1 link`, `2 links`.
export function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}
