// The checks behind tools/monitor.mts, the daily product-site monitor
// (.github/workflows/site-monitor.yml). Everything that touches the
// network or gh is passed in, so test/monitor.test.ts runs it all
// without either.

export const DEFAULT_URL = "https://slingshot.andrewconnell.com/";
/** Paths under the site URL that must answer 200: the page and the agent files. */
export const PATHS = ["", "llms.txt", "index.md", "robots.txt", "sitemap.xml"] as const;
/** Fail when the certificate expires in this many days or fewer. */
export const MIN_CERT_DAYS = 14;
export const ISSUE_TITLE = "Product site check failed";
/** The label the issue gets: "Something isn't working". */
export const ISSUE_LABEL = "type:bug";

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface Response {
  status: number;
  headers: { get(name: string): string | null };
}
/** fetch, narrowed to what the checks use. Never follows redirects. */
export type Fetcher = (url: string) => Promise<Response>;
/** The certificate's notAfter for a host. */
export type CertReader = (host: string) => Promise<Date>;
export type Sleep = (ms: number) => Promise<void>;

export interface RetryOptions {
  attempts?: number;
  delayMs?: number;
  sleep?: Sleep;
}

const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs a check until it passes or the attempts run out; a throw counts as a failed attempt. */
export async function retry(run: () => Promise<Check>, { attempts = 3, delayMs = 10_000, sleep = realSleep }: RetryOptions = {}): Promise<Check> {
  let last: Check | undefined;
  for (let i = 1; i <= attempts; i++) {
    try {
      last = await run();
    } catch (err) {
      last = { name: "", ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
    if (last.ok) return i > 1 ? { ...last, detail: `${last.detail} (attempt ${i} of ${attempts})` } : last;
    if (i < attempts) await sleep(delayMs);
  }
  return { ...(last as Check), detail: `${(last as Check).detail} (after ${attempts} attempts)` };
}

/** A URL answers 200 itself, not through a redirect. */
export function checkStatus(fetcher: Fetcher, url: string, options?: RetryOptions): Promise<Check> {
  const name = `GET ${url}`;
  return retry(async () => {
    const res = await fetcher(url);
    const where = res.headers.get("location");
    return { name, ok: res.status === 200, detail: `HTTP ${res.status}${where ? ` to ${where}` : ""}` };
  }, options).then((c) => ({ ...c, name }));
}

/** http:// answers with a permanent redirect to the same host on https://. */
export function checkHttpsRedirect(fetcher: Fetcher, siteUrl: string, options?: RetryOptions): Promise<Check> {
  const https = new URL(siteUrl);
  const http = new URL(siteUrl);
  http.protocol = "http:";
  const name = `${http.href} redirects to https`;
  return retry(async () => {
    const res = await fetcher(http.href);
    const location = res.headers.get("location") ?? "";
    let target: URL | undefined;
    try {
      target = new URL(location, http.href);
    } catch {
      target = undefined;
    }
    const ok = [301, 302, 307, 308].includes(res.status) && target?.protocol === "https:" && target.host === https.host;
    return { name, ok, detail: `HTTP ${res.status}${location ? ` to ${location}` : ", no Location"}` };
  }, options).then((c) => ({ ...c, name }));
}

const DAY = 24 * 60 * 60 * 1000;

/** The certificate expires more than `minDays` days from `now`. */
export function certificateCheck(host: string, notAfter: Date, now: Date, minDays = MIN_CERT_DAYS): Check {
  const days = Math.floor((notAfter.getTime() - now.getTime()) / DAY);
  const when = Number.isNaN(days) ? "an unreadable date" : `${notAfter.toISOString().slice(0, 10)}, in ${days} day${days === 1 ? "" : "s"}`;
  return { name: `TLS certificate for ${host}`, ok: !Number.isNaN(days) && days > minDays, detail: `expires ${when} (needs more than ${minDays})` };
}

export function checkCertificate(read: CertReader, siteUrl: string, now: () => Date, options?: RetryOptions): Promise<Check> {
  const host = new URL(siteUrl).hostname;
  const name = `TLS certificate for ${host}`;
  return retry(async () => certificateCheck(host, await read(host), now()), options).then((c) => ({ ...c, name }));
}

export interface MonitorDeps {
  fetcher: Fetcher;
  readCert: CertReader;
  now: () => Date;
  retry?: RetryOptions;
}

/** Every check, in report order. */
export async function runChecks(siteUrl: string, deps: MonitorDeps): Promise<Check[]> {
  const base = siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`;
  const checks: Check[] = [];
  for (const path of PATHS) checks.push(await checkStatus(deps.fetcher, new URL(path, base).href, deps.retry));
  checks.push(await checkHttpsRedirect(deps.fetcher, base, deps.retry));
  checks.push(await checkCertificate(deps.readCert, base, deps.now, deps.retry));
  return checks;
}

/** The Markdown report for the job summary and the issue. */
export function renderReport(siteUrl: string, checks: Check[], now: Date, runUrl?: string): string {
  const failed = checks.filter((c) => !c.ok).length;
  const cell = (s: string) => s.replace(/\|/g, "\\|");
  return [
    `### ${failed === 0 ? "All product site checks passed" : `${failed} of ${checks.length} product site checks failed`}`,
    "",
    `Site: ${siteUrl}  `,
    `Checked: ${now.toISOString()}${runUrl ? `  \nRun: ${runUrl}` : ""}`,
    "",
    "| Result | Check | Detail |",
    "| --- | --- | --- |",
    ...checks.map((c) => `| ${c.ok ? "pass" : "**FAIL**"} | ${cell(c.name)} | ${cell(c.detail)} |`),
    "",
  ].join("\n");
}

export type IssueAction = { kind: "open" } | { kind: "comment"; number: number } | { kind: "close"; number: number } | { kind: "none" };

/** Failure opens the issue or comments on the open one; success closes an open one. */
export function planIssue(failed: boolean, openIssue: number | undefined): IssueAction {
  if (failed) return openIssue === undefined ? { kind: "open" } : { kind: "comment", number: openIssue };
  return openIssue === undefined ? { kind: "none" } : { kind: "close", number: openIssue };
}

/** Runs gh with arguments and returns its stdout. */
export type Gh = (args: string[]) => string;

/** The number of the open monitor issue, matched on the exact title. */
export function findOpenIssue(gh: Gh): number | undefined {
  const out = gh(["issue", "list", "--state", "open", "--search", `"${ISSUE_TITLE}" in:title`, "--json", "number,title", "--limit", "20"]);
  const issues = JSON.parse(out || "[]") as { number?: unknown; title?: unknown }[];
  const hit = issues.find((i) => i.title === ISSUE_TITLE && typeof i.number === "number");
  return hit?.number as number | undefined;
}

/** Opens, comments on or closes the monitor issue. Returns what it did. */
export function syncIssue(gh: Gh, failed: boolean, report: string, labelExists: boolean): IssueAction {
  const action = planIssue(failed, findOpenIssue(gh));
  switch (action.kind) {
    case "open":
      gh(["issue", "create", "--title", ISSUE_TITLE, "--body", report, ...(labelExists ? ["--label", ISSUE_LABEL] : [])]);
      break;
    case "comment":
      gh(["issue", "comment", String(action.number), "--body", `Still failing.\n\n${report}`]);
      break;
    case "close":
      gh(["issue", "close", String(action.number), "--comment", `Every check passes again.\n\n${report}`]);
      break;
    case "none":
      break;
  }
  return action;
}

/** Whether the label exists, so a renamed label never fails the run. */
export function labelExists(gh: Gh): boolean {
  try {
    const labels = JSON.parse(gh(["label", "list", "--search", ISSUE_LABEL, "--json", "name", "--limit", "50"]) || "[]") as { name?: unknown }[];
    return labels.some((l) => l.name === ISSUE_LABEL);
  } catch {
    return false;
  }
}

export interface CliOptions {
  url: string;
  issue: boolean;
}

export function parseCliArgs(argv: string[]): CliOptions {
  let url = DEFAULT_URL;
  let issue = false;
  for (const a of argv) {
    if (a === "--issue") issue = true;
    else if (a.startsWith("-")) throw new Error(`unknown option ${a}; usage: monitor.mts [URL] [--issue]`);
    else url = a;
  }
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") throw new Error(`${url} must be an https URL`);
  return { url: parsed.href, issue };
}
