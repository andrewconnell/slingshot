import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  test: {
    include: ["src/**/*.test.{ts,tsx}", "test/**/*.test.{ts,tsx}"],
    // scripts/ holds node:test files the root tooling runs; e2e/ is Playwright
    exclude: ["node_modules/**", "dist/**", "scripts/**", "e2e/**"],
    environment: "node",
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/**/*.test.{ts,tsx}", "src/main.tsx", "src/env.d.ts"],
      reportsDirectory: ".build/coverage",
      reporter: ["text-summary", "text"],
    },
  },
});
