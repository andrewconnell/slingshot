import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type BridgeIo,
  createBridge,
  PROTOCOL_VERSION,
  REQUEST_TIMEOUT_MS,
  type ToolOutcome,
  toolOutcomeOf,
  windowIo,
} from '../shared/bridge';

// An in-memory BridgeIo: `sent` holds what the view posted, and
// `deliver` hands a message to the view as the host would.
function memoryIo(): { io: BridgeIo; sent: unknown[]; deliver(message: unknown): void } {
  const sent: unknown[] = [];
  const listeners = new Set<(data: unknown) => void>();
  return {
    io: {
      post: (message) => {
        sent.push(message);
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    sent,
    deliver: (message) => {
      for (const listener of listeners) listener(message);
    },
  };
}

const INIT_RESULT = {
  protocolVersion: PROTOCOL_VERSION,
  hostInfo: { name: 'host', version: '1' },
  hostCapabilities: {},
};

// Connects a bridge and answers its ui/initialize; returns the parts.
async function connected(appName = 'test-view') {
  const mem = memoryIo();
  const bridge = createBridge(mem.io, appName);
  const ready = bridge.connect();
  mem.deliver({ jsonrpc: '2.0', id: 1, result: INIT_RESULT });
  await ready;
  mem.sent.length = 0;
  return { ...mem, bridge };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('connect', () => {
  it('sends ui/initialize with the exact params', () => {
    const { io, sent } = memoryIo();
    void createBridge(io, 'stats').connect();
    expect(sent).toEqual([
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'ui/initialize',
        params: {
          protocolVersion: '2026-01-26',
          appInfo: { name: 'stats', version: '1' },
          appCapabilities: { availableDisplayModes: ['inline'] },
        },
      },
    ]);
    expect(PROTOCOL_VERSION).toBe('2026-01-26');
  });

  it('resolves the narrowed host context and sends initialized only after the result', async () => {
    const { io, sent, deliver } = memoryIo();
    const ready = createBridge(io, 'v').connect();
    expect(sent).toHaveLength(1);
    deliver({
      jsonrpc: '2.0',
      id: 1,
      result: {
        ...INIT_RESULT,
        hostContext: {
          theme: 'dark',
          locale: 'en-US',
          styles: {
            variables: { '--color-text-primary': '#fff', color: 'red', '--font-size': 3 },
          },
        },
      },
    });
    await expect(ready).resolves.toEqual({
      theme: 'dark',
      variables: { '--color-text-primary': '#fff' },
    });
    expect(sent[1]).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/initialized',
      params: {},
    });
    expect(sent).toHaveLength(2);
  });

  it('accepts the light theme', async () => {
    const { io, deliver } = memoryIo();
    const ready = createBridge(io, 'v').connect();
    deliver({ jsonrpc: '2.0', id: 1, result: { hostContext: { theme: 'light' } } });
    await expect(ready).resolves.toEqual({ theme: 'light' });
  });

  it.each([
    ['no hostContext', { ...INIT_RESULT }],
    ['a hostContext that is not an object', { hostContext: 'dark' }],
    ['an unknown theme and no styles', { hostContext: { theme: 'sepia' } }],
    ['styles that are not an object', { hostContext: { styles: 'x' } }],
    ['variables that are not an object', { hostContext: { styles: { variables: ['--a'] } } }],
    ['a result that is not an object', 'ok'],
  ])('resolves an empty context for %s', async (_name, result) => {
    const { io, deliver } = memoryIo();
    const ready = createBridge(io, 'v').connect();
    deliver({ jsonrpc: '2.0', id: 1, result });
    await expect(ready).resolves.toEqual({});
  });

  it('keeps an empty variables object when the host sends styles without usable ones', async () => {
    const { io, deliver } = memoryIo();
    const ready = createBridge(io, 'v').connect();
    deliver({ jsonrpc: '2.0', id: 1, result: { hostContext: { styles: { variables: { a: 'b' } } } } });
    await expect(ready).resolves.toEqual({ variables: {} });
  });

  it('rejects on a JSON-RPC error and sends no initialized', async () => {
    const { io, sent, deliver } = memoryIo();
    const ready = createBridge(io, 'v').connect();
    deliver({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'bad version' } });
    await expect(ready).rejects.toThrow('bad version');
    expect(sent).toHaveLength(1);
  });

  it('rejects when the host never answers', async () => {
    const { io, sent } = memoryIo();
    const ready = createBridge(io, 'v').connect();
    const settled = expect(ready).rejects.toThrow('The host did not answer.');
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
    await settled;
    expect(sent).toHaveLength(1);
    expect(REQUEST_TIMEOUT_MS).toBe(60000);
  });
});

