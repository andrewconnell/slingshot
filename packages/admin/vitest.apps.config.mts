import { defineConfig } from 'vitest/config';

// The MCP Apps views are browser code: they run in happy-dom, not in
// the Workers pool. happy-dom loads no file (script, stylesheet, image
// or iframe), and apps/test/no-network.ts blocks fetch and XHR and
// records any request happy-dom itself would make.
export default defineConfig({
  test: {
    environment: 'happy-dom',
    environmentOptions: {
      happyDOM: {
        settings: {
          disableJavaScriptFileLoading: true,
          enableCSSFileLoading: false,
          enableImageFileLoading: false,
          enableIframePageLoading: false,
          // a refused load fires `load` instead of logging an error
          handleDisabledFileLoadingAsSuccess: true,
        },
      },
    },
    restoreMocks: true,
    include: ['apps/test/**/*.test.ts'],
    setupFiles: ['./apps/test/no-network.ts'],
    coverage: {
      provider: 'istanbul',
      include: ['apps/**/*.ts'],
      // each apps/<view>/main.ts is one startView call (tested in
      // mount.test.ts), as the CLI excludes src/bin.ts
      exclude: ['apps/test/**', 'apps/*/main.ts'],
      reportsDirectory: '.build/coverage/apps',
      reporter: ['text-summary', 'lcov'],
      thresholds: {
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
    },
  },
});
