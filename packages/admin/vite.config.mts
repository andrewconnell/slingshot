// `cf build` bundles the Worker through Vite. The plugin reads
// cloudflare.config.ts and writes the deployable output to
// .cloudflare/output. The tests use vitest.config.mts instead.
import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig({ plugins: [cloudflare()] });