describe('callTool', () => {
  it('sends tools/call with the name and arguments, numbering requests 1, 2, …', async () => {
    const { bridge, sent } = await connected();
    void bridge.callTool('get_stats', { tag: 't' });
    void bridge.callTool('get_link', {});
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_stats', arguments: { tag: 't' } } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_link', arguments: {} } },
    ]);
  });

  it('resolves a result as ok with its structured content', async () => {
    const { bridge, deliver } = await connected();
    const outcome = bridge.callTool('get_stats', {});
    deliver({
      jsonrpc: '2.0',
      id: 2,
      result: { content: [{ type: 'text', text: 'ok' }], structuredContent: { total: 5 } },
    });
    await expect(outcome).resolves.toEqual({ ok: true, data: { total: 5 } });
  });

  it('resolves a structured isError result with its code and message', async () => {
    const { bridge, deliver } = await connected();
    const outcome = bridge.callTool('update_link', {});
    deliver({
      jsonrpc: '2.0',
      id: 2,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'slug_taken: That slug is taken.' }],
        structuredContent: { error: { code: 'slug_taken', message: 'That slug is taken.' } },
      },
    });
    await expect(outcome).resolves.toEqual({
      ok: false,
      code: 'slug_taken',
      message: 'That slug is taken.',
    });
  });

  it('resolves a text-only isError result as tool_error', async () => {
    const { bridge, deliver } = await connected();
    const outcome = bridge.callTool('update_link', {});
    deliver({
      jsonrpc: '2.0',
      id: 2,
      result: { isError: true, content: [{ type: 'text', text: 'Input validation error: x' }] },
    });
    await expect(outcome).resolves.toEqual({
      ok: false,
      code: 'tool_error',
      message: 'Input validation error: x',
    });
  });

  it('resolves a JSON-RPC error as rpc_error', async () => {
    const { bridge, deliver } = await connected();
    const outcome = bridge.callTool('nope', {});
    deliver({ jsonrpc: '2.0', id: 2, error: { code: -32601, message: 'Unknown tool' } });
    await expect(outcome).resolves.toEqual({ ok: false, code: 'rpc_error', message: 'Unknown tool' });
  });

  it('resolves a JSON-RPC error without a message as rpc_error with a fixed message', async () => {
    const { bridge, deliver } = await connected();
    const outcome = bridge.callTool('nope', {});
    deliver({ jsonrpc: '2.0', id: 2, error: 'boom' });
    await expect(outcome).resolves.toEqual({
      ok: false,
      code: 'rpc_error',
      message: 'The host returned an error.',
    });
  });

  it('resolves timeout after 60 s without an answer, and ignores a late answer', async () => {
    const { bridge, deliver } = await connected();
    let outcome: ToolOutcome | undefined;
    void bridge.callTool('get_stats', {}).then((o) => {
      outcome = o;
    });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(outcome).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toEqual({ ok: false, code: 'timeout', message: 'The host did not answer.' });
    expect(() => deliver({ jsonrpc: '2.0', id: 2, result: { structuredContent: {} } })).not.toThrow();
    expect(outcome).toEqual({ ok: false, code: 'timeout', message: 'The host did not answer.' });
  });

  it('takes a longer timeout for a slow call', async () => {
    const { bridge, deliver } = await connected();
    let outcome: ToolOutcome | undefined;
    void bridge.callTool('bulk_confirm', {}, 180000).then((o) => {
      outcome = o;
    });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);
    expect(outcome).toBeUndefined();
    deliver({ jsonrpc: '2.0', id: 2, result: { structuredContent: { applied: 1 } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toEqual({ ok: true, data: { applied: 1 } });
  });

  it('settles each request by its own id', async () => {
    const { bridge, deliver } = await connected();
    const first = bridge.callTool('a', {});
    const second = bridge.callTool('b', {});
    deliver({ jsonrpc: '2.0', id: 3, result: { structuredContent: { n: 3 } } });
    deliver({ jsonrpc: '2.0', id: 2, result: { structuredContent: { n: 2 } } });
    await expect(first).resolves.toEqual({ ok: true, data: { n: 2 } });
    await expect(second).resolves.toEqual({ ok: true, data: { n: 3 } });
  });
});

