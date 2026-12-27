import { describe, expect, it } from "vitest";
import { parseBlocks, parseFrontMatter, parseSteps } from "../src/content/parse-markdown.ts";

describe("parseFrontMatter", () => {
  it("splits YAML from the body and reports where the body starts", () => {
    const fm = parseFrontMatter("---\ntitle: T\n---\n\nbody\n", "f.md");
    expect(fm.data).toEqual({ title: "T" });
    expect(fm.body).toBe("\nbody\n");
    expect(fm.bodyLine).toBe(4);
  });

  it("accepts CRLF line endings", () => {
    expect(parseFrontMatter("---\r\na: 1\r\n---\r\nx", "f.md").data).toEqual({ a: 1 });
  });

  it.each([
    ["no opening line", "title: T\n---\n", /must start with a --- front matter line/],
    ["no closing line", "---\ntitle: T\n", /front matter has no closing --- line/],
    ["bad YAML", "---\ntitle: [x\n---\n", /front matter is not valid YAML/],
  ])("rejects %s", (_, text, message) => {
    expect(() => parseFrontMatter(text, "f.md")).toThrow(message);
  });
});

describe("parseBlocks", () => {
  it("reads headings, attributes and one paragraph each, joining wrapped lines", () => {
    const blocks = parseBlocks("\n## One {icon=bot}\n\nFirst line\nsecond line.\n\n## Two\nText.\n", "f.md");
    expect(blocks).toEqual([
      { title: "One", attrs: { icon: "bot" }, text: "First line second line." },
      { title: "Two", attrs: {}, text: "Text." },
    ]);
  });

  it.each([
    ["text before a heading", "Intro\n## A\nx", /f.md:1: text before the first ## heading/],
    ["another heading level", "## A\nx\n### B\n", /f.md:3: only ## headings are allowed here/],
    ["two paragraphs", "## A\nx\n\ny\n", /f.md:4: "A" may hold one paragraph only/],
    ["an empty block", "## A\n\n## B\nx", /f.md:1: "A" has no text under it/],
    ["no headings", "\n\n", /f.md: has no ## headings/],
    ["a malformed attribute", "## A {icon}\nx", /heading attribute "icon" must be key=value/],
  ])("rejects %s", (_, body, message) => {
    expect(() => parseBlocks(body, "f.md")).toThrow(message);
  });

  it("offsets line numbers by the body's first line", () => {
    expect(() => parseBlocks("oops", "f.md", 10)).toThrow(/f.md:10:/);
  });
});

describe("parseSteps", () => {
  it("reads items with optional code blocks, keeping code indentation", () => {
    const body = [
      "1. Do **this**",
      "    and that.",
      "",
      "    ```bash",
      "    if true; then",
      "      echo hi",
      "    fi",
      "    ```",
      "",
      "1. Then this.",
      "",
      "1. Plain fence.",
      "",
      "    ```",
      "    x",
      "    ```",
    ].join("\n");
    expect(parseSteps(body, "f.md")).toEqual([
      { text: "Do **this** and that.", code: { language: "bash", value: "if true; then\n  echo hi\nfi" } },
      { text: "Then this." },
      { text: "Plain fence.", code: { value: "x" } },
    ]);
  });

  it.each([
    ["hand numbering", "1. a\n2. b", /f.md:2: number every list item "1."/],
    ["text before the list", "intro\n1. a", /f.md:1: text before the first "1. " list item/],
    ["an unindented continuation", "1. a\nb", /indent text under a list item by four spaces/],
    ["no items", "\n", /has no "1. " list items/],
    ["an empty item", "1. \n", /list item has no text/],
    ["two paragraphs", "1. a\n\n    b", /one paragraph, then an optional code block/],
    ["an unclosed fence", "1. a\n\n    ```bash\n    x", /code block is not closed/],
    ["text after the fence", "1. a\n\n    ```\n    x\n    ```\n    more", /nothing may follow the code block/],
    ["an empty fence", "1. a\n\n    ```\n    ```", /code block is empty/],
  ])("rejects %s", (_, body, message) => {
    expect(() => parseSteps(body, "f.md")).toThrow(message);
  });
});
