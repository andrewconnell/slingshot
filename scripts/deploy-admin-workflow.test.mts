import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from 'js-yaml';

const FILE = '.github/workflows/deploy-slingshot-admin.yml';
const text = readFileSync(FILE, 'utf8');

type Step = { name?: string; run?: string; env?: Record<string, string>; if?: string };
type Workflow = {
  on: { push: { paths: string[] } };
  concurrency: { 'cancel-in-progress': boolean };
  env?: Record<string, string>;
  jobs: { deploy: { if: string; env?: Record<string, string>; steps: Step[] } };
};

const PLAIN_VARS = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_WORKER_ADMIN_HOSTNAME', 'OAUTH_GITHUB_CLIENT_ID', 'OAUTH_MICROSOFT_CLIENT_ID'];
const SECRET_KEYS = [
  'CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES',
  'CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN',
  'OAUTH_GITHUB_CLIENT_SECRET',
  'OAUTH_MICROSOFT_CLIENT_SECRET',
];

const parse = (t: string) => load(t) as Workflow;
const secretsStep = (wf: Workflow) => wf.jobs.deploy.steps.find((s) => s.name?.includes('Write Worker secrets file'));
const indexOfStep = (wf: Workflow, part: string) => wf.jobs.deploy.steps.findIndex((s) => s.name?.includes(part));

