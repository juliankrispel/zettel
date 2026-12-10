import { defineConfig, devices } from "@playwright/test";

// The typing bench only: `npx playwright test --config packages/view-dom/e2e/bench-typing.config.ts`.
// The default config matches **/*.e2e.ts, so bench-typing.bench.ts never joins the default run.
// No webServer: build ../demo/bench-typing.ts and serve ../demo on 127.0.0.1:5599 first.
export default defineConfig({
  testDir: ".",
  testMatch: "bench-typing.bench.ts",
  workers: 1,
  fullyParallel: false,
  timeout: 900_000,
  reporter: "list",
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:5599" },
});
