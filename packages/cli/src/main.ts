import { csv } from './commands/csv.ts';
import { domain } from './commands/domain-attach.ts';
import { importHistory, probeHistory } from './commands/history.ts';
import { importLinks } from './commands/import-links.ts';
import { inventory } from './commands/inventory.ts';
import { login, logout } from './commands/login.ts';
import { verify } from './commands/verify.ts';
import { whoami } from './commands/whoami.ts';
import { EXIT, UsageError } from './config.ts';
import type { Deps } from './deps.ts';
import { RateLimitedError } from './http.ts';
import { VERSION } from './version.ts';

export { EXIT };

export type Command = (args: string[], deps: Deps) => Promise<number>;

// Each command task adds its entry here and its line to USAGE.
export const COMMANDS: Record<string, Command> = {
  csv,
  domain,
  'import-history': importHistory,
  'import-links': importLinks,
  inventory,
  login,
  logout,
  'probe-history': probeHistory,
  verify,
  whoami,
};

export const USAGE = `Usage: slingshot <command> [options]

Commands:
  login           Sign in through the browser (--no-browser prints the URL)
  logout          End the sign-in and remove it from this computer
  inventory       List slugs and features a migration would misread
  import-links    Create or update Slingshot links from short.io
  probe-history   Check one link's short.io statistics for a daily series
  import-history  Import short.io click history for imported links
                  (--refresh imports finished links again before cutover)
  verify          Compare short.io and Slingshot redirects before cutover
                  (--via <verify hostname> before, --live after, --discovery for agent records)
  domain attach   Attach a hostname to the redirect Worker
                  (--replace-records at cutover, --dry-run to preview)
  csv             Export links as CSV, dry-run an edited CSV, confirm the plan
                  (csv export --out <file>, csv dry-run <file>, csv confirm <planId> <digest>)
  whoami          Check the sign-in or API token and show the account
  help            Show this help
  --version       Print the version`;

const HELP_LINE = 'Run "slingshot help" for usage.';

export async function main(
  argv: readonly string[],
  deps: Deps,
  commands: Readonly<Record<string, Command>> = COMMANDS,
): Promise<number> {
  const [name, ...args] = argv;
  if (
    name === undefined ||
    name === 'help' ||
    name === '--help' ||
    name === '-h'
  ) {
    deps.out(USAGE);
    return EXIT.ok;
  }
  if (name === '--version') {
    deps.out(VERSION);
    return EXIT.ok;
  }
  const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
  if (command === undefined) {
    deps.err(`Unknown command: ${name}`);
    deps.err(HELP_LINE);
    return EXIT.usage;
  }
  try {
    return await command(args, deps);
  } catch (error) {
    if (error instanceof UsageError) {
      deps.err(error.message);
      deps.err(HELP_LINE);
      return EXIT.usage;
    }
    if (error instanceof RateLimitedError) {
      deps.err(error.message);
      return EXIT.rateLimited;
    }
    const message = error instanceof Error ? error.message : String(error);
    deps.err(`slingshot: ${message}`);
    return EXIT.problems;
  }
}
