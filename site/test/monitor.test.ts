import { describe, expect, it, vi } from "vitest";
import {
  certificateCheck,
  checkHeaders,
  checkHttpsRedirect,
  checkMarkdown,
  checkStatus,
  DEFAULT_URL,
  findOpenIssue,
  ISSUE_LABEL,
  ISSUE_TITLE,
  labelExists,
  parseCliArgs,
  planIssue,
  renderReport,
  retry,
  runChecks,
  syncIssue,
  type Fetcher,
  type Gh,
  type Response,
} from "../tools/monitor/lib.mts";

const SITE = "https://slingshot.andrewconnell.com/";
const NOW = new Date("2026-12-21T12:00:00Z");
const noWait = { sleep: async () => {}, delayMs: 0 };

const withHeaders = (status: number, headers: Record<string, string>): Response => ({ status, headers: new Headers(headers) });
const res = (status: number, location?: string): Response => withHeaders(status, location === undefined ? {} : { location });

/** What the shared Worker adds to a page. */
const PAGE = {
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  link: `<${SITE}index.md>; rel="alternate"; type="text/markdown", <${SITE}llms.txt>; rel="describedby"`,
  vary: "Accept-Encoding, Accept",
  "content-security-policy-report-only": "default-src 'self'; script-src 'nonce-abc'",
};
const MARKDOWN = withHeaders(200, { "content-type": "text/markdown; charset=utf-8" });

/** A fetcher answering from a table of url -> responses, the last one repeating. A request with an Accept is "url accept". */
function fakeFetch(table: Record<string, Response[]>): Fetcher & { calls: string[] } {
  const calls: string[] = [];
  const f = (async (url: string, accept?: string) => {
    calls.push(url);
    const answers = table[accept ? `${url} ${accept}` : url];
    if (!answers) throw new Error(`fetch failed: ${url}`);
    return answers.length > 1 ? (answers.shift() as Response) : (answers[0] as Response);
  }) as Fetcher & { calls: string[] };
  f.calls = calls;
  return f;
}

const healthy = () =>
  fakeFetch({
    [SITE]: [withHeaders(200, PAGE)],
    [`${SITE} text/markdown`]: [MARKDOWN],
    [`${SITE}llms.txt`]: [res(200)],
    [`${SITE}index.md`]: [res(200)],
    [`${SITE}robots.txt`]: [res(200)],
    [`${SITE}sitemap.xml`]: [res(200)],
    ["http://slingshot.andrewconnell.com/"]: [res(301, SITE)],
  });

describe("retry", () => {
  it("returns the first pass, and says which attempt passed", async () => {
    const run = vi.fn().mockResolvedValueOnce({ name: "x", ok: false, detail: "HTTP 503" }).mockResolvedValueOnce({ name: "x", ok: true, detail: "HTTP 200" });
    const sleep = vi.fn(async () => {});
    expect(await retry(run, { attempts: 3, delayMs: 5, sleep })).toEqual({ name: "x", ok: true, detail: "HTTP 200 (attempt 2 of 3)" });
    expect(sleep).toHaveBeenCalledExactlyOnceWith(5);
  });

  it("counts a throw as a failure, and reports the last one", async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error("ECONNRESET")).mockRejectedValueOnce("odd");
    expect(await retry(run, { attempts: 2, ...noWait })).toEqual({ name: "", ok: false, detail: "odd (after 2 attempts)" });
  });

  it("waits between attempts by default", async () => {
    vi.useFakeTimers();
    const run = vi.fn().mockResolvedValueOnce({ name: "x", ok: false, detail: "" }).mockResolvedValue({ name: "x", ok: true, detail: "" });
    const done = retry(run, { attempts: 2, delayMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect((await done).ok).toBe(true);
    vi.useRealTimers();
  });
});

