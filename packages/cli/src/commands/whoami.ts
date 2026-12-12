import { parseArgs } from 'node:util';
import { EXIT, UsageError } from '../config.ts';
import type { Deps } from '../deps.ts';
import { ApiError, slingshotFromEnv } from '../slingshot/client.ts';

export async function whoami(args: string[], deps: Deps): Promise<number> {
  let apiUrl: string | undefined;
  try {
    ({
      values: { 'api-url': apiUrl },
    } = parseArgs({
      args,
      options: { 'api-url': { type: 'string' } },
      allowPositionals: false,
    }));
  } catch (error) {
    // parseArgs only throws TypeError
    throw new UsageError((error as Error).message);
  }
  const client = slingshotFromEnv(deps, apiUrl);
  try {
    const me = await client.me();
    deps.out(
      `Signed in to ${client.apiUrl} as account ${me.accountId} (via ${me.via}).`,
    );
    return EXIT.ok;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      deps.err('The API refused the token (401). Check SLINGSHOT_API_TOKEN.');
      return EXIT.problems;
    }
    throw error;
  }
}
