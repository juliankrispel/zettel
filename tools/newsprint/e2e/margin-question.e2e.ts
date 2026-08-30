import { expect, test } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mentionedSeats } from "@zettel/marginalia";
import {
  CLI_ENTRY, TSX_LOADER,
  openThreadFromComments, startSession as start, txnNames, waitUntilReady, zettel,
  type Session,
} from "./harness.ts";

// TASK 9 (margin-questions spec §5, gate 4): THE TAP + THE BROWSER GATE.
//
// Task 8 already renders the card (`.margin-option-tap`, `.margin-ruling`); this file proves the
// CLICK. jsdom cannot: `pane-question-card.test.ts` (Task 8) only proves what `blocksToHtml`
// hands the pane, never a real click reaching a write door -- the tap buttons live inside a
// `dangerouslySetInnerHTML` block, so nothing about their click behaviour is provable without a
// real DOM dispatching a real event to a real delegated listener. This is gate 4's own two-reader
// shape (every e2e gate in this slice uses it): the BROWSER mints the ruling, the CLI reads it
// back, independently.
//
// Seeding: `zettel_ask {thread}` is MCP-layer only (spec §6 defers a CLI door for it) -- see
// seed-margin-question.ts's own header for why calling the real tool handler directly, rather
// than driving the (nonexistent) CLI verb, is "simpler and equally real" here.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-margin-e2e-", seat: "agent" });

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED_SCRIPT = join(HERE, "seed-margin-question.ts");

// Same shape every other e2e file in this directory hand-rolls (conversation.e2e.ts,
// question-card.e2e.ts, changes-pane.e2e.ts, ...) -- not hoisted into harness.ts because each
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

/**
 * Mints the margin question turn through the REAL `zettel_ask {thread}` tool handler
 * (seed-margin-question.ts), posed by `cc/asker` -- so the question turn's own author (spec §4:
 * "the asker is the question turn's own minting seat") is `cc/asker`, and the ruling the tap
 * mints must summon exactly that seat.
 */
const seedQuestion = (
  rec: string, home: string, threadHandle: string,
  question: string, options: readonly string[], recommended?: number,
): void => {
  const r = spawnSync("node", [
    "--import", TSX_LOADER, SEED_SCRIPT,
    rec, "cc/asker", threadHandle, question, JSON.stringify(options),
    recommended === undefined ? "" : String(recommended),
  ], { cwd: home, encoding: "utf8", env: isolatedEnv(home) });
  expect(r.status, r.stderr || r.stdout).toBe(0);
};

// Every seat mentioned ANYWHERE in the record, read structurally off the txn files -- the same
// read `zettel watch`'s doorbell and conversation.e2e.ts's own `seatsSummoned` use, never the
// in-memory receipt.
const seatsMentioned = (rec: string): string[] => {
  const out = new Set<string>();
  const walk = (d: string): void => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!e.endsWith(".json")) continue;
      for (const s of mentionedSeats(JSON.parse(readFileSync(p, "utf8")))) out.add(s);
    }
  };
  walk(join(rec, "txns"));
  return [...out].sort();
};

test("a real tap mints the branched ruling: the card repaints decided, and a second reader (the CLI) sees the same thing", async ({ page }) => {
  const s = await startSession();
  try {
    // Seed: a paragraph, a thread on it (opened by cc/asker), and a margin question turn with
    // two options, the second recommended.
    const appended = zettel(["--agent", "cc/asker", "append", s.rec, "a paragraph to anchor a thread."], s.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    const anchorHandle = blockHandleFor(s.rec, s.home, "a paragraph to anchor");
    const commented = zettel(["--agent", "cc/asker", "comment", s.rec, anchorHandle, "kickoff"], s.home);
    expect(commented.status, commented.stderr || commented.stdout).toBe(0);
    const threadHandle = /thread (\S+)/.exec(commented.stdout)?.[1];
    expect(threadHandle, `no thread handle in: ${commented.stdout}`).toBeTruthy();

    seedQuestion(s.rec, s.home, threadHandle!, "Ship it now, or wait?", ["Ship now", "Wait a week"], 1);

    await page.goto(s.url);
    await waitUntilReady(page);
    await openThreadFromComments(page, threadHandle!);
    await expect(page.locator("#pane")).toBeVisible();

    // THE CARD, RENDERED (Task 8, already shipped -- this is the fixture check, not the claim).
    const pane = page.locator("#pane");
    await expect(pane).toContainText("Ship it now, or wait?");
    const taps = pane.locator("[data-margin-option-tap]");
    await expect(taps).toHaveCount(2);
    await expect(pane.locator(".margin-option-recommended")).toHaveCount(1);
    await expect(pane.locator(".margin-ruling")).toHaveCount(0);

    const beforeTxns = new Set(txnNames(s.rec));

    // THE TAP. Ordinal 1 is "Wait a week", the recommended option -- chosen deliberately, not
    // the default ordinal 0, so this proves the CLICKED option decides, not merely "the first".
    await pane.locator('[data-margin-option-tap="1"]').click();

    // THE REPAINT: decided, no taps anywhere, the ruling shows the quote.
    await expect(taps).toHaveCount(0);
    const ruling = pane.locator(".margin-ruling");
    await expect(ruling).toHaveCount(1);
    await expect(ruling).toHaveText(`ruled: "Wait a week"`);
    await expect(pane.locator(".margin-ruling-drift")).toHaveCount(0);

    // A NEW transaction actually landed -- not just a local repaint.
    await expect.poll(() => txnNames(s.rec).length).toBeGreaterThan(beforeTxns.size);
    const newFiles = txnNames(s.rec).filter((f) => !beforeTxns.has(f));
    expect(newFiles.length, `exactly one new txn from the tap, got: ${newFiles.join(", ")}`).toBe(1);

    // THE RECORD, READ BACK BY A DIFFERENT READER (gate 4's own two-reader shape): the CLI sees
    // the branched ruling turn.
    const read = zettel(["read", s.rec, "--comments"], s.home);
    expect(read.status, read.stderr || read.stdout).toBe(0);
    expect(read.stdout).toContain(`ruled: "Wait a week" (option 1)`);

    // THE SUMMON: the ruling names the asker -- read structurally off the txn files, not off any
    // in-memory state the browser or this test happens to hold.
    expect(seatsMentioned(s.rec)).toContain("cc/asker");

    // Survives a reload: the decided state is a fold over the record, not client-side memory.
    await page.reload();
    await waitUntilReady(page);
    await openThreadFromComments(page, threadHandle!);
    const paneAfterReload = page.locator("#pane");
    await expect(paneAfterReload.locator("[data-margin-option-tap]")).toHaveCount(0);
    await expect(paneAfterReload.locator(".margin-ruling")).toHaveText(`ruled: "Wait a week"`);
  } finally { await s.stop(); }
});
