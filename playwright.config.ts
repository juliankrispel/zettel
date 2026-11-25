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
    {
      name: "view-dom-webkit",
      testDir: "packages/view-dom/e2e",
      testMatch: "**/quote-boundaries.e2e.ts",
      use: { ...devices["Desktop Safari"] },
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
    // THE ENGINE-SENSITIVE GATES, IN THE ENGINE THAT IS SENSITIVE. Everything above runs in
    // Chromium, which is the right and cheap choice for most of what these gates assert. It is
    // the WRONG choice for one whole class of defect: Chromium and WebKit disagree about which
    // gestures are REPORTED to the page at all, and the desktop app ships WKWebView -- so a
    // Chromium-only suite is structurally blind to exactly the surface the owner reads in.
    //
    // Measured 2026-09-13, Backspace at the start of the lone remaining element of a bare
    // contenteditable -- the whole table, both engines:
    //
    //             lone empty p   lone empty h2   lone empty blockquote   lone empty pre   lone li
    //   chromium   beforeinput    beforeinput     beforeinput             beforeinput      beforeinput
    //   webkit     NONE           NONE            NONE                    NONE             beforeinput
    //
    // WebKit withholds `beforeinput` exactly when the delete would empty the host, and removes
    // the element anyway -- leaving a bare contenteditable with no block the model owns, which is
    // the state reported as "formatting no longer works". ELEVEN Chromium gestures could not see
    // it; the same three gestures under WebKit went red against 0.136.0 on the first run.
    //
    // SCOPED BY `testMatch`, NOT RUN WHOLE. The full newsprint suite under WebKit has a large
    // pre-existing red baseline (clipboard permissions, focus ordering, avatar timing) that has
    // nothing to do with engine-sensitive editing, and a project with a red baseline is a project
    // nobody reads. Add a file here only when its subject is a genuine engine disagreement.
    {
      name: "newsprint-webkit",
      testDir: "tools/newsprint/e2e",
      testMatch: ["**/last-block-backspace.e2e.ts", "**/zero-block.e2e.ts", "**/quote-editing.e2e.ts", "**/list-edges.e2e.ts"],
      fullyParallel: false,
      timeout: 90_000,
      use: { ...devices["Desktop Safari"] },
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
