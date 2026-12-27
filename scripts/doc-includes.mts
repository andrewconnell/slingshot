// Named include blocks: docs/setup.md marks them, and other documents
// copy them by reference. No Node imports, so any build can load this.

const FENCE = /^([ \t]*)(?:(?:[-*+]|\d+[.)])[ \t]+)?(`{3,}(?=[^`]*$)|~{3,})/;
const CODE_SPAN = /(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g;
const MARKER =
  /^[ \t]*<!-- include:(start|end) ([a-z][a-z0-9-]*) -->[ \t]*$/;
const REFERENCE = /^([ \t]*)\{\{> ([a-z][a-z0-9-]*)\}\}[ \t]*$/;
const INLINE_TARGET = /\]\(\s*<?([^)\s>]*)/g;
const DEFINITION_TARGET =
  /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\[(?!\^)[^\]]+\]:\s*<?([^\s>]*)/;

interface Line {
  text: string;
  // The line with its code spans masked, or null inside a code fence.
  prose: string | null;
}

function scan(text: string): { lines: Line[]; openFence: number | null } {
  let fence: { run: string; column: number; line: number } | null = null;
  const lines: Line[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = FENCE.exec(line);
    let prose: string | null = null;
    if (fence) {
      const closes =
        match !== null &&
        match[2].startsWith(fence.run) &&
        match[1].length <= fence.column + 3 &&
        line.trim() === match[2];
      if (closes) fence = null;
    } else if (match) {
      // The column of the backticks, past any list marker.
      const column = match[0].length - match[2].length;
      fence = { run: match[2], column, line: lines.length + 1 };
    } else {
      prose = line.replace(CODE_SPAN, 'code');
    }
    lines.push({ text: line, prose });
  }
  return { lines, openFence: fence?.line ?? null };
}

function dedent(lines: string[]): string {
  const filled = lines.filter((line) => line.trim() !== '');
  const indent = Math.min(...filled.map((line) => line.search(/\S/)));
  const first = lines.indexOf(filled[0]);
  const last = lines.lastIndexOf(filled[filled.length - 1]);
  return lines
    .slice(first, last + 1)
    .map((line) => line.slice(indent))
    .join('\n');
}

function relativeTarget(prose: string): string | undefined {
  const targets = [...prose.matchAll(INLINE_TARGET)].map((match) => match[1]);
  const definition = DEFINITION_TARGET.exec(prose);
  if (definition) targets.push(definition[1]);
  return targets.find((target) => !target.startsWith('https://'));
}

export function readIncludes(
  markdown: string,
  file: string,
): Map<string, string> {
  const fail = (problem: string) => new Error(`${file}: ${problem}`);
  const blocks = new Map<string, string>();
  let open: { name: string; lines: string[] } | null = null;
  const { lines, openFence } = scan(markdown);
  for (const { text, prose } of lines) {
    if (prose !== null && /<!--\s*include\b/i.test(prose)) {
      const marker = MARKER.exec(text);
      if (!marker) throw fail(`malformed include marker: ${text.trim()}`);
      const [, kind, name] = marker;
      const inBlock = `block "${name}":`;
      if (kind === 'start') {
        if (open) throw fail(`${inBlock} starts inside "${open.name}"`);
        if (blocks.has(name)) throw fail(`${inBlock} is defined twice`);
        open = { name, lines: [] };
      } else {
        if (!open) throw fail(`${inBlock} has an end without a start`);
        if (open.name !== name) {
          throw fail(`${inBlock} ends while "${open.name}" is open`);
        }
        if (open.lines.every((line) => line.trim() === '')) {
          throw fail(`${inBlock} is empty`);
        }
        blocks.set(name, dedent(open.lines));
        open = null;
      }
      continue;
    }
    if (!open) continue;
    open.lines.push(text);
    const target = prose === null ? undefined : relativeTarget(prose);
    if (target !== undefined) {
      throw fail(
        `block "${open.name}": link "${target}" does not start with https://`,
      );
    }
  }
  // An open fence hides every marker after it, so it is never ignored.
  if (openFence !== null) {
    const inBlock = open ? `block "${open.name}": ` : '';
    throw fail(`${inBlock}code fence opened on line ${openFence} never closes`);
  }
  if (open) throw fail(`block "${open.name}": has no end marker`);
  return blocks;
}

export function fillIncludes(
  text: string,
  file: string,
  blocks: ReadonlyMap<string, string>,
): string {
  const fail = (problem: string) => new Error(`${file}: ${problem}`);
  const used = new Set<string>();
  const { lines, openFence } = scan(text);
  if (openFence !== null) {
    throw fail(`code fence opened on line ${openFence} never closes`);
  }
  const filled = lines.map(({ text: line, prose }) => {
    if (prose === null || !prose.includes('{{>')) return line;
    const reference = REFERENCE.exec(line);
    if (!reference) throw fail(`malformed block reference: ${line.trim()}`);
    const [, indent, name] = reference;
    const block = blocks.get(name);
    if (block === undefined) throw fail(`block "${name}": is not defined`);
    used.add(name);
    return block
      .split('\n')
      .map((row) => (row === '' ? row : indent + row))
      .join('\n');
  });
  for (const name of blocks.keys()) {
    if (!used.has(name)) throw fail(`block "${name}": is never referenced`);
  }
  return filled.join('\n');
}
