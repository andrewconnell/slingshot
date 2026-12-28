// This repo is public, so no instance value is written here: ids, vars
// and the logs destination come from the environment at build time
// (scripts/instance-values.mts), and an unset id is a placeholder.
// scripts/worker-config.test.mts fails on a committed id, account id,
// domain or route. See .claude/rules/WORKERS.md.
import { bindings, defineConfig } from 'cf/config';
import {
  instanceId,
  instanceVar,
  logsDestinations,
} from '../../scripts/instance-values.mts';
import * as entrypoint from './src/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  worker: {
    name: 'slingshot-redirect',
    entrypoint,
    compatibilityDate: '2026-12-08',
    // no domains: the CLI attaches shortlink hostnames (ADR 0011)
    workersDev: false,
    previewUrls: false,
    observability: {
      enabled: true,
      // Application logs go to an OpenTelemetry destination when the
      // deploy sets CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION.
      // Invocation logs store request headers, which carry the client
      // IP and the full user agent, so they stay off (ADR 0012).
      logs: { enabled: true, invocationLogs: false, ...logsDestinations() },
      // Automatic tracing would capture request URLs and query strings
      // once a newer compatibilityDate turns it on, so pin it off.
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
      EVENTS: bindings.analyticsEngineDataset({ name: 'slingshot_events' }),
      // The api-catalog answers 404 while this is empty.
      CLOUDFLARE_WORKER_ADMIN_HOSTNAME: bindings.text(
        instanceVar('CLOUDFLARE_WORKER_ADMIN_HOSTNAME'),
      ),
      // Optional. A hostname that serves the domain named in the
      // x-slingshot-host header, for cutover verification. Empty turns
      // it off (ADR 0017).
      CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME: bindings.text(
        instanceVar('CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME'),
      ),
    },
  },
});
