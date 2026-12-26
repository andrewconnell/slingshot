// Fills the OpenTelemetry logs destination into a wrangler.toml at
// deploy time. The destination (its OTLP endpoint and auth header) is
// set up in the Cloudflare dashboard, and wrangler.toml names it in
// `[observability.logs] destinations`. The name is an instance value,
// so it stays out of this public repo: CI reads it from the optional
// GitHub secret CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION and rewrites
// the file in the runner's checkout just before `wrangler deploy`.
// Unset or empty leaves the file alone, so log export stays off. Only
// logs are exported; traces stay off (ADR 0012). Under GitHub Actions
// the script masks a valid name before it writes the file, never
// builds a workflow command from an invalid one, and never prints it.
//
//   CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION=... \
//     node scripts/fill-otel-destination.mts packages/admin/wrangler.toml
import { readFileSync, writeFileSync } from 'node:fs';

export const DESTINATION_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const HEADER = '[observability.logs]';
const DESTINATIONS_KEY = /^\s*destinations\s*=/;

export function fillOtelDestination(
  toml: string,
  name: string | undefined,
): string {
  if (name === undefined || name === '') return toml;
  if (!DESTINATION_NAME.test(name)) {
    throw new Error(
      "CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION must be 1 to 64 letters, digits, '-' or '_', starting with a letter or digit",
    );
  }
  const lines = toml.split('\n');
  const headers = lines.flatMap((line, i) => (line.trim() === HEADER ? [i] : []));
  if (headers.length !== 1) {
    throw new Error(
      `expected exactly one ${HEADER} table, found ${headers.length}`,
    );
  }
  const start = headers[0] as number;
  // the table runs to the next line that starts with `[`
  let end = start + 1;
  while (end < lines.length && !(lines[end] as string).startsWith('[')) end++;
  if (lines.slice(start + 1, end).some((line) => DESTINATIONS_KEY.test(line))) {
    throw new Error(`${HEADER} already has destinations`);
  }
  lines.splice(start + 1, 0, `destinations = ["${name}"]`);
  return lines.join('\n');
}

function main(argv: string[], env: NodeJS.ProcessEnv): void {
  const file = argv[0];
  if (file === undefined) {
    throw new Error('usage: node scripts/fill-otel-destination.mts <wrangler.toml>');
  }
  const name = env.CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION ?? '';
  // fillOtelDestination validates the name before anything is printed,
  // so a workflow command is only ever built from a valid name
  const out = fillOtelDestination(readFileSync(file, 'utf8'), name);
  if (env.GITHUB_ACTIONS === 'true' && name !== '') {
    console.log(`::add-mask::${name}`);
  }
  writeFileSync(file, out);
  console.log(
    `fill-otel-destination: logs export ${name === '' ? 'off' : 'on'}`,
  );
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(
      `fill-otel-destination: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
