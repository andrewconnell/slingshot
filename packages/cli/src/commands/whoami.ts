import { EXIT, parseOptions } from '../config.ts';
import type { Deps } from '../deps.ts';
import { ApiError, slingshotFromEnv } from '../slingshot/client.ts';

export async function whoami(args: string[], deps: Deps): Promise<number> {
  const {
    values: { 'api-url': apiUrl },
  } = parseOptions(args, { 'api-url': { type: 'string' } });
  const client = slingshotFromEnv(deps, apiUrl);
  try {
    const me = await client.me();
    deps.out(
      `Signed in to ${client.apiUrl} as account ${me.accountId} (via ${me.via}).`,
    );
    return EXIT.ok;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      deps.err(
        client.auth === 'token'
          ? 'The API refused the token (401). Check SLINGSHOT_API_TOKEN.'
          : 'The API refused the sign-in (401). Run "slingshot login" again.',
      );
      return EXIT.problems;
    }
    throw error;
  }
}
