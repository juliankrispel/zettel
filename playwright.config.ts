import { defineConfig, devices } from "@playwright/test";

// Real-Chromium e2e. Vitest only globs packages/*/src/**/*.test.ts and scripts/**/*.test.ts,
// so the e2e directories (and their *.e2e.ts files) are naturally outside its reach -- no
// separate exclude needed.
//
// ONE CONFIG, ONE COMMAND: `pnpm test:e2e`. Every browser suite is a PROJECT here rather than
// a separate config. A browser gate in its own config means the normal invocation runs
// everything EXCEPT the tests that drive a real browser, and a gate nobody invokes
// is worse than no gate, because the suite then READS like it has browser coverage. Two
// configs is also the same shape of mistake as two grammars: the second one drifts, and the
// drift is invisible until it matters.
//
// Focused runs: `pnpm test:e2e --project=view-dom` or `pnpm test:e2e --project=view-dom-webkit`.
// Before a merge, `pnpm test:e2e:repeat` runs every test three times, so a test that fails only
// sometimes shows up as a red rather than passing once by luck.
export default defineConfig({
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:5599",
  },
  projects: [
    // The model-authoritative contenteditable loop (M3.0 risk-kill), against the demo pages
    // the `webServer` below builds and serves.
    {
      name: "view-dom",
      testDir: "packages/view-dom/e2e",
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "view-dom-webkit",
      testDir: "packages/view-dom/e2e",
      testMatch: ["**/quote-boundaries.e2e.ts", "**/task-checkbox.e2e.ts", "**/typing.e2e.ts"],
      use: { ...devices["Desktop Safari"] },
    },
    // The kitchen-sink page, built on request by its own esbuild server below.
    {
      name: "kitchen-sink",
      testDir: "packages/kitchen-sink/e2e",
      use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:5600" },
    },
  ],
  // Serves the view-dom demo pages only.
  //
  // `< /dev/zero` is load-bearing: esbuild --serve EXITS when its stdin closes, and Playwright
  // gives a webServer no stdin, so without it this command can never start -- it only ever
  // appeared to work because `reuseExistingServer` adopted a server somebody had left running,
  // which made a cold machine the only place the defect was visible. /dev/zero rather than the
  // usual `sleep | ` because a held-open pipe is a second process to leak, and one of those ran
  // here for ten days. `reuseExistingServer` keeps a focused
  // `--project=view-dom` run cheap when one is already up; when it is not, the build cost is
  // the price of one command that runs everything.
  webServer: [{
    command: "pnpm demo:build:m1-ime && pnpm demo:build && pnpm demo:build:playground && pnpm demo:build:table && pnpm demo:build:figure && pnpm demo:build:typing && pnpm demo:build:paste-views && pnpm demo:build:grouped && npx esbuild --servedir=packages/view-dom/demo --serve=127.0.0.1:5599 < /dev/zero",
    url: "http://127.0.0.1:5599",
    reuseExistingServer: true,
  }, {
    command: "npx esbuild packages/kitchen-sink/src/main.ts --bundle --format=esm --outdir=packages/kitchen-sink/public --servedir=packages/kitchen-sink/public --serve=127.0.0.1:5600 < /dev/zero",
    url: "http://127.0.0.1:5600",
    reuseExistingServer: true,
  }],
});
