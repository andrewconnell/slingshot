import { type Mock, vi } from 'vitest';
import type { Bridge, HostContext, ToolOutcome } from '../../shared/bridge';

// A Bridge for view tests: `emit*` play the host's notifications to the
// registered callbacks, `connect` resolves the given host context (or
// rejects with the given Error), and every method is a vi.fn to assert.
export interface FakeBridge extends Bridge {
  connect: Mock<Bridge['connect']>;
  callTool: Mock<Bridge['callTool']>;
  notifySize: Mock<Bridge['notifySize']>;
  onToolInput: Mock<Bridge['onToolInput']>;
  onToolResult: Mock<Bridge['onToolResult']>;
  onHostContext: Mock<Bridge['onHostContext']>;
  onTeardown: Mock<Bridge['onTeardown']>;
  emitInput(args: Record<string, unknown>): void;
  emitResult(outcome: ToolOutcome): void;
  emitContext(ctx: HostContext): void;
  emitTeardown(): void;
}

export function fakeBridge(connectTo: HostContext | Error = {}): FakeBridge {
  const inputs: ((args: Record<string, unknown>) => void)[] = [];
  const results: ((outcome: ToolOutcome) => void)[] = [];
  const contexts: ((ctx: HostContext) => void)[] = [];
  const teardowns: (() => void)[] = [];
  return {
    connect: vi.fn(() =>
      connectTo instanceof Error ? Promise.reject(connectTo) : Promise.resolve(connectTo),
    ),
    callTool: vi.fn(() => Promise.resolve<ToolOutcome>({ ok: true, data: {} })),
    notifySize: vi.fn(),
    onToolInput: vi.fn((cb) => {
      inputs.push(cb);
    }),
    onToolResult: vi.fn((cb) => {
      results.push(cb);
    }),
    onHostContext: vi.fn((cb) => {
      contexts.push(cb);
    }),
    onTeardown: vi.fn((cb) => {
      teardowns.push(cb);
    }),
    emitInput: (args) => {
      for (const cb of inputs) cb(args);
    },
    emitResult: (outcome) => {
      for (const cb of results) cb(outcome);
    },
    emitContext: (ctx) => {
      for (const cb of contexts) cb(ctx);
    },
    emitTeardown: () => {
      for (const cb of teardowns) cb();
    },
  };
}

// Lets pending promises and zero-delay timers run (real timers only).
export function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
