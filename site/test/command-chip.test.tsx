// @vitest-environment happy-dom
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CommandChip, type CommandTab } from "../src/components/CommandChip";
import { mount } from "./dom";

const tabs: CommandTab[] = [
  { label: "Terminal", value: "npx tool init", kind: "command", copyLabel: "Copy install command" },
  { label: "Agent", value: "Read the runbook", kind: "prompt", copyLabel: "Copy agent prompt" },
  { label: "Third", value: "third", kind: "prompt", copyLabel: "Copy third" },
];

const key = (el: Element, k: string) => act(() => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })));

describe("CommandChip", () => {
  it("renders nothing without tabs, and a plain chip for one", () => {
    expect(renderToStaticMarkup(<CommandChip tabs={[]} />)).toBe("");
    const one = renderToStaticMarkup(<CommandChip tabs={[tabs[0] as CommandTab]} />);
    expect(one).not.toContain('role="tablist"');
    expect(one).toContain("npx tool init");
  });

  it("shows a snippet on one scrollable line, with no prompt sign", () => {
    const snippet: CommandTab = { label: "Workflow", value: "uses: a/b@v1", kind: "snippet", copyLabel: "Copy workflow line" };
    const { container, unmount } = mount(<CommandChip tabs={[snippet]} />);
    const code = container.querySelector("code");
    expect(code?.textContent).toBe("uses: a/b@v1");
    expect(code?.getAttribute("tabindex")).toBe("0");
    expect(code?.className).toContain("whitespace-nowrap");
    expect(container.textContent).not.toContain("$");
    unmount();
  });

  it("switches tabs by click and by arrow, Home and End keys", () => {
    const { container, unmount } = mount(<CommandChip tabs={tabs} />);
    const tabEls = () => [...container.querySelectorAll('[role="tab"]')];
    const panel = () => container.querySelector('[role="tabpanel"]')?.textContent;
    expect(panel()).toContain("npx tool init");
    act(() => (tabEls()[1] as HTMLElement).click());
    expect(panel()).toContain("Read the runbook");
    expect(tabEls()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(tabEls()[1]?.getAttribute("tabindex")).toBe("0");
    expect(tabEls()[0]?.getAttribute("tabindex")).toBe("-1");
    key(tabEls()[1] as Element, "ArrowRight");
    expect(panel()).toContain("third");
    key(tabEls()[2] as Element, "ArrowRight");
    expect(panel()).toContain("npx tool init");
    key(tabEls()[0] as Element, "ArrowLeft");
    expect(panel()).toContain("third");
    key(tabEls()[2] as Element, "Home");
    expect(panel()).toContain("npx tool init");
    key(tabEls()[0] as Element, "End");
    expect(panel()).toContain("third");
    expect(document.activeElement).toBe(tabEls()[2]);
    key(tabEls()[2] as Element, "a");
    expect(panel()).toContain("third");
    unmount();
  });
});