describe("checkStatus", () => {
  it("passes on 200", async () => {
    expect(await checkStatus(fakeFetch({ [SITE]: [res(200)] }), SITE, noWait)).toEqual({ name: `GET ${SITE}`, ok: true, detail: "HTTP 200" });
  });

  it("fails on a redirect, naming where it goes, after retrying", async () => {
    const f = fakeFetch({ [SITE]: [res(301, "https://elsewhere.example/")] });
    expect(await checkStatus(f, SITE, { attempts: 3, ...noWait })).toEqual({ name: `GET ${SITE}`, ok: false, detail: "HTTP 301 to https://elsewhere.example/ (after 3 attempts)" });
    expect(f.calls).toHaveLength(3);
  });

  it("recovers from a blip", async () => {
    const f = fakeFetch({ [SITE]: [res(502), res(200)] });
    expect((await checkStatus(f, SITE, noWait)).detail).toBe("HTTP 200 (attempt 2 of 3)");
  });

  it("fails on a network error", async () => {
    const c = await checkStatus(fakeFetch({}), SITE, noWait);
    expect(c).toMatchObject({ name: `GET ${SITE}`, ok: false });
    expect(c.detail).toMatch(/fetch failed/);
  });
});

describe("checkHttpsRedirect", () => {
  const http = "http://slingshot.andrewconnell.com/";
  const cases: [string, Response, boolean][] = [
    ["a 301 to https", res(301, SITE), true],
    ["a 308 to a relative https URL? no: relative stays http", res(308, "/"), false],
    ["a 302 to another host", res(302, "https://example.com/"), false],
    ["a 200 over http", res(200), false],
    ["a redirect with a bad Location", res(301, "https://["), false],
  ];
  for (const [name, answer, ok] of cases) {
    it(`${ok ? "passes" : "fails"} on ${name}`, async () => {
      const c = await checkHttpsRedirect(fakeFetch({ [http]: [answer] }), SITE, { attempts: 1, ...noWait });
      expect(c.ok).toBe(ok);
      expect(c.name).toBe(`${http} redirects to https`);
    });
  }

  it("says when there is no Location", async () => {
    expect((await checkHttpsRedirect(fakeFetch({ [http]: [res(200)] }), SITE, { attempts: 1, ...noWait })).detail).toBe("HTTP 200, no Location (after 1 attempts)");
  });
});

describe("checkHeaders", () => {
  const once = { attempts: 1, ...noWait };
  const check = (headers: Record<string, string>) => checkHeaders(fakeFetch({ [SITE]: [withHeaders(200, headers)] }), SITE, once);

  it("passes with the policy report-only or enforced", async () => {
    expect(await check(PAGE)).toEqual({ name: `Response headers of ${SITE}`, ok: true, detail: "all present" });
    const { "content-security-policy-report-only": policy, ...rest } = PAGE;
    expect((await check({ ...rest, "content-security-policy": policy })).ok).toBe(true);
  });

  it.each(Object.keys(PAGE))("fails without %s, and names it", async (name) => {
    const c = await check(Object.fromEntries(Object.entries(PAGE).filter(([key]) => key !== name)));
    expect(c.ok).toBe(false);
    expect(c.detail).toContain(name.replace("-report-only", ""));
  });

  it("fails on a wrong value", async () => {
    expect((await check({ ...PAGE, vary: "Accept-Encoding" })).detail).toContain("vary");
    expect((await check({ ...PAGE, "strict-transport-security": "max-age=0" })).detail).toContain("strict-transport-security");
    expect((await check({ ...PAGE, "content-security-policy-report-only": "default-src 'self'" })).detail).toContain("content-security-policy");
  });
});