/** Each check throws (assert) when the workflow text breaks its rule. */
export const checks: Record<string, (t: string) => void> = {
  onlyCiDeployEnabledFromVars(t) {
    const names = [...t.matchAll(/\bvars\.([A-Z0-9_]+)/g)].map((m) => m[1]);
    assert.ok(names.length > 0);
    for (const n of names) assert.equal(n, 'CI_DEPLOY_ENABLED');
  },
  plainVarsAreOnlyPublicIdentifiers(t) {
    const wf = parse(t);
    assert.doesNotMatch(t, /--vars?\b/, 'vars reach the Worker through wrangler.toml only');
    const fills = wf.jobs.deploy.steps.filter((s) => /fill-worker-vars\.mts/.test(s.run ?? ''));
    assert.equal(fills.length, 1);
    assert.deepEqual(Object.keys(fills[0]?.env ?? {}).sort(), PLAIN_VARS);
    const fill = indexOfStep(wf, 'Fill Worker vars');
    const deploy = indexOfStep(wf, 'Deploy the Worker');
    assert.ok(fill >= 0 && deploy > fill, 'the vars are filled before the deploy');
    assert.deepEqual(Object.keys(wf.jobs.deploy.steps[deploy]?.env ?? {}).sort(), ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN']);
  },
  secretsFileFromEnvOnly(t) {
    const wf = parse(t);
    const writers = wf.jobs.deploy.steps.filter((s) => /secret-values\.json/.test(s.run ?? '') && /\bjq\b/.test(s.run ?? ''));
    assert.equal(writers.length, 1);
    const step = secretsStep(wf);
    assert.ok(step);
    assert.deepEqual(Object.keys(step.env ?? {}).sort(), SECRET_KEYS);
    const run = step.run ?? '';
    assert.doesNotMatch(run, /--arg/);
    assert.doesNotMatch(run, /\$\{?(OAUTH_|CLOUDFLARE_)/);
    const program = run.match(/jq -n '\{([^}]*)\} \| with_entries\(select\(\.value != ""\)\)'/);
    assert.ok(program, 'jq program must be an object literal with empty values filtered out');
    const keys = [...(program[1] as string).matchAll(/([A-Z0-9_]+)\s*:\s*env\.([A-Z0-9_]+)/g)];
    assert.deepEqual(keys.map((m) => m[1]).sort(), SECRET_KEYS);
    for (const m of keys) assert.equal(m[1], m[2]);
    for (const w of writers) assert.ok(!('CLOUDFLARE_API_TOKEN' in (w.env ?? {})));
  },
  noSecretsInWorkflowOrJobEnv(t) {
    const wf = parse(t);
    for (const env of [wf.env, wf.jobs.deploy.env]) {
      for (const v of Object.values(env ?? {})) assert.doesNotMatch(String(v), /secrets\./);
    }
  },
  pushPaths(t) {
    const paths = parse(t).on.push.paths;
    assert.ok(paths.includes('tsconfig.base.json'));
    assert.equal(paths.at(-1), '!**/*.md');
  },
  jobGuard(t) {
    assert.equal(parse(t).jobs.deploy.if, "vars.CI_DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main'");
  },
  orderingAndCleanup(t) {
    const wf = parse(t);
    const migrate = indexOfStep(wf, 'Apply D1 migrations');
    const deploy = indexOfStep(wf, 'Deploy the Worker');
    assert.ok(migrate >= 0 && deploy > migrate, 'migrations run before the deploy');
    const cleanup = wf.jobs.deploy.steps[indexOfStep(wf, 'Remove secrets file')];
    assert.equal(cleanup?.if, 'always()');
    assert.equal(wf.concurrency['cancel-in-progress'], false);
  },
  otelDestinationFilledBeforeDeploy(t) {
    const wf = parse(t);
    const fill = indexOfStep(wf, 'Fill OpenTelemetry log destination');
    const deploy = indexOfStep(wf, 'Deploy the Worker');
    assert.ok(fill >= 0, 'the destination step exists');
    assert.ok(deploy > fill, 'the destination is filled before the deploy');
    const step = wf.jobs.deploy.steps[fill] as Step;
    assert.deepEqual(Object.keys(step.env ?? {}), ['CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION']);
  },
};

for (const [name, check] of Object.entries(checks)) {
  test(`workflow: ${name}`, () => check(text));
}

test('self-test: the checks reject mutated workflows', () => {
  const mutate = (from: string | RegExp, to: string) => {
    const out = text.replace(from, to);
    assert.notEqual(out, text, 'mutation must change the text');
    return out;
  };
  // cuts the destination step's block and puts it back after the deploy
  const moveOtelStepAfterDeploy = () => {
    const block = text.match(/\n {6}- name: [^\n]*Fill OpenTelemetry log destination\n(?: {8}[^\n]*\n)+/);
    assert.ok(block, 'the destination step block must be found');
    const without = text.replace(block[0], '');
    const anchor = '\n      # always(), on purpose';
    assert.ok(without.includes(anchor));
    // a replacer function keeps any `$` in the block literal
    const out = without.replace(anchor, () => `${block[0]}${anchor}`);
    assert.notEqual(out, text, 'mutation must change the text');
    return out;
  };
  const cases: Array<[string, string, string]> = [
    ['plainVarsAreOnlyPublicIdentifiers', '--var on the deploy', mutate('npx wrangler deploy ', 'npx wrangler deploy --var "A:$A" ')],
    ['plainVarsAreOnlyPublicIdentifiers', 'a secret in the fill step', mutate('        # masks each value, and', '          OAUTH_GITHUB_CLIENT_SECRET: ${{ secrets.OAUTH_GITHUB_CLIENT_SECRET }}\n        # masks each value, and')],
    ['plainVarsAreOnlyPublicIdentifiers', 'fill step removed', mutate('fill-worker-vars.mts packages', 'other.mts packages')],
    ['secretsFileFromEnvOnly', "jq -n 'env'", mutate(/jq -n '\{[^}]*\} \| with_entries\(select\(\.value != ""\)\)'/, "jq -n 'env'")],
    ['secretsFileFromEnvOnly', 'program extended past the filter', mutate('select(.value != ""))\'', 'select(.value != "")) + env\'')],
    ['secretsFileFromEnvOnly', 'extra jq key', mutate('OAUTH_GITHUB_CLIENT_SECRET: env.OAUTH_GITHUB_CLIENT_SECRET,', 'OAUTH_GITHUB_CLIENT_SECRET: env.OAUTH_GITHUB_CLIENT_SECRET,\n            CLOUDFLARE_API_TOKEN: env.CLOUDFLARE_API_TOKEN,')],
    ['noSecretsInWorkflowOrJobEnv', 'top-level env secret', mutate('env:\n  NODE_VERSION: 22.x', 'env:\n  NODE_VERSION: 22.x\n  LEAK: ${{ secrets.CLOUDFLARE_API_TOKEN }}')],
    ['orderingAndCleanup', 'cleanup not always', mutate("if: always()", "if: steps.gate.outputs.deploy == 'true'")],
    ['orderingAndCleanup', 'cancel in progress', mutate('cancel-in-progress: false', 'cancel-in-progress: true')],
    ['otelDestinationFilledBeforeDeploy', 'step renamed', mutate('Fill OpenTelemetry log destination', 'Fill log destination')],
    ['otelDestinationFilledBeforeDeploy', 'step after the deploy', moveOtelStepAfterDeploy()],
    ['otelDestinationFilledBeforeDeploy', 'extra env key', mutate('          CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: ${{ secrets.CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION }}\n', '          CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: ${{ secrets.CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION }}\n          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}\n')],
  ];
  for (const [check, label, mutated] of cases) {
    assert.throws(() => (checks[check] as (t: string) => void)(mutated), assert.AssertionError, `${check} should fail for ${label}`);
  }
});

/** Runs a step's own script the way the runner's `shell: bash` does. */
function runStep(name: string, env: Record<string, string>) {
  const run = parse(text).jobs.deploy.steps.find((s) => s.name?.includes(name))?.run;
  assert.ok(run, `step "${name}" has a run script`);
  return spawnSync('bash', ['-eo', 'pipefail', '-c', run], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
}

// every setting the check step reads, all set
const SETTINGS: Record<string, string> = Object.fromEntries(
  Object.keys(parse(text).jobs.deploy.steps[indexOfStep(parse(text), 'Check instance settings')]?.env ?? {}).map((k) => [k, `value-of-${k}`]),
);
const GITHUB_PAIR = ['OAUTH_GITHUB_CLIENT_ID', 'OAUTH_GITHUB_CLIENT_SECRET'];
const MICROSOFT_PAIR = ['OAUTH_MICROSOFT_CLIENT_ID', 'OAUTH_MICROSOFT_CLIENT_SECRET'];
const NO_PROVIDER =
  '::error::No sign-in provider is configured. Set OAUTH_GITHUB_CLIENT_ID and OAUTH_GITHUB_CLIENT_SECRET, or OAUTH_MICROSOFT_CLIENT_ID and OAUTH_MICROSOFT_CLIENT_SECRET';

/** Runs the settings check, which may print setting names but never values. */
function runSettingsCheck(unset: string[]) {
  const result = runStep('Check instance settings', { ...SETTINGS, ...Object.fromEntries(unset.map((k) => [k, ''])) });
  const output = result.stdout + result.stderr;
  for (const value of Object.values(SETTINGS)) assert.ok(!output.includes(value), `the settings check printed ${value}`);
  return result;
}

for (const [label, unset] of [
  ['both providers', []],
  ['GitHub only', MICROSOFT_PAIR],
  ['Microsoft only', GITHUB_PAIR],
] as Array<[string, string[]]>) {
  test(`check settings: ${label}`, () => {
    const result = runSettingsCheck(unset);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

test('check settings: no provider', () => {
  const result = runSettingsCheck([...GITHUB_PAIR, ...MICROSOFT_PAIR]);
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stdout.includes(NO_PROVIDER), result.stdout);
});

for (const name of [...GITHUB_PAIR, ...MICROSOFT_PAIR]) {
  test(`check settings: half a provider, ${name} unset`, () => {
    const result = runSettingsCheck([name]);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stdout.includes(`::error::${name} is not set, but the other half of that provider is`), result.stdout);
    assert.ok(!result.stdout.includes('No sign-in provider is configured'), result.stdout);
  });
}

test('check settings: another setting missing', () => {
  const result = runSettingsCheck(['CLOUDFLARE_ACCOUNT_ID']);
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stdout.includes('::error::CLOUDFLARE_ACCOUNT_ID is not set'), result.stdout);
});

test('check settings: no provider and another setting missing', () => {
  const result = runSettingsCheck([...GITHUB_PAIR, ...MICROSOFT_PAIR, 'CLOUDFLARE_ACCOUNT_ID']);
  assert.equal(result.status, 1, result.stderr);
  assert.ok(result.stdout.includes('::error::CLOUDFLARE_ACCOUNT_ID is not set'), result.stdout);
  assert.ok(result.stdout.includes(NO_PROVIDER), result.stdout);
});

/** Runs the secrets file step in a temp directory and returns the file. */
function writeSecretsFile(env: Record<string, string>): Record<string, string> {
  const dir = mkdtempSync(join(tmpdir(), 'admin-secrets-'));
  try {
    const result = runStep('Write Worker secrets file', { ...env, RUNNER_TEMP: dir });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(readFileSync(join(dir, 'admin-secret-values.json'), 'utf8')) as Record<string, string>;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const SECRETS: Record<string, string> = Object.fromEntries(SECRET_KEYS.map((k) => [k, 'x']));

test('secrets file, both', () => {
  assert.deepEqual(Object.keys(writeSecretsFile(SECRETS)).sort(), SECRET_KEYS);
});

test('secrets file, GitHub only', () => {
  const file = writeSecretsFile({ ...SECRETS, OAUTH_MICROSOFT_CLIENT_SECRET: '' });
  assert.deepEqual(Object.keys(file).sort(), SECRET_KEYS.filter((k) => k !== 'OAUTH_MICROSOFT_CLIENT_SECRET'));
});
