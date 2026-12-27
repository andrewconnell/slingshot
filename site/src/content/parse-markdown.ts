// The small, strict Markdown shapes the section files under
// content/sections/ use. This is not a general Markdown parser: each
// section file is YAML front matter plus one of two body shapes, and
// anything else is a content error with the file and line in it.
//
//   blocks: `## Title {icon=name}` headings, each followed by one
//           paragraph (How it works, Features)
//   steps:  `1. ` list items, each one paragraph plus an optional
//           fenced code block indented under it (Quick start)
import { parse as parseYaml } from "yaml";

export class ContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentError";
  }
}

export interface FrontMatter {
  data: unknown;
  body: string;
  /** 1-based line of the body's first line in the file. */
  bodyLine: number;
}

/** Splits `---` YAML front matter from the body. The front matter is required. */
export function parseFrontMatter(text: string, file: string): FrontMatter {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") throw new ContentError(`${file}: must start with a --- front matter line`);
  const end = lines.indexOf("---", 1);
  if (end === -1) throw new ContentError(`${file}: front matter has no closing --- line`);
  let data: unknown;
  try {
    data = parseYaml(lines.slice(1, end).join("\n"));
  } catch (err) {
    throw new ContentError(`${file}: front matter is not valid YAML: ${(err as Error).message}`);
  }
  return { data, body: lines.slice(end + 1).join("\n"), bodyLine: end + 2 };
}

/** Joins a paragraph's lines into one line of inline Markdown. */
function paragraph(lines: string[]): string {
  return lines
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" ");
}

export interface Block {
  title: string;
  /** Attributes from a trailing `{key=value ...}` on the heading. */
  attrs: Record<string, string>;
  text: string;
}

const HEADING = /^## +(.+?)(?: +\{([^}]*)\})? *$/;

function parseAttrs(raw: string | undefined, where: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  if (!raw) return attrs;
  for (const pair of raw.trim().split(/\s+/)) {
    const match = /^([a-z][a-z0-9-]*)=(\S+)$/.exec(pair);
    if (!match) throw new ContentError(`${where}: heading attribute "${pair}" must be key=value`);
    attrs[match[1] as string] = match[2] as string;
  }
  return attrs;
}

/** `## Title` blocks, each with exactly one paragraph of text. */
export function parseBlocks(body: string, file: string, firstLine = 1): Block[] {
  const blocks: Block[] = [];
  let current: { title: string; attrs: Record<string, string>; lines: string[]; line: number } | null = null;
  const finish = () => {
    if (!current) return;
    const text = paragraph(current.lines);
    if (!text) throw new ContentError(`${file}:${current.line}: "${current.title}" has no text under it`);
    blocks.push({ title: current.title, attrs: current.attrs, text });
  };
  body.split("\n").forEach((line, i) => {
    const where = `${file}:${firstLine + i}`;
    const heading = HEADING.exec(line);
    if (heading) {
      finish();
      current = { title: (heading[1] as string).trim(), attrs: parseAttrs(heading[2], where), lines: [], line: firstLine + i };
      return;
    }
    if (!line.trim()) {
      if (current && current.lines.some((l) => l.trim())) current.lines.push("");
      return;
    }
    if (/^#/.test(line)) throw new ContentError(`${where}: only ## headings are allowed here`);
    if (!current) throw new ContentError(`${where}: text before the first ## heading`);
    if (current.lines.includes("")) throw new ContentError(`${where}: "${current.title}" may hold one paragraph only`);
    current.lines.push(line);
  });
  finish();
  if (blocks.length === 0) throw new ContentError(`${file}: has no ## headings`);
  return blocks;
}

export interface Step {
  text: string;
  code?: { value: string; language?: string };
}

const ITEM = /^1\. +(.*)$/;
const FENCE = /^```([A-Za-z0-9_+-]*)\s*$/;

/**
 * `1. ` list items. Continuation lines are indented four spaces; a fenced
 * code block inside an item is kept verbatim (minus that indent) and must
 * come after the item's paragraph.
 */
export function parseSteps(body: string, file: string, firstLine = 1): Step[] {
  interface Raw {
    line: number;
    lines: string[];
  }
  const items: Raw[] = [];
  body.split("\n").forEach((line, i) => {
    const where = `${file}:${firstLine + i}`;
    const item = ITEM.exec(line);
    if (item) {
      items.push({ line: firstLine + i, lines: [item[1] as string] });
      return;
    }
    const last = items[items.length - 1];
    if (!line.trim()) {
      last?.lines.push("");
      return;
    }
    if (/^\d+\. /.test(line)) throw new ContentError(`${where}: number every list item "1." (MARKDOWN.md)`);
    if (!last) throw new ContentError(`${where}: text before the first "1. " list item`);
    if (!line.startsWith("    ")) throw new ContentError(`${where}: indent text under a list item by four spaces`);
    last.lines.push(line.slice(4));
  });

  if (items.length === 0) throw new ContentError(`${file}: has no "1. " list items`);
  return items.map((raw) => {
    const where = `${file}:${raw.line}`;
    const fenceAt = raw.lines.findIndex((l) => FENCE.test(l));
    const textLines = fenceAt === -1 ? raw.lines : raw.lines.slice(0, fenceAt);
    if (textLines.some((l, i) => !l.trim() && textLines.slice(i).some((r) => r.trim()))) {
      throw new ContentError(`${where}: a step may hold one paragraph, then an optional code block`);
    }
    const text = paragraph(textLines);
    if (!text) throw new ContentError(`${where}: list item has no text`);
    if (fenceAt === -1) return { text };

    const open = FENCE.exec(raw.lines[fenceAt] as string) as RegExpExecArray;
    const closeAt = raw.lines.findIndex((l, i) => i > fenceAt && l.trim() === "```");
    if (closeAt === -1) throw new ContentError(`${where}: code block is not closed`);
    if (raw.lines.slice(closeAt + 1).some((l) => l.trim())) {
      throw new ContentError(`${where}: nothing may follow the code block in a step`);
    }
    const value = raw.lines.slice(fenceAt + 1, closeAt).join("\n");
    if (!value.trim()) throw new ContentError(`${where}: code block is empty`);
    const language = open[1];
    return { text, code: language ? { value, language } : { value } };
  });
}
