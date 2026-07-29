import { defineConfig, devices } from "@playwright/test";

// Real-Chromium e2e for the view-dom model-authoritative contenteditable
// loop (M3.0 risk-kill). Vitest only globs packages/*/src/**/*.test.ts, so
// this directory (and its *.e2e.ts files) is naturally outside its reach --
// no separate exclude needed.
export default defineConfig({
  testDir: "packages/view-dom/e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:5599",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm demo:build:m1-ime && pnpm demo:build && pnpm demo:build:playground && pnpm demo:build:table && pnpm demo:build:figure && pnpm demo:build:spans && npx esbuild --servedir=packages/view-dom/demo --serve=127.0.0.1:5599",
    url: "http://127.0.0.1:5599",
    reuseExistingServer: true,
  },
});
