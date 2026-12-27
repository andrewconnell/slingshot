// Visual and browser test runner. Builds dist/ once (with a pinned
// version, so a release changes no screenshot) and the analytics build
// e2e/analytics.spec.ts tests (.build/analytics-dist/), then runs the Playwright
// suite natively (darwin) and/or in the official Playwright container
// (linux), in parallel for --platform both.
//
//   node tools/test-visual.mts --platform darwin|linux|both
//     [--update] [--no-build] [playwright args…]
//
// Reports and results go to .build/playwright/<platform>/; baselines are
// e2e/*.spec.ts-snapshots/*-<platform>.png.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyticsTestEnv, dockerRunArgs, parseArgs, playwrightImage, playwrightTestArgs, prefixer, VISUAL_SITE_VERSION, type VisualOptions } from "./test-visual/lib.mts";

const siteRoot = join(import.meta.dirname, "..");

function fail(message: string): never {
  console.error(`test-visual: ${message}`);
  process.exit(1);
}

function run(name: string, cmd: string, args: string[], prefix: boolean): Promise<number> {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd: siteRoot, stdio: prefix ? ["ignore", "pipe", "pipe"] : "inherit" });
    if (prefix) {
      const out = prefixer(name);
      const err = prefixer(name);
      child.stdout?.on("data", (d: Buffer) => process.stdout.write(out(d.toString())));
      child.stderr?.on("data", (d: Buffer) => process.stderr.write(err(d.toString())));
    }
    child.on("error", (e) => {
      console.error(`[${name}] failed to start ${cmd}: ${e.message}`);
      done(1);
    });
    child.on("close", (code) => done(code ?? 1));
  });
}

let opts: VisualOptions;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (err) {
  fail((err as Error).message);
}

const platforms = opts.platform === "both" ? ["darwin", "linux"] : [opts.platform];
const testArgs = playwrightTestArgs({ update: opts.update, extra: opts.playwrightArgs });

if (platforms.includes("darwin") && process.platform !== "darwin") {
  fail(`--platform ${opts.platform} needs a macOS host for the darwin run (this is ${process.platform}); use --platform linux`);
}
let image = "";
if (platforms.includes("linux")) {
  image = playwrightImage(JSON.parse(readFileSync(join(siteRoot, "package.json"), "utf8")));
  if (spawnSync("docker", ["info"], { stdio: "ignore" }).status !== 0) {
    fail("Docker is not running (or not installed); the linux run needs it.");
  }
}

if (opts.build) {
  const build = spawnSync("npm", ["run", "build"], { cwd: siteRoot, stdio: "inherit", env: { ...process.env, SITE_VERSION: VISUAL_SITE_VERSION } });
  if (build.status !== 0) fail("npm run build failed");
  const analytics = spawnSync("npm", ["run", "build"], { cwd: siteRoot, stdio: "inherit", env: { ...process.env, ...analyticsTestEnv() } });
  if (analytics.status !== 0) fail("the analytics build failed");
}

const prefix = platforms.length > 1;
const codes = await Promise.all(
  platforms.map((p) =>
    p === "darwin"
      ? run("darwin", "npx", testArgs, prefix)
      : run(
          "linux",
          "docker",
          dockerRunArgs({
            siteRoot,
            image,
            hostPlatform: process.platform,
            uid: process.getuid?.() ?? 0,
            gid: process.getgid?.() ?? 0,
            env: process.env,
            testArgs,
          }),
          prefix,
        ),
  ),
);

console.log("\nvisual results:");
platforms.forEach((p, i) => console.log(`  ${p.padEnd(6)} ${codes[i] === 0 ? "passed" : `FAILED (exit ${codes[i]})`}`));
process.exit(codes.every((c) => c === 0) ? 0 : 1);
