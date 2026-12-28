import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readIncludes } from './doc-includes.mts';

const ROOT = join(import.meta.dirname, '..');
const FILE = 'docs/setup.md';
const REPO_FLAG = /\s--repo <owner>\/slingshot(?=\s|$)/;

const BLOCKS = [
  'prerequisites',
  'fork',
  'start-at-release',
  'enable-actions',
  'cloudflare-resources',
  'github-app',
  'microsoft-app',
  'tokens',
  'secrets',
  'set-ids',
  'set-secrets',
  'deploy',
  'attach-admin-hostname',
  'rate-limit',
  'connect',
  'attach-domain',
  'check-link',
  'update',
  'remove',
];

// Read inside each test, so a missing guide fails the tests by name.
const guide = (): string => readFileSync(join(ROOT, FILE), 'utf8');

function block(name: string): string {
  const text = readIncludes(guide(), FILE).get(name);
  assert.ok(text !== undefined, `${FILE} has no "${name}" block`);
  return text;
}

/** The contents of every code fence, without its indentation. */
function fences(markdown: string): string[] {
  const found: string[] = [];
  let open: { run: string; lines: string[] } | null = null;
  for (const line of markdown.split('\n')) {
    const run = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (open) {
      if (run?.startsWith(open.run) && line.trim() === run) {
        found.push(open.lines.join('\n'));
        open = null;
      } else {
        open.lines.push(line.trimStart());
      }
    } else if (run) {
      open = { run, lines: [] };
    }
  }
  assert.equal(open, null, 'a code fence never closes');
  return found;
}