describe('notifySize', () => {
  it('sends ui/notifications/size-changed with the height', async () => {
    const { bridge, sent } = await connected();
    bridge.notifySize(300);
    expect(sent).toEqual([
      { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 300 } },
    ]);
  });
});

describe('host requests', () => {
  it('answers ping with an empty result', async () => {
    const { deliver, sent } = await connected();
    deliver({ jsonrpc: '2.0', id: 7, method: 'ping' });
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 7, result: {} }]);
  });

  it('runs the teardown callbacks before answering ui/resource-teardown', async () => {
    const { bridge, deliver, sent } = await connected();
    const seen: number[] = [];
    bridge.onTeardown(() => seen.push(sent.length));
    bridge.onTeardown(() => seen.push(sent.length));
    deliver({ jsonrpc: '2.0', id: 'td-1', method: 'ui/resource-teardown', params: { reason: 'x' } });
    expect(seen).toEqual([0, 0]);
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 'td-1', result: {} }]);
  });

  it('answers ui/resource-teardown even when a teardown callback throws', async () => {
    const { bridge, deliver, sent } = await connected();
    const later = vi.fn();
    bridge.onTeardown(() => {
      throw new Error('teardown');
    });
    bridge.onTeardown(later);
    expect(() => deliver({ jsonrpc: '2.0', id: 4, method: 'ui/resource-teardown', params: {} })).not.toThrow();
    expect(later).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([{ jsonrpc: '2.0', id: 4, result: {} }]);
  });

  it('answers any other host request with Method not found', async () => {
    const { deliver, sent } = await connected();
    deliver({ jsonrpc: '2.0', id: 9, method: 'ui/open-link', params: {} });
    expect(sent).toEqual([
      { jsonrpc: '2.0', id: 9, error: { code: -32601, message: 'Method not found' } },
    ]);
  });
});

