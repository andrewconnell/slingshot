/** Every outside effect the CLI has, injected so tests can fake it. */
export interface Deps {
  fetch(input: string, init?: RequestInit): Promise<Response>;
  env: Readonly<Record<string, string | undefined>>;
  out(line: string): void;
  err(line: string): void;
  sleep(ms: number): Promise<void>;
  now(): Date;
  cwd: string;
}

export function defaultDeps(): Deps {
  return {
    // looked up per call so a test can replace the global
    fetch: (input, init) => globalThis.fetch(input, init),
    env: process.env,
    out: (line) => {
      process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
    },
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    now: () => new Date(),
    cwd: process.cwd(),
  };
}
