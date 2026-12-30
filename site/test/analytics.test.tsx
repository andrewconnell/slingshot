// @vitest-environment happy-dom
// The event dispatcher, its sinks, and the UI actions that send events.
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { AgentCard } from "../src/components/AgentCard";
import {
  ahrefsSink,
  EVENTS,
  linkEvent,
  setSinks,
  siteEventsSink,
  startAnalytics,
  trackEvent,
  trackLinks,
  type EventName,
  type EventProps,
} from "../src/lib/analytics";
import type { Analytics } from "../src/content/types";
import { mount, stubMatchMedia } from "./dom";
import { fullContent, realSite } from "./helpers";

type Call = [EventName, EventProps];
const PAGE = "https://slingshot.andrewconnell.com/";

/** A sink that records every call. */
function recorder(): { calls: Call[]; sink: { track: (n: EventName, p: EventProps) => void } } {
  const calls: Call[] = [];
  return { calls, sink: { track: (n, p) => void calls.push([n, p]) } };
}

afterEach(() => {
  setSinks([]);
  vi.restoreAllMocks();
  delete (window as { AhrefsAnalytics?: unknown }).AhrefsAnalytics;
  delete window.acSiteEvents;
});

describe("trackEvent", () => {
  it("is a no-op with no sink", () => {
    expect(() => trackEvent("site/open_llms_txt")).not.toThrow();
  });

  it("fans out to every sink, in order, with empty props by default", () => {
    const a = recorder();
    const b = recorder();
    setSinks([a.sink, b.sink]);
    trackEvent("site/theme_toggle", { theme: "dark" });
    trackEvent("site/open_llms_txt");
    expect(a.calls).toEqual([["site/theme_toggle", { theme: "dark" }], ["site/open_llms_txt", {}]]);
    expect(b.calls).toEqual(a.calls);
  });

  it("never throws, and a failing sink does not stop the next", () => {
    const b = recorder();
    setSinks([{ track: () => { throw new Error("boom"); } }, b.sink]);
    expect(() => trackEvent("site/copy_install_command")).not.toThrow();
    expect(b.calls).toHaveLength(1);
  });

  it("names every event under site/", () => {
    for (const name of EVENTS) expect(name).toMatch(/^site\/[a-z_]+$/);
  });
});

describe("ahrefsSink", () => {
  it("sends through window.AhrefsAnalytics, with props only when there are some", () => {
    const sendEvent = vi.fn();
    (window as { AhrefsAnalytics?: unknown }).AhrefsAnalytics = { sendEvent };
    const sink = ahrefsSink(window);
    sink.track("site/outbound_click", { host: "github.com", target: "github" });
    sink.track("site/open_llms_txt", {});
    expect(sendEvent.mock.calls).toEqual([["site/outbound_click", { props: { host: "github.com", target: "github" } }], ["site/open_llms_txt"]]);
  });

  it("drops events until analytics.js has loaded", () => {
    expect(() => ahrefsSink(window).track("site/open_llms_txt", {})).not.toThrow();
  });
});

describe("siteEventsSink", () => {
  it("queues events until the consent script loads", () => {
    const sink = siteEventsSink(window);
    sink.track("site/theme_toggle", { theme: "dark" });
    sink.track("site/open_llms_txt", {});
    expect(window.acSiteEvents).toEqual([["site/theme_toggle", { theme: "dark" }], ["site/open_llms_txt", {}]]);
  });

  it("sends to whatever the consent script put in the queue's place", () => {
    const sink = siteEventsSink(window);
    sink.track("site/open_llms_txt", {});
    const push = vi.fn();
    window.acSiteEvents = { push };
    sink.track("site/theme_toggle", { theme: "light" });
    expect(push.mock.calls).toEqual([[["site/theme_toggle", { theme: "light" }]]]);
  });
});

describe("linkEvent", () => {
  const cases: [string, Call | undefined][] = [
    ["llms.txt", ["site/open_llms_txt", {}]],
    [`${PAGE}llms.txt`, ["site/open_llms_txt", {}]],
    ["https://github.com/andrewconnell/slingshot", ["site/outbound_click", { host: "github.com", target: "github" }]],
    ["https://github.com/marketplace/actions/x", ["site/outbound_click", { host: "github.com", target: "marketplace" }]],
    ["https://www.npmjs.com/package/example", ["site/outbound_click", { host: "www.npmjs.com", target: "npm" }]],
    ["#quick-start", undefined],
    ["index.md", undefined],
    ["https://www.andrewconnell.com/", undefined],
    ["https://example.com/llms.txt", undefined],
    ["http://[bad", undefined],
  ];
  for (const [href, want] of cases) {
    it(`${href} -> ${want?.[0] ?? "nothing"}`, () => expect(linkEvent(href, PAGE)).toEqual(want));
  }

  it("sends nothing when the page URL cannot be parsed", () => {
    expect(linkEvent("llms.txt", "")).toBeUndefined();
  });
});