/** Fences plus the inline code spans of the prose around them. */
function code(markdown: string): string[] {
  const prose = markdown.replace(/^\s*(`{3,}|~{3,})[^]*?^\s*\1\s*$/gm, '');
  const spans = [...prose.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
  return [...fences(markdown), ...spans];
}

/**
 * Splits shell text into simple commands: `\` continuations are joined,
 * and newlines, `|`, `&` and `;` outside quotes separate commands.
 */
function commands(shell: string): string[] {
  const lines = shell
    .replace(/\\\n\s*/g, ' ')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'));
  const found: string[] = [];
  for (const line of lines) {
    let quote = '';
    let current = '';
    for (const char of line) {
      if (quote === '' && '|&;'.includes(char)) {
        found.push(current);
        current = '';
        continue;
      }
      if (quote === '' && (char === '"' || char === "'")) quote = char;
      else if (char === quote) quote = '';
      current += char;
    }
    found.push(current);
  }
  return found.map((command) => command.trim()).filter(Boolean);
}

/** Every `gh secret <verb>` and `gh variable <verb>`, one per entry. */
function settingCommands(markdown: string): string[] {
  return code(markdown)
    .flatMap(commands)
    .flatMap((command) =>
      command.split(/(?=\bgh\s+(?:secret|variable)\s+\S)/),
    )
    .filter((command) => /^gh\s+(?:secret|variable)\s+\S/.test(command));
}

interface Setting {
  name: string;
  kind: string;
  optional: boolean;
}

function registry(): Setting[] {
  const parsed: unknown = JSON.parse(
    readFileSync(join(ROOT, '.github/settings-names.json'), 'utf8'),
  );
  assert.ok(typeof parsed === 'object' && parsed !== null);
  assert.ok('settings' in parsed && Array.isArray(parsed.settings));
  return parsed.settings.map((entry: unknown) => {
    assert.ok(typeof entry === 'object' && entry !== null);
    assert.ok('name' in entry && typeof entry.name === 'string');
    assert.ok('kind' in entry && typeof entry.kind === 'string');
    const optional = 'optional' in entry && entry.optional === true;
    return { name: entry.name, kind: entry.kind, optional };
  });
}

test("has the runbook's blocks", () => {
  assert.deepEqual([...readIncludes(guide(), FILE).keys()], BLOCKS);
});

test('no block line speaks of pasting a token or a secret', () => {
  // The site's agent runbook copies the blocks, and its own test allows
  // such a line only in the runbook's rules for secrets.
  const lines = [...readIncludes(guide(), FILE).values()]
    .flatMap((text) => text.split('\n'))
    .filter((line) => /paste/i.test(line) && /token|secret/i.test(line));
  assert.deepEqual(lines, []);
});

/** The rows of the `secrets` table. */
function secretRows(): { name: string; optional: boolean }[] {
  return block('secrets')
    .split('\n')
    .filter((line) => /^\| `/.test(line))
    .map((line) => line.split('|').map((cell) => cell.trim()))
    .map((cells) => {
      const name = cells[1].replaceAll('`', '');
      const required = cells[3] ?? '';
      assert.match(required, /^(Yes|Optional)\b/, `${name} Required cell`);
      return { name, optional: required.startsWith('Optional') };
    });
}

test('lists every deploy secret', () => {
  const rows = secretRows().map(({ name, optional }) => `${name} ${optional}`);
  const expected = registry()
    .filter(({ kind, name }) => kind === 'secret' && /^(CLOUDFLARE|OAUTH)_/.test(name))
    // For cutovers only: set and unset by the CLI's cutover runbook.
    .filter(({ name }) => name !== 'CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME')
    .map(({ name, optional }) => `${name} ${optional}`);
  assert.deepEqual(rows.sort(), expected.sort());
});

test('sets every secret it needs', () => {
  const set = new Set(
    ['set-ids', 'set-secrets']
      .flatMap((name) => settingCommands(block(name)))
      .map((command) => /^gh secret set ([A-Z0-9_]+)/.exec(command)?.[1]),
  );
  const needed = secretRows()
    .filter(({ name, optional }) => !optional || name.startsWith('OAUTH_'))
    .map(({ name }) => name);
  assert.ok(needed.length > 4, 'found no required secret');
  assert.deepEqual(needed.filter((name) => !set.has(name)), []);
});

test('targets the fork before it sets anything', () => {
  assert.match(block('fork'), /^\s*gh repo set-default <owner>\/slingshot &&$/m);
  const text = guide();
  const before = text.slice(0, text.indexOf('gh repo set-default'));
  assert.doesNotMatch(before, /\bgh\s+(secret|variable|workflow)\b/);
});

test('names the fork in every secret and variable command', () => {
  const found = settingCommands(guide());
  assert.ok(found.length > 0, 'found no gh secret or gh variable command');
  const bare = found.filter((command) => !REPO_FLAG.test(command));
  assert.deepEqual(bare, []);
});

test('reads piped, continued and nested setting commands', () => {
  const sample = [
    '```bash',
    "# don't trip on an apostrophe",
    "printf %s 'a|b' | gh secret set A",
    'gh secret set B \\',
    '  --repo <owner>/slingshot',
    'gh variable set C --body true && gh secret list --repo <owner>/slingshot',
    'echo "$(gh variable get D)"',
    '```',
    'Run `gh secret delete E`, never bare `gh secret`.',
  ].join('\n');
  const found = settingCommands(sample);
  assert.equal(found.length, 6);
  assert.deepEqual(
    found.map((command) => REPO_FLAG.test(command)),
    [false, true, false, true, false, false],
  );
});

/**
 * Lines that prompt for a value and are followed by another line in the
 * same fence. Pasted together, the prompt takes that line as its value.
 */
function swallowingPrompts(markdown: string): string[] {
  return fences(markdown).flatMap((fence) => {
    const lines = fence.replace(/\\\n\s*/g, ' ').trimEnd().split('\n');
    return lines
      .slice(0, -1)
      .filter(
        (line) =>
          /\bread\s+-[a-z]*s/.test(line) ||
          (/\bgh\s+secret\s+set\b/.test(line) &&
            !/\|\s*gh\s+secret\s+set\b/.test(line)),
      );
  });
}

test('keeps each prompting command alone in its fence', () => {
  const sample = [
    '```shell',
    'gh secret set A --repo <owner>/slingshot',
    'gh secret set B --repo <owner>/slingshot',
    '```',
    '```shell',
    'read -rs TOKEN && export TOKEN',
    'env | wc -l',
    '```',
    '```shell',
    "printf %s 'a' | gh secret set C --repo <owner>/slingshot",
    'gh secret set D --repo <owner>/slingshot',
    '```',
  ].join('\n');
  assert.deepEqual(swallowingPrompts(sample), [
    'gh secret set A --repo <owner>/slingshot',
    'read -rs TOKEN && export TOKEN',
  ]);
  assert.deepEqual(swallowingPrompts(guide()), []);
});

test('stops the fork commands when one fails', () => {
  // Unjoined, a failed clone would run `npm ci` in the parent directory.
  const [first, ...others] = fences(block('fork'));
  assert.equal(others.length, 0);
  const lines = first.split('\n');
  assert.ok(lines.length > 1);
  assert.deepEqual(lines.slice(0, -1).filter((l) => !l.endsWith(' &&')), []);
});

test('sets no allow-list from a command that can fail unseen', () => {
  // `printf "github:$(…)" | gh secret set` stores `github:` on failure.
  const nested = fences(guide())
    .flatMap((fence) => fence.split('\n'))
    .filter((line) => /\$\(.*\|\s*gh secret set/.test(line));
  assert.deepEqual(nested, []);
});

test('carries the release tags', () => {
  for (const name of ['start-at-release', 'update']) {
    assert.match(
      fences(block(name)).join('\n'),
      /^git push origin 'refs\/tags\/slingshot@\*:refs\/tags\/slingshot@\*'(?: &&)?$/m,
      name,
    );
  }
});

test("does not overwrite someone's commits", () => {
  // Fails closed: unlike an empty `git log`, an error here stops the
  // chain, for example in a clone without an `upstream` remote.
  const start = fences(block('start-at-release')).join('\n');
  assert.match(
    start,
    /^git fetch upstream --tags &&\n\s*git merge-base --is-ancestor origin\/main upstream\/main &&\n\s*git reset --hard "[^\n]+" &&\n\s*git push --force-with-lease origin main$/m,
  );
  assert.doesNotMatch(start, /\bgit log\b/);
  const resets = fences(guide()).join('\n').match(/\bgit reset\b/g) ?? [];
  assert.equal(resets.length, 1, 'git reset runs only behind the check');
});

test('stops an update when a step fails', () => {
  const update = fences(block('update')).join('\n');
  const all = commands(update);
  assert.equal(all.filter((c) => /^git (merge|push)\b/.test(c)).length, 3);
  for (const push of all.filter((c) => c.startsWith('git push'))) {
    assert.doesNotMatch(push, /\s(--force|-[a-z]*f|['"]?\+)/, push);
  }
  const chain = /^git fetch upstream --tags &&\n(?:.*&&\n)*.*$/m.exec(update);
  assert.ok(chain, 'the fetch is not joined to the next command');
  const steps = commands(chain[0].replaceAll('&&\n', '&& '));
  assert.deepEqual(
    steps.map((step) => step.replace(/ "\$\(gh release view .*\)"$/, ' <tag>')),
    [
      'git fetch upstream --tags',
      'git switch main',
      'git merge --ff-only <tag>',
      "git push origin 'refs/tags/slingshot@*:refs/tags/slingshot@*'",
      'git push origin main',
    ],
  );
});

test('holds no forbidden command', () => {
  for (const text of code(guide())) {
    for (const banned of [
      ' --remote',
      'wrangler deploy',
      'wrangler secret',
      'cf deploy',
      'cf@1 deploy',
      'force=true',
    ]) {
      assert.ok(!text.includes(banned), `"${banned}" in: ${text}`);
    }
  }
  for (const command of settingCommands(guide())) {
    if (!/^gh\s+secret\s+set\b/.test(command)) continue;
    assert.doesNotMatch(command, /\s(--body(?=[\s=]|$)|-b)/);
  }
});

test('uses example hostnames', () => {
  const text = guide();
  const urls = [...text.matchAll(/https?:\/\/([^\s/"'`)>|]+)/g)];
  // Bare hostnames, told from file names by their last label.
  const bare = text.matchAll(
    /(?<![\w.-])(?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|app|me|co|ai|sh|link|ly|to|us|uk)(?![\w-])/gi,
  );
  const hosts = [...urls.map((m) => m[1]), ...[...bare].map((m) => m[0])];
  assert.ok(hosts.length > 0, 'found no hostname');
  const allowed =
    /^(?:[a-z0-9-]+\.)*(?:example|github|cloudflare|microsoft|npmjs)\.com$/i;
  assert.deepEqual([...new Set(hosts)].filter((h) => !allowed.test(h)), []);
});
