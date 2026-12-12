// Entry point for the `slingshot` command. No subcommands exist yet,
// so it prints usage and succeeds.
export const USAGE = `Usage: slingshot <command> [options]

No commands are available yet.`;

export function main(_argv: readonly string[]): number {
  console.log(USAGE);
  return 0;
}

// Only a real `node src/main.ts` run takes the true branch, and v8
// coverage cannot see that child process. test/main.test.ts spawns it
// and checks the output and exit code, so the guard is excluded here.
/* v8 ignore next -- @preserve */
if (import.meta.main) process.exitCode = main(process.argv.slice(2));