describe("startAnalytics", () => {
  it("does nothing without a config", () => {
    const add = vi.spyOn(document, "addEventListener");
    startAnalytics(undefined)();
    expect(add).not.toHaveBeenCalled();
  });

  it("listens for link clicks", () => {
    const add = vi.spyOn(document, "addEventListener");
    const stop = startAnalytics({ ahrefsKey: "k", privacyNote: "n" }, window);
    expect(add.mock.calls.map((c) => c[0])).toEqual(["click", "auxclick"]);
    stop();
  });

  const appInsights = { connectionString: "cs", cloudRole: "r" };
  it.each<[string, Omit<Analytics, "privacyNote">, { ahrefs: boolean; queue: boolean }]>([
    ["Ahrefs", { ahrefsKey: "k" }, { ahrefs: true, queue: false }],
    ["Cloudflare, which takes no events", { cloudflareToken: "t" }, { ahrefs: false, queue: false }],
    ["GA4", { ga4Id: "g" }, { ahrefs: false, queue: true }],
    ["Clarity", { clarityId: "c" }, { ahrefs: false, queue: true }],
    ["App Insights", { appInsights }, { ahrefs: false, queue: true }],
    ["Ahrefs and GA4", { ahrefsKey: "k", ga4Id: "g" }, { ahrefs: true, queue: true }],
  ])("sends events where they are read: %s", (_, analytics, want) => {
    const sendEvent = vi.fn();
    (window as { AhrefsAnalytics?: unknown }).AhrefsAnalytics = { sendEvent };
    const stop = startAnalytics({ ...analytics, privacyNote: "n" }, window);
    trackEvent("site/open_llms_txt");
    expect(sendEvent).toHaveBeenCalledTimes(want.ahrefs ? 1 : 0);
    expect(window.acSiteEvents).toEqual(want.queue ? [["site/open_llms_txt", {}]] : undefined);
    stop();
  });
});

