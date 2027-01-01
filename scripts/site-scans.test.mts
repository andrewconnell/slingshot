import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { load as yamlLoad } from 'js-yaml';

// Guards for the workflows that scan the live site with Agentic
// Rollcall. Each of these can break without an error: a scan that never
// starts, one that gates, or an afdocs sample that looks like a full
// audit.

const WORKFLOWS = resolve(import.meta.dirname, '../.github/workflows');
const SITE = 'https://slingshot.andrewconnell.com/';
const DEPLOY = 'site-pages.yml';
const SCANS = ['site-scan-scanners.yml', 'site-scan-rollcall.yml'];

interface Step {
  id?: string;
  if?: string;
  run?: string;
  uses?: string;
  with?: Record<string, unknown>;
}
interface Job {
  if?: string;
  needs?: string;
  uses?: string;
  steps?: Step[];
}
interface Workflow {
  on: Record<string, unknown>;
  jobs: Record<string, Job>;
}

const load = (file: string) => yamlLoad(readFileSync(join(WORKFLOWS, file), 'utf8')) as Workflow;
const steps = (file: string) => load(file).jobs.scan!.steps!;
const action = (file: string) => steps(file).find((step) => step.uses?.startsWith('andrewconnell/agentic-rollcall@'))!;

test('both scans run once a month, and have no schedule of their own', () => {
  const monthly = load('site-scan-monthly.yml');
  assert.deepEqual(monthly.on.schedule, [{ cron: '17 14 1 * *' }]);
  assert.deepEqual(
    Object.values(monthly.jobs).map((job) => job.uses).sort(),
    SCANS.map((file) => `./.github/workflows/${file}`).sort(),
  );
  for (const file of SCANS) assert.deepEqual(Object.keys(load(file).on).sort(), ['workflow_call', 'workflow_dispatch'], file);
});

test('the own scanner runs after a push deploys the site', () => {
  const { scan } = load(DEPLOY).jobs;
  assert.equal(scan?.uses, './.github/workflows/site-scan-rollcall.yml');
  assert.equal(scan?.needs, 'deploy');
  assert.equal(scan?.if, "vars.CI_SITE_DEPLOY_ENABLED == 'true' && github.ref == 'refs/heads/main' && github.event_name == 'push'");
});

test('each scan runs its own scanners and never gates', () => {
  assert.equal(action('site-scan-scanners.yml').with!.scanners, 'isitagentready,isagentready,afdocs');
  assert.equal(action('site-scan-rollcall.yml').with!.scanners, 'rollcall');
  for (const file of SCANS) assert.ok(!('fail-on' in action(file).with!), file);
});

// Runs the step that lists the pages, with a curl that prints `sitemap`.
function listPages(sitemap: string) {
  const dir = mkdtempSync(join(tmpdir(), 'site-scans-'));
  writeFileSync(join(dir, 'sitemap.xml'), sitemap);
  writeFileSync(join(dir, 'curl'), `#!/bin/sh\ncat '${dir}/sitemap.xml'\n`);
  chmodSync(join(dir, 'curl'), 0o755);
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const { run } = steps('site-scan-scanners.yml').find((step) => step.id === 'pages')!;
  const { status } = spawnSync('bash', ['-eo', 'pipefail', '-c', run!], {
    cwd: dir,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, URL: SITE, GITHUB_OUTPUT: output },
  });
  return { status, output: readFileSync(output, 'utf8'), config: () => yamlLoad(readFileSync(join(dir, 'afdocs-config.yml'), 'utf8')) };
}

test('afdocs gets every page in the sitemap', () => {
  const { status, output, config } = listPages(
    `<urlset><url><loc>${SITE}</loc></url><url><loc>${SITE}a/</loc><lastmod>2027-01-01</lastmod></url>\n<url><loc>${SITE}b/</loc></url></urlset>`,
  );
  assert.equal(status, 0);
  assert.equal(output, 'config=afdocs-config.yml\n');
  assert.deepEqual(config(), { url: SITE, pages: [SITE, `${SITE}a/`, `${SITE}b/`], options: { maxLinksToTest: 2000 } });
  assert.equal(action('site-scan-scanners.yml').with!['afdocs-config'], '${{ steps.pages.outputs.config }}');
});

test('a sitemap without pages fails the job, so a sample never passes for the whole site', () => {
  const { status, output } = listPages('<html>not a sitemap</html>');
  assert.notEqual(status, 0);
  assert.equal(output, '');
});

test('a scan of another URL does not get the pages of this site', () => {
  const list = steps('site-scan-scanners.yml').find((step) => step.id === 'pages')!;
  assert.equal(list.if, `steps.site.outputs.up == 'true' && env.URL == '${SITE}'`);
});
