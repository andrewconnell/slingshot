import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPORT = fileURLToPath(new URL('./report.jq', import.meta.url));
const HAVE_JQ = spawnSync('jq', ['--version']).status === 0;
const jqTest: (name: string, fn: () => void) => unknown = HAVE_JQ ? test : (name: string) => test(name, { skip: 'jq is not on PATH' });

/**
 * A scan shaped like IsItAgentReady `/api/scan` output, covering every
 * status, a single-check category, an unknown category, and a message
 * with `|` and a newline.
 */
// reason: a hand-built scan that tests mutate and delete from freely
type Scan = any;

function scan(): Scan {
  return {
    url: 'https://example.test',
    level: 3,
    levelName: 'Agent-Readable',
    nextLevel: {
      target: 4,
      name: 'Agent-Integrated',
      requirements: [
        {
          check: 'mcpServerCard',
          description: 'Publish an MCP Server Card',
          shortPrompt: 'Serve an MCP Server Card | at /.well-known/mcp/server-card.json',
          specUrls: ['https://spec.test/mcp'],
          skillUrl: 'https://skill.test/mcp/SKILL.md',
        },
        { check: 'authMd', description: 'Publish auth.md' },
      ],
    },
    checks: {
      commerce: { x402: { status: 'neutral', message: 'not a commerce site' } },
      discoverability: {
        robotsTxt: { status: 'pass', message: 'robots.txt exists' },
        sitemap: { status: 'fail', message: 'bad | sitemap\nsecond line' },
      },
      brandNewGroup: { futureCheck: { status: 'pass', message: 'added later' } },
    },
  };
}

function render(input: Scan): string {
  const r = spawnSync('jq', ['-r', '-f', REPORT], { input: JSON.stringify(input), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

jqTest('headline carries the level, next level and a tally legend', () => {
  const out = render(scan());
  assert.match(out, /^\*\*Level 3 — Agent-Readable\*\* · next: Level 4 — Agent-Integrated$/m);
  assert.match(out, /^_2 🟢 pass · 1 🔴 fail · 1 ⚪ neutral — 4 checks_$/m);
});

jqTest('renders one checks table with the category cell on its first row only', () => {
  const out = render(scan());
  assert.equal((out.match(/^\| Category \| Check \| Details \|$/gm) as RegExpMatchArray).length, 1);
  assert.match(out, /^\| \*\*Discoverability\*\*<br>1\/2 pass \| 🟢 `robotsTxt` \| robots\.txt exists \|$/m);
  assert.match(out, /^\| {2}\| 🔴 `sitemap` \| bad \\\| sitemap second line \|$/m);
});

jqTest('orders known categories first and keeps an unknown one under its raw key', () => {
  const out = render(scan());
  const discoverability = out.indexOf('**Discoverability**');
  const commerce = out.indexOf('**Commerce**');
  const unknown = out.indexOf('**brandNewGroup**<br>1/1 pass');
  assert.ok(discoverability > -1 && discoverability < commerce && commerce < unknown);
});

jqTest('lists the next level requirements with their references', () => {
  const out = render(scan());
  assert.match(out, /^### To reach Level 4 — Agent-Integrated$/m);
  assert.match(
    out,
    /^\| `mcpServerCard` \| Serve an MCP Server Card \\\| at \/\.well-known\/mcp\/server-card\.json \| \[spec\]\(https:\/\/spec\.test\/mcp\) · \[skill\]\(https:\/\/skill\.test\/mcp\/SKILL\.md\) \|$/m,
  );
  assert.match(out, /^\| `authMd` \| Publish auth\.md \| — \|$/m);
});

jqTest('omits the next-level section when there is no next level', () => {
  const input = scan();
  delete input.nextLevel;
  const out = render(input);
  assert.doesNotMatch(out, /To reach Level/);
  assert.match(out, /^\*\*Level 3 — Agent-Readable\*\*$/m);
});
