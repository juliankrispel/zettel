import { defineConfig, devices } from "@playwright/test";

// Real-Chromium e2e. Vitest only globs packages/*/src/**/*.test.ts and
// tools/newsprint/web/**/*.test.ts, so the e2e directories (and their *.e2e.ts files)
// are naturally outside its reach -- no separate exclude needed.
//
// ONE CONFIG, ONE COMMAND: `pnpm test:e2e`. Both suites are PROJECTS here rather than
// separate configs, and that is a deliberate correction. The newsprint gates began life in
// their own `tools/newsprint/playwright.config.ts`, which meant the normal invocation ran
// everything EXCEPT the only two tests that drive a real browser against a live record --
// the only two that would have caught the defect they exist to guard. A gate nobody invokes
// is worse than no gate, because the suite then READS like it has browser coverage. Two
// configs is also the same shape of mistake as two grammars: the second one drifts, and the
// drift is invisible until it matters.
//
// Focused runs: `pnpm test:e2e --project=newsprint` (or `--project=view-dom`).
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
    // The newsprint surface: `zettel edit`'s editor, against a live butler and a real record
    // directory. These take no part in the shared `webServer` -- each test starts its own
    // butler + surface on free ports over its own temp record, which is precisely what makes
    // "kill the butler mid-session" expressible at all.
    //
    // Serial and long-timeouted because each test spawns two node servers, a pty-driven
    // `zettel init`, and a real editing session.
    {
      name: "newsprint",
      testDir: "tools/newsprint/e2e",
      fullyParallel: false,
      timeout: 90_000,
      use: { ...devices["Desktop Chrome"] },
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
  // `--project=newsprint` run cheap when one is already up; when it is not, the build cost is
  // the price of one command that runs everything.
  webServer: {
    command: "pnpm demo:build:m1-ime && pnpm demo:build && pnpm demo:build:playground && pnpm demo:build:table && pnpm demo:build:figure && pnpm demo:build:spans && npx esbuild --servedir=packages/view-dom/demo --serve=127.0.0.1:5599 < /dev/zero",
    url: "http://127.0.0.1:5599",
    reuseExistingServer: true,
  },
});