describe("checkMarkdown", () => {
  const once = { attempts: 1, ...noWait };
  const check = (answer: Response) => checkMarkdown(fakeFetch({ [`${SITE} text/markdown`]: [answer] }), SITE, once);

  it("passes when the page answers with markdown", async () => {
    expect(await check(MARKDOWN)).toEqual({ name: `GET ${SITE} as markdown`, ok: true, detail: "HTTP 200, text/markdown; charset=utf-8" });
  });

  it("fails on HTML, on no type and on an error", async () => {
    expect((await check(withHeaders(200, { "content-type": "text/html" }))).detail).toContain("text/html");
    expect((await check(res(200))).detail).toContain("no Content-Type");
    expect((await check(withHeaders(404, { "content-type": "text/markdown" }))).ok).toBe(false);
  });
});

describe("certificateCheck", () => {
  const host = "slingshot.andrewconnell.com";
  it("passes with more than 14 days left", () => {
    expect(certificateCheck(host, new Date("2027-02-01T00:00:00Z"), NOW)).toEqual({
      name: `TLS certificate for ${host}`,
      ok: true,
      detail: "expires 2027-02-01, in 41 days (needs more than 14)",
    });
  });

  it("fails at 14 days, and on an expired or unreadable date", () => {
    expect(certificateCheck(host, new Date(NOW.getTime() + 14.5 * 86_400_000), NOW).ok).toBe(false);
    expect(certificateCheck(host, new Date(NOW.getTime() + 15 * 86_400_000), NOW).ok).toBe(true);
    expect(certificateCheck(host, new Date(NOW.getTime() + 86_400_000), NOW).detail).toContain("in 1 day ");
    expect(certificateCheck(host, new Date("2026-12-01"), NOW).ok).toBe(false);
    expect(certificateCheck(host, new Date("nope"), NOW)).toMatchObject({ ok: false, detail: "expires an unreadable date (needs more than 14)" });
  });
});

describe("runChecks", () => {
  it("checks the five files, the headers, the markdown, the redirect and the certificate, in order", async () => {
    const readCert = vi.fn(async () => new Date("2027-03-01T00:00:00Z"));
    const checks = await runChecks(SITE.slice(0, -1), { fetcher: healthy(), readCert, now: () => NOW, retry: noWait });
    expect(checks.map((c) => c.name)).toEqual([
      `GET ${SITE}`,
      `GET ${SITE}llms.txt`,
      `GET ${SITE}index.md`,
      `GET ${SITE}robots.txt`,
      `GET ${SITE}sitemap.xml`,
      `Response headers of ${SITE}`,
      `GET ${SITE} as markdown`,
      "http://slingshot.andrewconnell.com/ redirects to https",
      "TLS certificate for slingshot.andrewconnell.com",
    ]);
    expect(checks.every((c) => c.ok)).toBe(true);
    expect(readCert).toHaveBeenCalledWith("slingshot.andrewconnell.com");
  });

  it("does not expect the shared Worker on another domain", async () => {
    const checks = await runChecks("https://example.com/", { fetcher: async () => res(200), readCert: async () => new Date("2027-03-01"), now: () => NOW, retry: { attempts: 1, ...noWait } });
    expect(checks.map((c) => c.name).filter((name) => /headers|markdown/.test(name))).toEqual([]);
  });

  it("reports a certificate it cannot read", async () => {
    const checks = await runChecks(SITE, { fetcher: healthy(), readCert: async () => Promise.reject(new Error("certificate not trusted")), now: () => NOW, retry: { attempts: 1, ...noWait } });
    expect(checks.at(-1)).toEqual({ name: "TLS certificate for slingshot.andrewconnell.com", ok: false, detail: "certificate not trusted (after 1 attempts)" });
  });
});

