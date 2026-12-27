// Builds the page as the Pages deploy does, with analytics on, into
// .build/analytics-dist/ for e2e/analytics.spec.ts. tools/test-visual.mts
// does the same before every run; CI's visual job runs this before its
// --no-build run.
//
//   node tools/build-analytics-test.mts
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { analyticsTestEnv } from "./test-visual/lib.mts";

const result = spawnSync("npm", ["run", "build"], {
  cwd: join(import.meta.dirname, ".."),
  stdio: "inherit",
  env: { ...process.env, ...analyticsTestEnv() },
});
process.exit(result.status ?? 1);
