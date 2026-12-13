// The view side of the MCP Apps postMessage protocol (SEP-1865,
// 2026-01-26): JSON-RPC 2.0 between the view's iframe and its host.
// It speaks only the messages the views need; ext-apps' App would pull
// zod and the MCP client into every view. apps/test/
// bridge-conformance.test.ts checks it against the official AppBridge.
//
// Everything from the host is unknown and narrowed. Nothing here throws
// at the host: callTool always resolves to a ToolOutcome, and messages
// of an unexpected shape are ignored.
import { isObj } from './narrow';

export const PROTOCOL_VERSION = '2026-01-26';
export const REQUEST_TIMEOUT_MS = 60000;

const TIMEOUT_MESSAGE = 'The host did not answer.';
const RPC_ERROR_MESSAGE = 'The host returned an error.';
const SEND_ERROR_MESSAGE = 'The view could not send the request.';

export interface BridgeIo {
  post(message: unknown): void;
  subscribe(listener: (data: unknown) => void): () => void;
}

/** Talks to the host as the parent window; ignores any other sender. */
export function windowIo(win: Window): BridgeIo {
  return {
    post(message) {
      win.parent.postMessage(message, '*');
    },
    subscribe(listener) {
      const handler = (event: MessageEvent): void => {
        if (event.source === win.parent) listener(event.data);
      };
      win.addEventListener('message', handler);
      return () => win.removeEventListener('message', handler);
    },
  };
}

export type ToolOutcome =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: string; message: string };

function failure(code: string, message: string): ToolOutcome {
  return { ok: false, code, message };
}

function firstText(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  for (const item of content as unknown[]) {
    if (isObj(item) && item.type === 'text' && typeof item.text === 'string') return item.text;
  }
  return null;
}

/** Narrows a CallToolResult (a tools/call result or a tool-result notification). */
export function toolOutcomeOf(result: unknown): ToolOutcome {
  if (!isObj(result)) return failure('bad_result', 'The tool returned an unexpected result.');
  const structured = result.structuredContent;
  if (result.isError === true) {
    const error = isObj(structured) ? structured.error : undefined;
    if (isObj(error) && typeof error.code === 'string' && typeof error.message === 'string') {
      return failure(error.code, error.message);
    }
    return failure('tool_error', firstText(result.content) ?? 'The tool returned an error.');
  }
  return { ok: true, data: isObj(structured) ? structured : {} };
}

export interface HostContext {
  theme?: 'light' | 'dark';
  variables?: Record<string, string>;
}

// Keeps only a light or dark theme and the CSS custom properties
// (`--*` keys with string values) of styles.variables.
function hostContextOf(value: unknown): HostContext {
  const ctx: HostContext = {};
  if (!isObj(value)) return ctx;
  if (value.theme === 'light' || value.theme === 'dark') ctx.theme = value.theme;
  const styles = value.styles;
  if (isObj(styles) && isObj(styles.variables)) {
    const variables: Record<string, string> = {};
    for (const [key, v] of Object.entries(styles.variables)) {
      if (key.startsWith('--') && typeof v === 'string') variables[key] = v;
    }
    ctx.variables = variables;
  }
  return ctx;
}

export interface Bridge {
  connect(): Promise<HostContext>;
  /** Never rejects; a call with no answer in time ends as `timeout`. */
  callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<ToolOutcome>;
  notifySize(height: number): void;
  onToolInput(cb: (args: Record<string, unknown>) => void): void;
  onToolResult(cb: (outcome: ToolOutcome) => void): void;
  onHostContext(cb: (ctx: HostContext) => void): void;
  onTeardown(cb: () => void): void;
}

type Reply =
  | { kind: 'result'; result: unknown }
  | { kind: 'error'; message: string }
  | { kind: 'timeout' };

function replyOf(message: Record<string, unknown>): Reply {
  if ('error' in message) {
    const error = message.error;
    const text =
      isObj(error) && typeof error.message === 'string' ? error.message : RPC_ERROR_MESSAGE;
    return { kind: 'error', message: text };
  }
  return { kind: 'result', result: message.result };
}

