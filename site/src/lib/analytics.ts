// The page's one event dispatcher. Every tracked action calls
// trackEvent(name, props), which fans out to the sinks the build turned
// on: Ahrefs custom events, sent the way andrewconnell.com's AhrefsSink
// sends them, and the shared consent script, which passes them to GA4,
// Clarity and App Insights as the visitor's choice allows. With no sink
// configured it does nothing, and it never throws: analytics must never
// break the page.
//
// Properties are fixed values chosen by the code (a host, a theme),
// never text a visitor typed.
import type { Analytics } from "../content/types";

export const EVENTS = [
  "site/copy_install_command",
  "site/copy_workflow_line",
  "site/copy_agent_prompt",
  "site/open_llms_txt",
  "site/outbound_click",
  "site/theme_toggle",
] as const;

export type EventName = (typeof EVENTS)[number];
export type EventProps = Record<string, string>;

export interface Sink {
  track(name: EventName, props: EventProps): void;
}

let sinks: Sink[] = [];

/** Replaces the sinks trackEvent fans out to. `startAnalytics` calls it; tests call it with fakes. */
export function setSinks(next: Sink[]): void {
  sinks = next;
}

/** Sends one event to every configured sink. Never throws; a no-op with none. */
export function trackEvent(name: EventName, props: EventProps = {}): void {
  for (const sink of sinks) {
    try {
      sink.track(name, props);
    } catch {
      // a broken sink must not stop the others, or the click that fired it
    }
  }
}

interface AhrefsWindow {
  AhrefsAnalytics?: { sendEvent?: (name: string, options?: { props: Record<string, string> }) => void };
}

/**
 * Ahrefs custom events through the global its analytics.js defines. The
 * script loads async, so the global is read on every call; an event sent
 * before it loads is dropped, as it is on andrewconnell.com.
 */
export function ahrefsSink(win: Window = window): Sink {
  return {
    track(name, props) {
      const send = (win as unknown as AhrefsWindow).AhrefsAnalytics?.sendEvent;
      if (typeof send !== "function") return;
      if (Object.keys(props).length > 0) send(name, { props });
      else send(name);
    },
  };
}

type SiteEvent = [name: string, props: EventProps];

declare global {
  interface Window {
    /** A queue until the shared consent script loads, then the script's own `push`. */
    acSiteEvents?: { push(event: SiteEvent): unknown };
  }
}

/**
 * Events for the shared consent script (CONSENT_SCRIPT in
 * generate/head.ts). The global is read on every call, because the script
 * replaces it; an event sent before then waits in the array.
 */
export function siteEventsSink(win: Window = window): Sink {
  return {
    track(name, props) {
      (win.acSiteEvents ??= [] as SiteEvent[]).push([name, props]);
    },
  };
}

const GITHUB_HOSTS = new Set(["github.com", "www.github.com"]);
const NPM_HOSTS = new Set(["www.npmjs.com", "npmjs.com"]);

/**
 * The event a click on a link sends, if any: llms.txt on this site, or a
 * link out to GitHub, the Marketplace or npm. Other links send nothing.
 */
export function linkEvent(href: string, pageUrl: string): [EventName, EventProps] | undefined {
  let url: URL;
  let page: URL;
  try {
    url = new URL(href, pageUrl);
    page = new URL(pageUrl);
  } catch {
    return undefined;
  }
  if (url.origin === page.origin) return url.pathname.endsWith("/llms.txt") ? ["site/open_llms_txt", {}] : undefined;
  const host = url.hostname.toLowerCase();
  if (GITHUB_HOSTS.has(host)) {
    return ["site/outbound_click", { host, target: url.pathname.startsWith("/marketplace/") ? "marketplace" : "github" }];
  }
  if (NPM_HOSTS.has(host)) return ["site/outbound_click", { host, target: "npm" }];
  return undefined;
}

/**
 * One delegated listener for every link on the page, primary and middle
 * clicks both. Returns a function that removes it.
 */
export function trackLinks(doc: Document, track: typeof trackEvent = trackEvent): () => void {
  const onClick = (event: MouseEvent) => {
    if (event.type === "auxclick" && event.button !== 1) return;
    const target = event.target as Element | null;
    const anchor = target?.closest?.("a[href]");
    if (!anchor) return;
    const hit = linkEvent(anchor.getAttribute("href") ?? "", doc.location?.href ?? "");
    if (hit) track(...hit);
  };
  doc.addEventListener("click", onClick, true);
  doc.addEventListener("auxclick", onClick, true);
  return () => {
    doc.removeEventListener("click", onClick, true);
    doc.removeEventListener("auxclick", onClick, true);
  };
}

/**
 * Turns on the sinks the build configured and the link listener. Called
 * once from main.tsx; does nothing when the build has no analytics.
 * Returns a function that removes the link listener.
 */
export function startAnalytics(config: Analytics | undefined, win: Window = window): () => void {
  if (!config) return () => {};
  const consentScript = config.ga4Id || config.clarityId || config.appInsights;
  setSinks([...(config.ahrefsKey ? [ahrefsSink(win)] : []), ...(consentScript ? [siteEventsSink(win)] : [])]);
  return trackLinks(win.document);
}
