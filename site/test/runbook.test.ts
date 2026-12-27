// The agent runbook (llms.txt) as an agent reads it, with the blocks of
// docs/setup.md filled in. Slingshot-specific, like facts.test.ts.
import { describe, expect, it } from "vitest";
import { realSite } from "./helpers.ts";

const { llms, meta } = realSite();

const SECRETS_RULES = "Keep secrets with the human";
const ENTER_SECRETS = "Stop: the human enters the secrets";
const HEADINGS = [
  "Agree on scope",
  SECRETS_RULES,
  "Check prerequisites",
  "Fork the repository at the latest release",
  "Enable Actions on the fork",
  "Create the Cloudflare resources",
  "Stop: the human creates the sign-in app",
  "Stop: the human creates the tokens",
  "Set the ids and the allow-list",
  ENTER_SECRETS,
  "Deploy",
  "Stop: the human attaches the admin hostname",
  "Connect to the MCP server",
  "Add the shortlink domain",
  "Create the first link",
  "Hand back to the human",
  "Update or remove it later",
];

/** Sections with nothing to verify: an agreement, rules and a summary. */
const NO_CHECK = ["Agree on scope", SECRETS_RULES, "Hand back to the human"];

/** The `##` sections in order. A `##` line inside a code fence is not one. */
function sections(): { heading: string; body: string }[] {
  const found: { heading: string; body: string }[] = [];
  let fenced = false;
  for (const line of llms.split("\n")) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) fenced = !fenced;
    if (!fenced && line.startsWith("## ")) found.push({ heading: line.slice(3), body: "" });
    else if (found.length > 0) found[found.length - 1].body += `${line}\n`;
  }
  return found;
}

function section(heading: string): string {
  const body = sections().find((s) => s.heading === heading)?.body;
  if (body === undefined) throw new Error(`llms.txt has no "${heading}" section`);
  return body;
}

/** Every secret name a section sets with `gh secret set`. */
const secretsSet = (body: string): string[] => [...body.matchAll(/gh secret set\s+(\S+)/g)].map((m) => m[1]);

describe("the runbook as an llms.txt", () => {
  it("has a title, then a summary", () => {
    expect(llms).toMatch(/^# [^\n]+\n\n> [^\n]+\n/);
  });

  it("links only to absolute https addresses", () => {
    const targets = [...llms.matchAll(/\]\(([^)]*)\)/g)].map((m) => m[1]);
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((target) => !/^https:\/\/\S+$/.test(target))).toEqual([]);
  });

  it("links back to index.md", () => {
    expect(llms).toContain(`](${meta.url}index.md)`);
  });

  it("has every block filled in", () => {
    expect(llms).not.toContain("{{>");
  });

  it("names only example hostnames and documentation hosts", () => {
    const hosts = [...llms.matchAll(/https?:\/\/([^\s/"'`)>|]+)/g)].map((m) => m[1]);
    const examples = [...llms.matchAll(/(?<![\w.-])(?:_[a-z]+\._agents\.)?((?:[a-z0-9-]+\.)+example\.com)/g)].map((m) => m[1]);
    const allowed = /^(links\.example\.com|go\.example\.com|www\.example\.com|slingshot\.andrewconnell\.com|github\.com|cli\.github\.com|(dash|developers)\.cloudflare\.com|entra\.microsoft\.com)$/;
    expect([...new Set([...hosts, ...examples])].filter((host) => !allowed.test(host))).toEqual([]);
  });

  it("never says pre-release", () => {
    expect(llms).not.toMatch(/pre-?release/i);
  });
});

describe("the runbook's steps", () => {
  it("has the steps in order", () => {
    expect(sections().map((s) => s.heading)).toEqual(HEADINGS);
  });

  it("leaves secrets to the human", () => {
    const plain = /^(CLOUDFLARE_ACCOUNT_ID|CLOUDFLARE_D1_DATABASE_ID|CLOUDFLARE_KV_(LINKS|OAUTH)_NAMESPACE_ID|CLOUDFLARE_WORKER_ADMIN_(HOSTNAME|ALLOWED_IDENTITIES)|OAUTH_(GITHUB|MICROSOFT)_CLIENT_ID)$/;
    for (const { heading, body } of sections()) {
      if (heading === ENTER_SECRETS) continue;
      expect(secretsSet(body).filter((name) => !plain.test(name)), heading).toEqual([]);
    }
    expect(secretsSet(section(ENTER_SECRETS))).toEqual(
      expect.arrayContaining([
        "CLOUDFLARE_API_TOKEN",
        "CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN",
        "OAUTH_GITHUB_CLIENT_SECRET",
        "OAUTH_MICROSOFT_CLIENT_SECRET",
      ]),
    );
  });

  it("never asks for a secret in the chat", () => {
    const rules = section(SECRETS_RULES);
    expect(rules).toMatch(/^- Never ask for a token or a secret in the chat\.$/m);
    expect(rules).toMatch(/^- Never print, log or commit a token or a secret\.$/m);
    expect(rules).toMatch(/^- Never enter a token or a secret for the human\.$/m);
    const outside = llms.replace(rules, "").split("\n");
    expect(outside.filter((line) => /paste/i.test(line) && /token|secret/i.test(line))).toEqual([]);
  });

  it("never bypasses a guard", () => {
    for (const banned of ["force=true", "wrangler deploy", "wrangler secret", " --remote"]) {
      expect(llms).not.toContain(banned);
    }
  });

  it("names the fork in every secret and variable command", () => {
    const commands = [...llms.matchAll(/\bgh (?:secret list|(?:secret|variable) (?:set|delete|get) [A-Z])[^\n`]*/g)].map((m) => m[0]);
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.filter((command) => !/ --repo <owner>\/slingshot(\s|$)/.test(command))).toEqual([]);
  });

  it("every step has a check", () => {
    for (const { heading, body } of sections()) {
      if (NO_CHECK.includes(heading)) continue;
      // one line: what to look at, the result it must give, and the stop
      const checks = body.split("\n").filter((line) => /^\s*Check: /.test(line));
      expect(checks.length, heading).toBeGreaterThan(0);
      for (const check of checks) {
        expect(check, heading).toMatch(/\bmust\b/);
        expect(check, heading).toContain("Otherwise, stop and report");
      }
    }
  });

  it("says when clicks appear", () => {
    for (const heading of ["Create the first link", "Hand back to the human"]) {
      expect(section(heading), heading).toContain("02:30 UTC");
    }
    expect(section("Create the first link")).toMatch(/`curl` (never counts|does not count) as a visit/);
  });
});
