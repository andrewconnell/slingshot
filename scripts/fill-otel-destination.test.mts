// Tests for scripts/fill-otel-destination.mts. `azure-logs` is a
// made-up destination name, not a real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DESTINATION_NAME,
  fillOtelDestination,
} from './fill-otel-destination.mts';

const SCRIPT = join(import.meta.dirname, 'fill-otel-destination.mts');
const REPO_ROOT = join(import.meta.dirname, '..');
const PACKAGES = ['admin', 'redirect'];
const NAME = 'azure-logs';
const DEST_LINE = `destinations = ["${NAME}"]`;
const NAME_ERROR =
  "CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION must be 1 to 64 letters, digits, '-' or '_', starting with a letter or digit";
const LOGS = '[observability.logs]\nenabled = true\ninvocation_logs = false\n';

function readToml(pkg: string): string {
  return readFileSync(join(REPO_ROOT, 'packages', pkg, 'wrangler.toml'), 'utf8');
}

// The key lines of one table, from its header to the next line that
// starts with `[`, without comments and blank lines.
function tableLines(toml: string, header: string): string[] {
  const lines = toml.split('\n');
  const start = lines.indexOf(header);
  assert.ok(start >= 0, `${header} is missing`);
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('[')) break;
    if (line.trim() !== '' && !line.trimStart().startsWith('#')) out.push(line);
  }
  return out;
}

// ADR 0012: the tables this script edits keep invocation logs and
// traces off.
function assertLogsPinnedOff(toml: string): void {
  assert.ok(
    tableLines(toml, '[observability.logs]').includes('invocation_logs = false'),
    'invocation_logs = false under [observability.logs]',
  );
  assert.ok(
    tableLines(toml, '[observability.traces]').includes('enabled = false'),
    'enabled = false under [observability.traces]',
  );
}

test('the name pattern is the documented one', () => {
  assert.equal(DESTINATION_NAME.source, '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$');
});

for (const pkg of PACKAGES) {
  test(`packages/${pkg}/wrangler.toml keeps invocation logs and traces off`, () => {
    assertLogsPinnedOff(readToml(pkg));
  });

  test(`packages/${pkg}/wrangler.toml turns logs on`, () => {
    assert.equal(tableLines(readToml(pkg), '[observability.logs]')[0], 'enabled = true');
  });

  test(`unset and empty names leave packages/${pkg}/wrangler.toml byte-identical`, () => {
    const toml = readToml(pkg);
    assert.equal(fillOtelDestination(toml, undefined), toml);
    assert.equal(fillOtelDestination(toml, ''), toml);
  });

  test(`a name fills one line under [observability.logs] in packages/${pkg}/wrangler.toml`, () => {
    const toml = readToml(pkg);
    const out = fillOtelDestination(toml, NAME);
    const lines = out.split('\n');
    assert.equal(lines.filter((l) => l === DEST_LINE).length, 1);
    const at = lines.indexOf(DEST_LINE);
    assert.equal(lines[at - 1], '[observability.logs]');
    // every other line is unchanged and in order
    assert.deepEqual(
      lines.filter((_, i) => i !== at),
      toml.split('\n'),
    );
    assertLogsPinnedOff(out);
  });
}

test('rejects a name that is not 1 to 64 safe characters', () => {
  for (const bad of ['a"b', '-x', '_x', 'a b', 'é', 'a\nb', `${NAME}\n`, 'a'.repeat(65)]) {
    assert.throws(
      () => fillOtelDestination(LOGS, bad),
      (err: unknown) => err instanceof Error && err.message === NAME_ERROR,
      JSON.stringify(bad),
    );
  }
});

test('accepts a 64-character name', () => {
  const name = `A${'b_-9'.repeat(15)}xyz`;
  assert.equal(name.length, 64);
  const out = fillOtelDestination(LOGS, name);
  assert.ok(out.includes(`[observability.logs]\ndestinations = ["${name}"]\n`));
});

test('throws unless there is exactly one [observability.logs] table', () => {
  assert.throws(
    () => fillOtelDestination('[observability]\nenabled = true\n', NAME),
    { message: 'expected exactly one [observability.logs] table, found 0' },
  );
  assert.throws(
    () => fillOtelDestination(`${LOGS}\n${LOGS}`, NAME),
    { message: 'expected exactly one [observability.logs] table, found 2' },
  );
});

test('throws when [observability.logs] already has destinations', () => {
  const toml = `${LOGS}destinations = ["other"]\n\n[observability.traces]\nenabled = false\n`;
  assert.throws(() => fillOtelDestination(toml, NAME), {
    message: '[observability.logs] already has destinations',
  });
});

test('a destinations key in a later table is not a duplicate', () => {
  const toml = `${LOGS}\n[observability.traces]\nenabled = false\ndestinations = ["t"]\n`;
  const out = fillOtelDestination(toml, NAME);
  assert.ok(out.startsWith(`[observability.logs]\n${DEST_LINE}\nenabled = true\n`));
});

function runCli(pkg: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'fill-otel-'));
  try {
    const file = join(dir, 'wrangler.toml');
    copyFileSync(join(REPO_ROOT, 'packages', pkg, 'wrangler.toml'), file);
    const result = spawnSync(process.execPath, [SCRIPT, file], {
      env,
      encoding: 'utf8',
    });
    return { result, out: readFileSync(file, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('CLI masks the name first and turns logs export on under GitHub Actions', () => {
  const { result, out } = runCli('admin', {
    GITHUB_ACTIONS: 'true',
    CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: NAME,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `::add-mask::${NAME}\nfill-otel-destination: logs export on\n`,
  );
  assert.equal(out, fillOtelDestination(readToml('admin'), NAME));
});

test('CLI never prints the name outside GitHub Actions', () => {
  const { result, out } = runCli('redirect', {
    CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: NAME,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, 'fill-otel-destination: logs export on\n');
  assert.ok(out.includes(DEST_LINE));
});

test('CLI leaves the file alone and says export is off without the env var', () => {
  const envs: Array<Record<string, string>> = [
    {},
    { CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: '' },
  ];
  for (const env of envs) {
    const { result, out } = runCli('redirect', { GITHUB_ACTIONS: 'true', ...env });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'fill-otel-destination: logs export off\n');
    assert.equal(out, readToml('redirect'));
  }
});

test('CLI exits 1 with a prefixed message for a bad name', () => {
  const { result, out } = runCli('admin', {
    CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: 'a b',
  });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, `fill-otel-destination: ${NAME_ERROR}\n`);
  assert.ok(!result.stdout.includes('logs export'));
  assert.equal(out, readToml('admin'));
});

test('CLI never builds a workflow command from a bad name under GitHub Actions', () => {
  for (const name of ['a\nb', 'a%0Ab', 'a::b']) {
    const { result, out } = runCli('admin', {
      GITHUB_ACTIONS: 'true',
      CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: name,
    });
    assert.equal(result.status, 1, JSON.stringify(name));
    assert.equal(result.stdout, '', JSON.stringify(name));
    assert.equal(result.stderr, `fill-otel-destination: ${NAME_ERROR}\n`);
    assert.equal(out, readToml('admin'));
  }
});

test('CLI exits 1 without a file argument', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { env: {}, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^fill-otel-destination: usage/);
});