describe('host notifications', () => {
  it('passes tool-input arguments to every input callback', async () => {
    const { bridge, deliver } = await connected();
    const a = vi.fn();
    const b = vi.fn();
    bridge.onToolInput(a);
    bridge.onToolInput(b);
    deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: { id: 'x' } } });
    expect(a).toHaveBeenCalledWith({ id: 'x' });
    expect(b).toHaveBeenCalledWith({ id: 'x' });
  });

  it.each([
    ['no params', undefined],
    ['no arguments', {}],
    ['arguments that are not an object', { arguments: ['x'] }],
  ])('passes empty tool-input arguments for %s', async (_name, params) => {
    const { bridge, deliver } = await connected();
    const cb = vi.fn();
    bridge.onToolInput(cb);
    deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params });
    expect(cb).toHaveBeenCalledWith({});
  });

  it('passes a tool-result through toolOutcomeOf', async () => {
    const { bridge, deliver } = await connected();
    const cb = vi.fn();
    bridge.onToolResult(cb);
    deliver({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { content: [], structuredContent: { x: 1 } },
    });
    deliver({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { isError: true, structuredContent: { error: { code: 'gone', message: 'Gone.' } } },
    });
    deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-result' });
    expect(cb.mock.calls).toEqual([
      [{ ok: true, data: { x: 1 } }],
      [{ ok: false, code: 'gone', message: 'Gone.' }],
      [{ ok: false, code: 'bad_result', message: 'The tool returned an unexpected result.' }],
    ]);
  });

  it('turns tool-cancelled into a cancelled outcome', async () => {
    const { bridge, deliver } = await connected();
    const cb = vi.fn();
    bridge.onToolResult(cb);
    deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: 'user' } });
    expect(cb).toHaveBeenCalledWith({
      ok: false,
      code: 'cancelled',
      message: 'The tool call was cancelled.',
    });
  });

  it('narrows host-context-changed', async () => {
    const { bridge, deliver } = await connected();
    const cb = vi.fn();
    bridge.onHostContext(cb);
    deliver({
      jsonrpc: '2.0',
      method: 'ui/notifications/host-context-changed',
      params: { theme: 'light', styles: { variables: { '--a': '1', b: '2' } }, extra: 1 },
    });
    deliver({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: 'x' });
    expect(cb.mock.calls).toEqual([[{ theme: 'light', variables: { '--a': '1' } }], [{}]]);
  });

  it('ignores an unknown notification', async () => {
    const { bridge, deliver, sent } = await connected();
    const cb = vi.fn();
    bridge.onToolResult(cb);
    bridge.onToolInput(cb);
    deliver({ jsonrpc: '2.0', method: 'ui/notifications/tool-input-partial', params: { arguments: {} } });
    expect(cb).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});

