import { AppBridge, LATEST_PROTOCOL_VERSION, type McpUiStyles } from '@modelcontextprotocol/ext-apps/app-bridge';
import { describe, expect, it, vi } from 'vitest';
import { type Bridge, type BridgeIo, createBridge, PROTOCOL_VERSION, type ToolOutcome } from '../shared/bridge';

// Our bridge against ext-apps' own host side (AppBridge 2.0.4, a
// test-only devDependency that no view imports): if the official host
// and our view disagree on the protocol, this fails. Messages cross as
// structured clones, as postMessage would carry them.
type Transport = Parameters<AppBridge['connect']>[0];

async function pair(): Promise<{ host: AppBridge; bridge: Bridge; initialized: ReturnType<typeof vi.fn> }> {
  const listeners = new Set<(data: unknown) => void>();
  const transport: Transport = {
    start: () => Promise.resolve(),
    send: (message) => {
      const copy = structuredClone(message);
      for (const listener of listeners) listener(copy);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
  const io: BridgeIo = {
    post: (message) => {
      transport.onmessage?.(structuredClone(message) as never);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const host = new AppBridge(
    null,
    { name: 'test-host', version: '0' },
    { serverTools: {} },
    {
      hostContext: {
        theme: 'dark',
        styles: { variables: { '--color-text-primary': '#fff' } as McpUiStyles },
      },
    },
  );
  const initialized = vi.fn();
  host.oninitialized = initialized;
  await host.connect(transport);
  return { host, bridge: createBridge(io, 'test-view'), initialized };
}

// Waits until the host's or the view's async handlers have run.
async function until(check: () => boolean): Promise<void> {
  await vi.waitFor(() => {
    if (!check()) throw new Error('not yet');
  });
}

describe('bridge conformance with ext-apps AppBridge', () => {
  it('speaks the protocol version the official package ships', () => {
    expect(PROTOCOL_VERSION).toBe(LATEST_PROTOCOL_VERSION);
  });

  it('completes the handshake: our connect resolves the host context and the host sees initialized', async () => {
    const { host, bridge, initialized } = await pair();
    await expect(bridge.connect()).resolves.toEqual({
      theme: 'dark',
      variables: { '--color-text-primary': '#fff' },
    });
    await until(() => initialized.mock.calls.length === 1);
    expect(host.getAppVersion()).toEqual({ name: 'test-view', version: '1' });
    expect(host.getAppCapabilities()).toEqual({ availableDisplayModes: ['inline'] });
  });

  it('delivers tool input and tool result to our callbacks', async () => {
    const { host, bridge } = await pair();
    const inputs: Record<string, unknown>[] = [];
    const results: ToolOutcome[] = [];
    bridge.onToolInput((args) => inputs.push(args));
    bridge.onToolResult((outcome) => results.push(outcome));
    await bridge.connect();
    await host.sendToolInput({ arguments: { a: 1 } });
    await host.sendToolResult({ content: [], structuredContent: { x: 1 } });
    await host.sendToolResult({
      content: [{ type: 'text', text: 'gone: Gone.' }],
      structuredContent: { error: { code: 'gone', message: 'Gone.' } },
      isError: true,
    });
    await host.sendToolCancelled({ reason: 'user' });
    await until(() => results.length === 3);
    expect(inputs).toEqual([{ a: 1 }]);
    expect(results).toEqual([
      { ok: true, data: { x: 1 } },
      { ok: false, code: 'gone', message: 'Gone.' },
      { ok: false, code: 'cancelled', message: 'The tool call was cancelled.' },
    ]);
  });

  it('routes our tools/call to oncalltool and returns its result', async () => {
    const { host, bridge } = await pair();
    const oncalltool = vi.fn(() =>
      Promise.resolve({ content: [{ type: 'text' as const, text: 'ok' }], structuredContent: { total: 3 } }),
    );
    host.oncalltool = oncalltool;
    await bridge.connect();
    await expect(bridge.callTool('get_stats', { tag: 't' })).resolves.toEqual({
      ok: true,
      data: { total: 3 },
    });
    expect(oncalltool).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'get_stats', arguments: { tag: 't' } }),
      expect.anything(),
    );
  });

  it('turns a host-side failure of tools/call into rpc_error', async () => {
    const { host, bridge } = await pair();
    host.oncalltool = () => Promise.reject(new Error('server down'));
    await bridge.connect();
    await expect(bridge.callTool('get_stats', {})).resolves.toEqual({
      ok: false,
      code: 'rpc_error',
      message: 'server down',
    });
  });

  it('reports size changes to onsizechange', async () => {
    const { host, bridge } = await pair();
    const onsizechange = vi.fn();
    host.onsizechange = onsizechange;
    await bridge.connect();
    bridge.notifySize(300);
    await until(() => onsizechange.mock.calls.length === 1);
    expect(onsizechange).toHaveBeenCalledWith(expect.objectContaining({ height: 300 }));
  });

  it('delivers host context changes, narrowed', async () => {
    const { host, bridge } = await pair();
    const contexts: unknown[] = [];
    bridge.onHostContext((ctx) => contexts.push(ctx));
    await bridge.connect();
    host.setHostContext({ theme: 'light' });
    await until(() => contexts.length === 1);
    expect(contexts).toEqual([{ theme: 'light' }]);
  });

  it('runs our teardown callbacks before the host teardown resolves', async () => {
    const { host, bridge } = await pair();
    const order: string[] = [];
    bridge.onTeardown(() => order.push('view'));
    await bridge.connect();
    await host.teardownResource({ reason: 'done' });
    order.push('host');
    expect(order).toEqual(['view', 'host']);
  });

  it('answers the host ping', async () => {
    const { host, bridge } = await pair();
    await bridge.connect();
    await expect(host.request({ method: 'ping' })).resolves.toEqual({});
  });
});