describe("renderReport", () => {
  it("summarizes, links the run, and escapes table pipes", () => {
    const md = renderReport(SITE, [{ name: "a", ok: true, detail: "fine" }, { name: "b|c", ok: false, detail: "HTTP 500" }], NOW, "https://github.com/o/r/actions/runs/1");
    expect(md).toContain("### 1 of 2 product site checks failed");
    expect(md).toContain("Run: https://github.com/o/r/actions/runs/1");
    expect(md).toContain("| pass | a | fine |");
    expect(md).toContain("| **FAIL** | b\\|c | HTTP 500 |");
    expect(renderReport(SITE, [{ name: "a", ok: true, detail: "" }], NOW)).toMatch(/^### All product site checks passed\n\nSite: .*\nChecked: 2026-12-21T12:00:00.000Z\n/);
  });
});

describe("the issue", () => {
  it("plans open, comment, close or nothing", () => {
    expect(planIssue(true, undefined)).toEqual({ kind: "open" });
    expect(planIssue(true, 7)).toEqual({ kind: "comment", number: 7 });
    expect(planIssue(false, 7)).toEqual({ kind: "close", number: 7 });
    expect(planIssue(false, undefined)).toEqual({ kind: "none" });
  });

  /** A gh that answers `issue list` with the given issues and records every call. */
  function fakeGh(open: { number: number; title: string }[], labels: string[] = [ISSUE_LABEL]): Gh & { calls: string[][] } {
    const calls: string[][] = [];
    const gh = ((args: string[]) => {
      calls.push(args);
      if (args[0] === "issue" && args[1] === "list") return JSON.stringify(open);
      if (args[0] === "label") return JSON.stringify(labels.map((name) => ({ name })));
      return "";
    }) as Gh & { calls: string[][] };
    gh.calls = calls;
    return gh;
  }

  it("matches the open issue on the exact title only", () => {
    expect(findOpenIssue(fakeGh([{ number: 3, title: `Re: ${ISSUE_TITLE}` }, { number: 9, title: ISSUE_TITLE }]))).toBe(9);
    expect(findOpenIssue(fakeGh([{ number: 3, title: "Product site check failed?" }]))).toBeUndefined();
    expect(findOpenIssue(() => "")).toBeUndefined();
  });

  it("opens one with the report, labeled when the label exists", () => {
    const gh = fakeGh([]);
    expect(syncIssue(gh, true, "REPORT", labelExists(gh))).toEqual({ kind: "open" });
    expect(gh.calls.at(-1)).toEqual(["issue", "create", "--title", ISSUE_TITLE, "--body", "REPORT", "--label", ISSUE_LABEL]);
    const bare = fakeGh([], ["other"]);
    syncIssue(bare, true, "REPORT", labelExists(bare));
    expect(bare.calls.at(-1)).toEqual(["issue", "create", "--title", ISSUE_TITLE, "--body", "REPORT"]);
    expect(labelExists(() => { throw new Error("gh failed"); })).toBe(false);
  });

  it("comments on the open one while failing, and closes it on recovery", () => {
    const gh = fakeGh([{ number: 12, title: ISSUE_TITLE }]);
    syncIssue(gh, true, "REPORT", true);
    expect(gh.calls.at(-1)).toEqual(["issue", "comment", "12", "--body", "Still failing.\n\nREPORT"]);
    syncIssue(gh, false, "OK", true);
    expect(gh.calls.at(-1)).toEqual(["issue", "close", "12", "--comment", "Every check passes again.\n\nOK"]);
  });

  it("does nothing on success with no open issue", () => {
    const gh = fakeGh([]);
    expect(syncIssue(gh, false, "OK", true)).toEqual({ kind: "none" });
    expect(gh.calls).toHaveLength(1);
  });
});

describe("parseCliArgs", () => {
  it("defaults to the live site without the issue", () => {
    expect(parseCliArgs([])).toEqual({ url: DEFAULT_URL, issue: false });
    expect(parseCliArgs(["https://example.com", "--issue"])).toEqual({ url: "https://example.com/", issue: true });
  });

  it("rejects an http URL and unknown options", () => {
    expect(() => parseCliArgs(["http://example.com/"])).toThrow(/must be an https URL/);
    expect(() => parseCliArgs(["--force"])).toThrow(/unknown option --force/);
  });
});
