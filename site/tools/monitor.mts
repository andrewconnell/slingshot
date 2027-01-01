// Checks the live product site: the page and its agent files answer 200,
// the page has the headers and the markdown that the shared Worker adds,
// http:// redirects to https://, and the TLS certificate has more than
// 14 days left. Prints a Markdown report (and appends it to the job
// summary in Actions), and exits 1 when a check fails.
//
//   node tools/monitor.mts [URL] [--issue]
//
// --issue also opens the "Product site check failed" issue, comments on
// the open one, or closes it when every check passes, with gh (GH_TOKEN
// and GH_REPO in .github/workflows/site-monitor.yml). Node only, no
// install: the workflow runs it straight from the checkout.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { connect } from "node:tls";
import { labelExists, parseCliArgs, renderReport, runChecks, syncIssue, type CertReader, type Fetcher, type Gh } from "./monitor/lib.mts";

const fetcher: Fetcher = (url, accept) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { "User-Agent": "product-site-monitor", ...(accept ? { Accept: accept } : {}) } });

/** The certificate's notAfter, read from a TLS handshake that still completes when the chain is bad. */
const readCert: CertReader = (host) =>
  new Promise((resolve, reject) => {
    const socket = connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: 30_000 }, () => {
      const cert = socket.getPeerCertificate();
      const authorized = socket.authorized;
      const error = socket.authorizationError;
      socket.end();
      if (!authorized) reject(new Error(`certificate not trusted: ${String(error)}`));
      else if (!cert?.valid_to) reject(new Error("no certificate"));
      else resolve(new Date(cert.valid_to));
    });
    socket.on("timeout", () => socket.destroy(new Error("TLS handshake timed out")));
    socket.on("error", reject);
  });

const gh: Gh = (args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  const checks = await runChecks(opts.url, { fetcher, readCert, now: () => new Date() });
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_STEP_SUMMARY } = process.env;
  const runUrl = GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` : undefined;
  const report = renderReport(opts.url, checks, new Date(), runUrl);
  console.log(report);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${report}\n`);
  const failed = checks.some((c) => !c.ok);
  if (opts.issue) {
    const action = syncIssue(gh, failed, report, labelExists(gh));
    console.log(`issue: ${action.kind}${"number" in action ? ` #${action.number}` : ""}`);
  }
  process.exit(failed ? 1 : 0);
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(`monitor: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
