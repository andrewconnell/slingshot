// This repo is public, so no instance value is written here: ids, vars
// and the logs destination come from the environment at build time
// (scripts/instance-values.mts), and an unset id is a placeholder.
// scripts/worker-config.test.mts fails on a committed id, account id,
// domain or route. See .claude/rules/WORKERS.md.
import { bindings, defineConfig, triggers } from 'cf/config';
import {
  instanceId,
  instanceVar,
  logsDestinations,
} from '../../scripts/instance-values.mts';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'slingshot-admin',
    entrypoint,
    compatibilityDate: '2026-12-08',
    // CIMD fetches client metadata documents; outbound fetch may reach
    // only public addresses.
    compatibilityFlags: ['global_fetch_strictly_public'],
    // no domains: the operator attaches the admin hostname
    workersDev: false,
    previewUrls: false,
    // Cron triggers (UTC). The hourly run checks link health in
    // batches; the nightly run rolls up clicks and prunes expired bulk
    // plans. src/jobs/scheduled.ts maps each expression to its jobs, and
    // scripts/worker-config.test.mts keeps the two in step.
    triggers: [
      triggers.scheduled({ schedule: '15 * * * *' }),
      triggers.scheduled({ schedule: '30 2 * * *' }),
    ],
    observability: {
      enabled: true,
      // Application logs go to an OpenTelemetry destination when the
      // deploy sets CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION. Requests
      // carry OAuth codes and tokens in query strings, so invocation
      // logs, which store request URLs, stay off (ADR 0012).
      logs: { enabled: true, invocationLogs: false, ...logsDestinations() },
      // Automatic tracing would capture those URLs too once a newer
      // compatibilityDate turns it on, so pin it off.
      traces: { enabled: false },
    },
    env: {
      DB: bindings.d1({
        name: 'slingshot',
        id: instanceId('CLOUDFLARE_D1_DATABASE_ID'),
      }),
      LINKS: bindings.kv({
        id: instanceId('CLOUDFLARE_KV_LINKS_NAMESPACE_ID'),
      }),
      // OAuth grants, tokens (hashed) and clients, owned by
      // workers-oauth-provider.
      OAUTH_KV: bindings.kv({
        id: instanceId('CLOUDFLARE_KV_OAUTH_NAMESPACE_ID'),
      }),
      EVENTS: bindings.analyticsEngineDataset({ name: 'slingshot_events' }),
      // Empty means the Worker refuses to serve or sign anyone in.
      CLOUDFLARE_WORKER_ADMIN_HOSTNAME: bindings.text(
        instanceVar('CLOUDFLARE_WORKER_ADMIN_HOSTNAME'),
      ),
      OAUTH_GITHUB_CLIENT_ID: bindings.text(
        instanceVar('OAUTH_GITHUB_CLIENT_ID'),
      ),
      OAUTH_MICROSOFT_CLIENT_ID: bindings.text(
        instanceVar('OAUTH_MICROSOFT_CLIENT_ID'),
      ),
      // The account the Analytics Engine SQL API is queried in (ADR
      // 0025).
      CLOUDFLARE_ACCOUNT_ID: bindings.text(
        instanceVar('CLOUDFLARE_ACCOUNT_ID'),
      ),
      // Uploaded by the deploy with `--secrets-file`. The allow-list is
      // a secret because the deploy prints plain-text vars in a public
      // log. The OAuth client secrets are not declared: one sign-in
      // provider is enough, and a first deploy fails when a declared
      // secret is missing. src/env.d.ts types them, and the deploy
      // workflow checks that each provider is complete.
      CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: bindings.secret(),
      // Account Analytics Read only: the roll-up reads events back (ADR
      // 0025).
      CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN: bindings.secret(),
    },
  },
});
