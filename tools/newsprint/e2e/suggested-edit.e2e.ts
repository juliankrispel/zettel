import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLI_ENTRY, TSX_LOADER,
  openThreadFromComments, startSession as start, txnNames, waitUntilReady, zettel,
  type Session,
} from "./harness.ts";

// TASK 10 (suggested-edits spec, gate 5): THE BROWSER GATE.
//
// An agent's suggestion arrives over SSE while the page is already open, the editor paints the
// diff inline (`ins.zsuggest` / `del.zsuggest`), the pane's proposal header shows the same diff,
// Accept lands it under the page's own seat, and a second reader -- the CLI -- reads back the
// same accepted state. Same two-reader shape every e2e gate in this suite uses (see
// margin-question.e2e.ts).
//
// Seeding: `zettel_suggest` is MCP-layer only, so seed-suggestion.ts calls the real tool handler
// directly against the session's file-backed record, exactly as seed-margin-question.ts does for
// `zettel_ask` -- see that file's own header for why this is "simpler and equally real" here.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-suggest-e2e-", seat: "agent" });

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_SCRIPT = join(HERE, "seed-suggestion.ts");

// Same shape every other e2e file in this directory hand-rolls (conversation.e2e.ts,
// question-card.e2e.ts, margin-question.e2e.ts, ...) -- not hoisted into harness.ts because each
// caller reads its own Session shape and none of those callers share this module.
const blockHandleFor = (rec: string, home: string, needle: string): string => {
  const out = zettel(["read", rec, "--handles"], home).stdout;
  const line = out.split("\n").find((l) => l.includes(needle));
  if (!line) throw new Error(`no --handles line contains ${JSON.stringify(needle)}:\n${out}`);
  const handle = line.trim().split(/\s+/)[0]!;
  if (handle === "(empty)") throw new Error(`the block containing ${JSON.stringify(needle)} is empty:\n${out}`);
  return handle;
};

// Same XDG containment every spawned CLI call in this suite uses (harness.ts's own `zettel()`,
// question-card.e2e.ts's `isolatedEnv`) -- kept local because harness.ts's own copy is private to
// its `zettel()`/`startSession()`.
const isolatedEnv = (home: string): NodeJS.ProcessEnv => ({
  ...process.env, ZETTEL_AGENT: "",
  XDG_CONFIG_HOME: join(home, "xdg"), XDG_STATE_HOME: join(home, "state"), XDG_DATA_HOME: join(home, "data"),
  ZETTEL_NO_BROWSER: "1",
});

test("an agent's suggestion arrives, the card shows the diff, Accept lands it, and the CLI reads the same thing", async ({ page }) => {
  const s = await startSession();
  try {
    const appended = zettel(["--agent", "cc/asker", "append", s.rec, "the quick brown fox"], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    const handle = blockHandleFor(s.rec, s.home, "the quick brown fox");

    await page.goto(s.url);
    await waitUntilReady(page);

    // ARRIVAL over SSE: the proposal is seeded AFTER the page is open.
    const r = spawnSync("node", ["--import", TSX_LOADER, SEED_SCRIPT, s.rec, "cc/bot", handle, "the slow brown pug", "tighter"],
      { cwd: s.home, encoding: "utf8", env: isolatedEnv(s.home) });
    expect(r.status, r.stderr || r.stdout).toBe(0);
    const thread = (JSON.parse(r.stdout) as { thread: string }).thread;

    const editor = page.locator("#editor");
    await expect(editor.locator("ins.zsuggest")).toHaveCount(2);
    await expect(editor.locator("del.zsuggest")).toHaveCount(2);

    await openThreadFromComments(page, thread);
    const pane = page.locator("#pane");
    await expect(pane.locator("p.pane-proposal del")).toHaveCount(2);
    await expect(pane.locator("p.pane-proposal ins")).toHaveCount(2);
    await expect(pane).toContainText("tighter");
    const before = new Set(txnNames(s.rec));

    await page.locator("[data-proposal-accept]").click();

    await expect(editor.locator("ins.zsuggest")).toHaveCount(0);
    await expect(editor.locator("del.zsuggest")).toHaveCount(0);
    await expect(editor).toContainText("the slow brown pug");
    await expect(pane.locator("p.pane-proposal-decided")).toHaveText(`accepted by ${s.seat}`);
    await expect(pane.locator("[data-proposal-accept]")).toHaveCount(0);
    await expect.poll(() => txnNames(s.rec).length).toBeGreaterThan(before.size);
    expect(txnNames(s.rec).filter((f) => !before.has(f)).length).toBe(1);

    const read = zettel(["read", s.rec, "--comments"], s.home);
    expect(read.stdout).toContain(`proposes: accepted by ${s.seat}`);
    const body = zettel(["read", s.rec], s.home);
    expect(body.stdout).toContain("the slow brown pug");
    expect(body.stdout).not.toContain("{++");
  } finally { await s.stop(); }
});