describe('a post that throws', () => {
  // postMessage throws a DataCloneError for a value it cannot clone
  function throwingIo(): { io: BridgeIo; deliver(message: unknown): void } {
    const listeners = new Set<(data: unknown) => void>();
    return {
      io: {
        post: () => {
          throw new DOMException('could not clone', 'DataCloneError');
        },
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      deliver: (message) => {
        for (const listener of listeners) listener(message);
      },
    };
  }

  it('resolves callTool as rpc_error, clears its timer and ignores a later answer', async () => {
    const { io, deliver } = throwingIo();
    const bridge = createBridge(io, 'v');
    await expect(bridge.callTool('get_stats', {})).resolves.toEqual({
      ok: false,
      code: 'rpc_error',
      message: 'The view could not send the request.',
    });
    expect(vi.getTimerCount()).toBe(0);
    expect(() => deliver({ jsonrpc: '2.0', id: 1, result: {} })).not.toThrow();
  });

  it('rejects connect with the same message', async () => {
    const bridge = createBridge(throwingIo().io, 'v');
    await expect(bridge.connect()).rejects.toThrow('The view could not send the request.');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never throws from notifySize or from answering a host request', () => {
    const { io, deliver } = throwingIo();
    const bridge = createBridge(io, 'v');
    expect(() => bridge.notifySize(10)).not.toThrow();
    expect(() => deliver({ jsonrpc: '2.0', id: 1, method: 'ping' })).not.toThrow();
    expect(() => deliver({ jsonrpc: '2.0', id: 2, method: 'nope' })).not.toThrow();
    expect(() => deliver({ jsonrpc: '2.0', id: 3, method: 'ui/resource-teardown' })).not.toThrow();
  });
});

describe('ignored messages', () => {
  it.each([
    ['a string', 'hello'],
    ['null', null],
    ['a number', 1],
    ['an array', [{ jsonrpc: '2.0', id: 1, result: {} }]],
    ['JSON-RPC 1.0', { jsonrpc: '1.0', id: 2, result: {} }],
    ['no jsonrpc', { id: 2, result: {} }],
    ['an unknown response id', { jsonrpc: '2.0', id: 99, result: {} }],
    ['a string response id', { jsonrpc: '2.0', id: '2', result: {} }],
    ['a method that is not a string', { jsonrpc: '2.0', method: 5, params: {} }],
  ])('ignores %s', async (_name, message) => {
    const { bridge, deliver, sent } = await connected();
    let outcome: ToolOutcome | undefined;
    void bridge.callTool('a', {}).then((o) => {
      outcome = o;
    });
    sent.length = 0;
    const cb = vi.fn();
    bridge.onToolResult(cb);
    bridge.onToolInput(cb);
    bridge.onHostContext(cb);
    expect(() => deliver(message)).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome).toBeUndefined();
    expect(cb).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});

describe('toolOutcomeOf', () => {
  const BAD = { ok: false, code: 'bad_result', message: 'The tool returned an unexpected result.' };

  it.each([['null', null], ['a string', 'x'], ['an array', []], ['undefined', undefined]])(
    'is bad_result for %s',
    (_name, result) => {
      expect(toolOutcomeOf(result)).toEqual(BAD);
    },
  );

  it('is ok with empty data when structuredContent is missing, an array or not an object', () => {
    expect(toolOutcomeOf({ content: [] })).toEqual({ ok: true, data: {} });
    expect(toolOutcomeOf({ structuredContent: [1] })).toEqual({ ok: true, data: {} });
    expect(toolOutcomeOf({ structuredContent: 'x' })).toEqual({ ok: true, data: {} });
  });

  it('treats only isError true as an error', () => {
    expect(toolOutcomeOf({ isError: 'true', structuredContent: { a: 1 } })).toEqual({
      ok: true,
      data: { a: 1 },
    });
  });

  it('falls back to the first text content when the structured error is incomplete', () => {
    const content = [
      { type: 'image', data: 'x' },
      { type: 'text', text: 5 },
      { type: 'text', text: 'first text' },
      { type: 'text', text: 'second text' },
    ];
    expect(
      toolOutcomeOf({ isError: true, content, structuredContent: { error: { code: 1, message: 'm' } } }),
    ).toEqual({ ok: false, code: 'tool_error', message: 'first text' });
    expect(
      toolOutcomeOf({ isError: true, content, structuredContent: { error: { code: 'c' } } }),
    ).toEqual({ ok: false, code: 'tool_error', message: 'first text' });
    expect(toolOutcomeOf({ isError: true, content, structuredContent: { error: 'c' } })).toEqual({
      ok: false,
      code: 'tool_error',
      message: 'first text',
    });
  });

  it('uses a fixed message when an error has no text content', () => {
    const expected = { ok: false, code: 'tool_error', message: 'The tool returned an error.' };
    expect(toolOutcomeOf({ isError: true })).toEqual(expected);
    expect(toolOutcomeOf({ isError: true, content: 'text' })).toEqual(expected);
    expect(toolOutcomeOf({ isError: true, content: [null, { type: 'image' }] })).toEqual(expected);
  });
});

describe('windowIo', () => {
  function fakeWindow() {
    const parent = { postMessage: vi.fn() };
    const target = new EventTarget();
    const win = {
      parent,
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    } as unknown as Window;
    const dispatch = (data: unknown, source: unknown) =>
      target.dispatchEvent(new MessageEvent('message', { data, source: source as Window }));
    return { win, parent, dispatch };
  }

  it("posts to the parent window with target origin '*'", () => {
    const { win, parent } = fakeWindow();
    windowIo(win).post({ a: 1 });
    expect(parent.postMessage).toHaveBeenCalledWith({ a: 1 }, '*');
  });

  it('forwards only messages whose source is the parent, until unsubscribed', () => {
    const { win, parent, dispatch } = fakeWindow();
    const listener = vi.fn();
    const unsubscribe = windowIo(win).subscribe(listener);
    dispatch('from parent', parent);
    dispatch('from elsewhere', {});
    dispatch('no source', null);
    expect(listener.mock.calls).toEqual([['from parent']]);
    unsubscribe();
    dispatch('after', parent);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