describe("events wired to the page", () => {
  let rec: ReturnType<typeof recorder>;
  let stopLinks: () => void = () => {};
  beforeEach(() => {
    rec = recorder();
    setSinks([rec.sink]);
    stubMatchMedia(false);
    localStorage.clear();
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {} }, configurable: true });
    stopLinks = trackLinks(document);
  });
  afterEach(() => {
    stopLinks();
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
  });

  const flush = () => act(async () => {});
  const click = (el: Element | null | undefined) => act(() => (el as HTMLElement).click());

  it("copying an install command sends site/copy_install_command", async () => {
    const { content } = realSite();
    const { container, unmount } = mount(<App content={{ ...content, hero: { ...content.hero, installCommand: "npx tool" } }} />);
    click(container.querySelector('button[aria-label="Copy install command"]'));
    await flush();
    expect(rec.calls).toEqual([["site/copy_install_command", {}]]);
    unmount();
  });

  it("copying the workflow line sends site/copy_workflow_line", async () => {
    const { container, unmount } = mount(<App content={fullContent()} />);
    click(container.querySelector('button[aria-label="Copy workflow line"]'));
    await flush();
    expect(rec.calls).toEqual([["site/copy_workflow_line", {}]]);
    unmount();
  });

  it("copying the agent prompt, from the hero chip, its tab or the card, sends site/copy_agent_prompt", async () => {
    const { content } = realSite();
    const chip = mount(<App content={content} />);
    click(chip.container.querySelector('section[aria-labelledby="hero-title"] button[aria-label="Copy agent prompt"]'));
    await flush();
    chip.unmount();
    const tabbed = mount(<App content={fullContent()} />);
    click([...tabbed.container.querySelectorAll('[role="tab"]')].find((t) => t.textContent === "Agent"));
    click(tabbed.container.querySelector('[role="tabpanel"] button[aria-label="Copy agent prompt"]'));
    await flush();
    tabbed.unmount();
    const card = mount(<AgentCard agent={content.agent!} />);
    click(card.container.querySelector('button[aria-label="Copy agent prompt"]'));
    await flush();
    card.unmount();
    expect(rec.calls).toEqual(Array.from({ length: 3 }, () => ["site/copy_agent_prompt", {}]));
  });

  it("a quick start snippet copy and a failed copy send nothing", async () => {
    const { container, unmount } = mount(<App content={fullContent()} />);
    click(container.querySelector('button[aria-label="Copy bash snippet"]'));
    await flush();
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => { throw new Error("denied"); } }, configurable: true });
    click(container.querySelector('button[aria-label="Copy agent prompt"]'));
    await flush();
    expect(rec.calls).toEqual([]);
    unmount();
  });

  it("the theme toggle sends site/theme_toggle with the new theme", () => {
    const { container, unmount } = mount(<App content={realSite().content} />);
    click(container.querySelector('button[aria-label="Switch to dark theme"]'));
    click(container.querySelector('button[aria-label="Switch to light theme"]'));
    expect(rec.calls).toEqual([["site/theme_toggle", { theme: "dark" }], ["site/theme_toggle", { theme: "light" }]]);
    unmount();
  });

  it("links to llms.txt, GitHub, the Marketplace and npm send their events; others send none", () => {
    const { content } = realSite();
    const links = [...content.footer.links, "[Marketplace](https://github.com/marketplace/actions/x) and [npm](https://www.npmjs.com/package/x)"];
    const { container, unmount } = mount(<App content={{ ...content, footer: { ...content.footer, links } }} />);
    // keep happy-dom from navigating
    container.addEventListener("click", (e) => e.preventDefault());
    const link = (pred: (a: HTMLAnchorElement) => boolean) => [...container.querySelectorAll("a")].find(pred);
    click(link((a) => a.getAttribute("href") === "llms.txt"));
    click(link((a) => a.href === "https://github.com/andrewconnell/slingshot"));
    click(link((a) => a.href.startsWith("https://github.com/marketplace/")));
    click(link((a) => a.href.startsWith("https://www.npmjs.com/")));
    click(link((a) => a.href === "https://www.andrewconnell.com/"));
    click(link((a) => a.getAttribute("href") === "#quick-start"));
    expect(rec.calls).toEqual([
      ["site/open_llms_txt", {}],
      ["site/outbound_click", { host: "github.com", target: "github" }],
      ["site/outbound_click", { host: "github.com", target: "marketplace" }],
      ["site/outbound_click", { host: "www.npmjs.com", target: "npm" }],
    ]);
    unmount();
  });

  it("a middle click counts, a right click does not, and the listener comes off", () => {
    const a = document.createElement("a");
    a.href = "https://github.com/x";
    a.innerHTML = "<span>x</span>";
    document.body.appendChild(a);
    const span = a.querySelector("span")!;
    span.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    span.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 2 }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    stopLinks();
    span.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(rec.calls).toEqual([["site/outbound_click", { host: "github.com", target: "github" }]]);
    a.remove();
  });
});

describe("the footer privacy note", () => {
  const { content } = realSite();

  it("is absent when the build has no analytics", () => {
    const { container, unmount } = mount(<App content={content} />);
    expect(container.querySelector("footer")?.textContent).not.toContain("Analytics on this site");
    unmount();
  });

  it("puts the links on a line of their own, below the sentence", () => {
    const privacyNote = "The note.\n[Privacy](https://example.com/p) [Cookie Preferences](https://www.andrewconnell.com/#cookie-preferences)";
    const { container, unmount } = mount(<App content={{ ...content, analytics: { ahrefsKey: "k", privacyNote } }} />);
    // the hosted script opens its dialog only for this exact href
    const link = container.querySelector('footer a[href="https://www.andrewconnell.com/#cookie-preferences"]');
    const line = link?.parentElement;
    expect(line?.textContent).toBe("Privacy Cookie Preferences");
    expect(line?.className.split(" ")).toContain("block");
    expect(line?.parentElement?.textContent).toBe("The note.Privacy Cookie Preferences");
    unmount();
  });

  it("is one line when the note has no links", () => {
    const { container, unmount } = mount(<App content={{ ...content, analytics: { ahrefsKey: "k", privacyNote: "Only a note." } }} />);
    expect(container.querySelector("footer")?.innerHTML).toContain(">Only a note.</p>");
    unmount();
  });
});