export function createBridge(io: BridgeIo, appName: string): Bridge {
  let nextId = 1;
  const pending = new Map<number, (reply: Reply) => void>();
  const inputCallbacks: ((args: Record<string, unknown>) => void)[] = [];
  const resultCallbacks: ((outcome: ToolOutcome) => void)[] = [];
  const contextCallbacks: ((ctx: HostContext) => void)[] = [];
  const teardownCallbacks: (() => void)[] = [];

  // Posts a message; false when posting throws (for example a
  // DataCloneError), so nothing here throws at the caller or the host.
  function send(message: Record<string, unknown>): boolean {
    try {
      io.post(message);
      return true;
    } catch {
      return false;
    }
  }

  function request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<Reply> {
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ kind: 'timeout' });
      }, timeoutMs);
      const settle = (reply: Reply): void => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(reply);
      };
      pending.set(id, settle);
      if (!send({ jsonrpc: '2.0', id, method, params })) {
        settle({ kind: 'error', message: SEND_ERROR_MESSAGE });
      }
    });
  }

  function notify(method: string, params: Record<string, unknown>): void {
    send({ jsonrpc: '2.0', method, params });
  }

  function emitResult(outcome: ToolOutcome): void {
    for (const cb of resultCallbacks) cb(outcome);
  }

  function onHostRequest(id: string | number, method: string): void {
    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
    } else if (method === 'ui/resource-teardown') {
      for (const cb of teardownCallbacks) {
        // a failing callback must not keep the host waiting for the answer
        try {
          cb();
        } catch {
          // ignored: the view is going away
        }
      }
      send({ jsonrpc: '2.0', id, result: {} });
    } else {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    }
  }

  function onHostNotification(method: string, params: unknown): void {
    switch (method) {
      case 'ui/notifications/tool-input': {
        const args = isObj(params) && isObj(params.arguments) ? params.arguments : {};
        for (const cb of inputCallbacks) cb(args);
        break;
      }
      case 'ui/notifications/tool-result':
        emitResult(toolOutcomeOf(params));
        break;
      case 'ui/notifications/tool-cancelled':
        emitResult(failure('cancelled', 'The tool call was cancelled.'));
        break;
      case 'ui/notifications/host-context-changed': {
        const ctx = hostContextOf(params);
        for (const cb of contextCallbacks) cb(ctx);
        break;
      }
      // any other notification (tool-input-partial and later
      // additions) is not needed by the views
    }
  }

  io.subscribe((data) => {
    if (!isObj(data) || data.jsonrpc !== '2.0') return;
    const { id, method } = data;
    if (typeof method === 'string') {
      if (typeof id === 'string' || typeof id === 'number') onHostRequest(id, method);
      else onHostNotification(method, data.params);
      return;
    }
    if (typeof id !== 'number') return;
    pending.get(id)?.(replyOf(data));
  });

  return {
    async connect() {
      const reply = await request(
        'ui/initialize',
        {
          protocolVersion: PROTOCOL_VERSION,
          appInfo: { name: appName, version: '1' },
          appCapabilities: { availableDisplayModes: ['inline'] },
        },
        REQUEST_TIMEOUT_MS,
      );
      if (reply.kind === 'timeout') throw new Error(TIMEOUT_MESSAGE);
      if (reply.kind === 'error') throw new Error(reply.message);
      notify('ui/notifications/initialized', {});
      return hostContextOf(isObj(reply.result) ? reply.result.hostContext : undefined);
    },
    async callTool(name, args, timeoutMs = REQUEST_TIMEOUT_MS) {
      const reply = await request('tools/call', { name, arguments: args }, timeoutMs);
      if (reply.kind === 'timeout') return failure('timeout', TIMEOUT_MESSAGE);
      if (reply.kind === 'error') return failure('rpc_error', reply.message);
      return toolOutcomeOf(reply.result);
    },
    notifySize(height) {
      notify('ui/notifications/size-changed', { height });
    },
    onToolInput(cb) {
      inputCallbacks.push(cb);
    },
    onToolResult(cb) {
      resultCallbacks.push(cb);
    },
    onHostContext(cb) {
      contextCallbacks.push(cb);
    },
    onTeardown(cb) {
      teardownCallbacks.push(cb);
    },
  };
}
