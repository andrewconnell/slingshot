import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fillIncludes, readIncludes } from './doc-includes.mts';

const doc = (...lines: string[]): string => lines.join('\n');
const start = (name: string) => `<!-- include:start ${name} -->`;
const end = (name: string) => `<!-- include:end ${name} -->`;
const block = (name: string, ...lines: string[]): string =>
  doc(start(name), ...lines, end(name));
const read = (markdown: string) => readIncludes(markdown, 'setup.md');
const fill = (text: string, blocks: Record<string, string>) =>
  fillIncludes(text, 'llms.txt', new Map(Object.entries(blocks)));
const refuses = (run: () => unknown, pattern: RegExp) =>
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, pattern);
    return true;
  });

test('reads a block', () => {
  const blocks = read(
    doc('# Setup', block('fork', '', 'Fork the repo.', '', 'Clone.', ''), 'x'),
  );
  assert.deepEqual([...blocks], [['fork', 'Fork the repo.\n\nClone.']]);
});

test('reads a block from CRLF text', () => {
  const crlf = block('a', 'x', 'y').replaceAll('\n', '\r\n');
  assert.equal(read(crlf).get('a'), 'x\ny');
});

test('dedents a block inside a list item', () => {
  const blocks = read(
    doc(
      '1. Fork:',
      '',
      `    ${start('fork')}`,
      '    ```bash',
      '    gh repo fork \\',
      '      --clone',
      '',
      '    ```',
      `    ${end('fork')}`,
    ),
  );
  assert.equal(blocks.get('fork'), '```bash\ngh repo fork \\\n  --clone\n\n```');
});

test('refuses broken markers', () => {
  const cases: [string, RegExp][] = [
    [doc(start('a'), 'x'), /^setup\.md: block "a": .*no end/],
    [doc('x', end('a')), /^setup\.md: block "a": .*without a start/],
    [block('a', start('b'), 'x', end('b')), /^setup\.md: block "b": .*inside/],
    [doc(block('a', 'x'), block('a', 'y')), /^setup\.md: block "a": .*twice/],
    [block('a', '', '  '), /^setup\.md: block "a": .*empty/],
    [doc(start('a'), 'x', end('b')), /^setup\.md: block "b": .*"a"/],
    [block('A', 'x'), /^setup\.md: .*malformed.*include:start A/],
    [block('1a', 'x'), /^setup\.md: .*malformed.*1a/],
    ['<!--include:start a-->', /^setup\.md: .*malformed/],
    [`text ${start('a')}`, /^setup\.md: .*malformed/],
    ['<!-- include:begin a -->', /^setup\.md: .*malformed/],
  ];
  for (const [markdown, pattern] of cases) {
    refuses(() => read(markdown), pattern);
  }
});

test('treats markers inside code as code', () => {
  for (const [open, inner, close] of [
    ['```md', '~~~', '```'],
    ['~~~', '```', '~~~~'],
    ['````', '```', '````'],
    ['    ```', '```bash', '    ```'],
    ['1. ```', '', '   ```'],
    ['```', '        ```', '```'],
  ]) {
    assert.equal(read(doc(open, inner, start('a'), close)).size, 0, open);
  }
  assert.equal(read(`Use \`${start('a')}\` here.`).size, 0);
  assert.equal(
    read(block('a', '```', end('a'), '```')).get('a'),
    doc('```', end('a'), '```'),
  );
});

test('closes a fence opened on a list marker line', () => {
  for (const [marker, indent] of [
    ['1. ', '    '],
    ['10. ', '    '],
    ['1.  ', '    '],
  ]) {
    const list = [`${marker}\`\`\`bash`, `${indent}ls`, `${indent}\`\`\``];
    const markdown = doc(...list, block('a', 'x'), '```bash', '```');
    assert.deepEqual([...read(markdown)], [['a', 'x']], marker);
    assert.equal(read(doc(...list)).size, 0, marker);
  }
});

test('refuses a relative link after a list marker fence', () => {
  refuses(
    () =>
      read(
        block(
          'a',
          '1. ```bash',
          '    ```',
          'See [the guide](../x.md).',
          '```bash',
          '```',
        ),
      ),
    /^setup\.md: block "a": .*https:\/\//,
  );
});

test('does not read ``` inline code as a fence', () => {
  assert.equal(read(doc('``` x ``` y', block('a', 'z'))).get('a'), 'z');
});

test('refuses a code fence that is never closed', () => {
  refuses(
    () => read(doc(start('a'), '```', 'x', end('a'))),
    /^setup\.md: block "a": .*fence.*line 2/,
  );
  // Without this, the block after the fence would silently disappear.
  refuses(
    () => read(doc('```', block('a', 'x'))),
    /^setup\.md: .*fence.*line 1/,
  );
  refuses(() => fill(doc('{{> a}}', '```', '{{> a}}'), { a: 'x' }), /fence/);
});

test('refuses a relative link', () => {
  for (const line of [
    '[a](../x.md)',
    '[a](#x)',
    '![a](img.png)',
    '[a](http://example.com)',
    '[![a](https://example.com/i.png)](x.md)',
    '[`a`](x.md)',
    '[a]: ../x.md',
    '   [a]: <../x.md> "title"',
    '1. [a]: x.md',
  ]) {
    refuses(
      () => read(block('b', line)),
      /^setup\.md: block "b": .*https:\/\//,
    );
  }
});

test('passes https links and link-shaped code', () => {
  for (const line of [
    '[a](https://example.com/x#y) ![b](https://example.com/i.png "t")',
    '[a]: https://example.com',
    '[a]: <https://example.com>',
    'Write `[a](../x.md)` or ``[a](`#x`)``.',
    '```md\n[a](../x.md)\n[b]: #x\n```',
  ]) {
    assert.equal(read(block('b', line)).get('b'), line);
  }
  assert.equal(read(doc('[a](../x.md)', block('b', 'y'))).get('b'), 'y');
});

test('fills references', () => {
  const fork = "echo $& $$ $' {{version}}\n{{> other}}";
  assert.equal(
    fill('# Run\n\n{{> fork}}\n\n{{version}}\n', { fork }),
    `# Run\n\n${fork}\n\n{{version}}\n`,
  );
});

test('indents a block like its reference', () => {
  assert.equal(
    fill('1. Run:\n\n   {{> a}}', { a: 'x\n\n  y' }),
    '1. Run:\n\n   x\n\n     y',
  );
});

test('leaves references inside code alone', () => {
  const text = '{{> a}}\n```\n{{> nope}}\n```\nType `{{> nope}}`.';
  assert.equal(fill(text, { a: 'x' }), text.replace('{{> a}}', 'x'));
});

test('refuses an unknown reference', () => {
  refuses(() => fill('{{> nope}}', {}), /^llms\.txt: block "nope": /);
});

test('refuses a malformed reference', () => {
  for (const line of ['{{> A}}', '{{>a}}', 'see {{> a}}', '{{> a }}']) {
    refuses(
      () => fill(doc('{{> a}}', line), { a: 'x' }),
      /^llms\.txt: .*malformed/,
    );
  }
});

test('refuses an unused block', () => {
  refuses(
    () => fill('{{> a}}', { a: 'x', b: 'y' }),
    /^llms\.txt: block "b": /,
  );
});

test('allows a block to be used twice', () => {
  assert.equal(fill('{{> a}}\n-\n{{> a}}', { a: 'x' }), 'x\n-\nx');
});
