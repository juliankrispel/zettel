import { defineConfig, devices } from "@playwright/test";

// Real-Chromium e2e for the NEWSPRINT surface — the editor a stranger actually types into.
//
// Separate from the repo-root config on purpose. That one exists for view-dom's demo pages and
// carries a `webServer` that builds six demo bundles before anything runs; these tests need a
// live BUTLER and a live RECORD DIRECTORY per test instead, which no shared web server can
// provide. Each test therefore starts its own butler + surface (the same entrypoints
// `zettel edit` spawns) against its own temp record, and tears them down after — which is also
// what makes "kill the butler mid-session" expressible at all.
//
//   npx playwright test -c tools/newsprint/playwright.config.ts
//
// Not parallel: each test binds real ports and drives a real editor; serialising costs a few
// seconds and removes a whole class of flake.
export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  reporter: "list",
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
