// Pure helpers behind tools/test-visual.mts, after andrewconnell.com's
// scripts/test-visual/lib.mts. Kept free of side effects so
// test/test-visual.test.ts can pin them without Docker or a browser.

export const PLATFORMS = ["darwin", "linux", "both"] as const;
export type PlatformChoice = (typeof PLATFORMS)[number];

/** The version every visual run builds with, so a release changes no screenshot. */
export const VISUAL_SITE_VERSION = "v0.0.0";

/** Where the analytics build goes, and the port Playwright serves it on. */
export const ANALYTICS_TEST_DIST = ".build/analytics-dist";
export const ANALYTICS_TEST_PORT = 4319;

/** Placeholder analytics ids, by variable name. The real ones are repository variables. */
export const ANALYTICS_TEST_IDS = {
  AHREFS_ANALYTICS_ID: "ahrefs-test-key",
  AZURE_APPINSIGHTS_CONNECTION_STRING: "InstrumentationKey=11111111-1111-1111-1111-111111111111;IngestionEndpoint=https://ingest.example.com/",
  // the one 32-hex value the no-zone-ids guard allows
  CLOUDFLARE_WEB_ANALYTICS_TOKEN: "0123456789abcdef0123456789abcdef",
  GOOGLE_ANALYTICS_ID: "G-TEST123456",
  MICROSOFT_CLARITY_ID: "abc123test",
} as const;

/**
 * The env for the analytics build: the Pages deploy's SITE_ANALYTICS=on
 * with placeholder ids, which replace any in the caller's env.
 */
export function analyticsTestEnv(): Record<string, string> {
  return { SITE_VERSION: VISUAL_SITE_VERSION, SITE_ANALYTICS: "on", ...ANALYTICS_TEST_IDS, SITE_DIST: ANALYTICS_TEST_DIST };
}

export interface VisualOptions {
  platform: PlatformChoice;
  update: boolean;
  build: boolean;
  /** Passed through to `playwright test`. */
  playwrightArgs: string[];
}

export function parseArgs(argv: string[]): VisualOptions {
  let platform: string | undefined;
  const opts = { update: false, build: true, playwrightArgs: [] as string[] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--") {
      opts.playwrightArgs.push(...argv.slice(i + 1));
      break;
    }
    if (a === "--platform") platform = argv[++i];
    else if (a.startsWith("--platform=")) platform = a.slice("--platform=".length);
    else if (a === "--update") opts.update = true;
    else if (a === "--no-build") opts.build = false;
    else opts.playwrightArgs.push(a);
  }
  if (!PLATFORMS.includes(platform as PlatformChoice)) {
    throw new Error(`--platform must be darwin, linux or both (got ${platform ?? "nothing"})`);
  }
  return { platform: platform as PlatformChoice, ...opts };
}

export interface PackageJson {
  devDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
}

/** The official Playwright image for the exact @playwright/test version. */
export function playwrightImage(pkg: PackageJson | null | undefined): string {
  const v = pkg?.devDependencies?.["@playwright/test"] ?? pkg?.dependencies?.["@playwright/test"];
  if (typeof v !== "string" || !/^\d+\.\d+\.\d+$/.test(v)) {
    throw new Error(`@playwright/test in package.json must be an exact X.Y.Z version to pick the container image (got ${v ?? "nothing"})`);
  }
  return `mcr.microsoft.com/playwright:v${v}-noble`;
}

export function playwrightTestArgs({ update, extra }: { update: boolean; extra: string[] }): string[] {
  const args = ["playwright", "test", "--config", "e2e/playwright.config.ts"];
  if (update && !extra.some((a) => a.startsWith("--update-snapshots") || a === "-u")) args.push("--update-snapshots");
  return [...args, ...extra];
}

export interface DockerRunInput {
  siteRoot: string;
  image: string;
  hostPlatform: string;
  uid: number;
  gid: number;
  env: Record<string, string | undefined>;
  testArgs: string[];
}

/**
 * `docker run` arguments for the linux leg. The site folder is bind-mounted
 * at /work, so reports land in .build/playwright/linux/ and updated
 * baselines in e2e/*-snapshots/ on the host checkout.
 */
export function dockerRunArgs({ siteRoot, image, hostPlatform, uid, gid, env, testArgs }: DockerRunInput): string[] {
  const args = ["run", "--rm", "--ipc=host", "-v", `${siteRoot}:/work`, "-w", "/work"];
  // Docker Desktop maps file ownership to the host user; a native Linux
  // daemon does not, so run as the host user there or every report and
  // baseline lands owned by root.
  if (hostPlatform === "linux") args.push("--user", `${uid}:${gid}`, "-e", "HOME=/tmp");
  for (const key of ["CI"]) {
    if (env[key] !== undefined) args.push("-e", `${key}=${env[key]}`);
  }
  return [...args, image, "npx", ...testArgs];
}

/** Tags each line of a child's output with its platform, for the parallel `both` run. */
export function prefixer(name: string): (chunk: string) => string {
  let partial = "";
  return (chunk: string) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    return lines.map((line) => `[${name}] ${line}\n`).join("");
  };
}
