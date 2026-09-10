import { expect, test, type Page } from "@playwright/test";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, loadDoc } from "@zettel/collaboration";
import { walkBlocks } from "@zettel/editor";
import { registerCommentIsland } from "@zettel/island-comment";
import { deleterOf, isDeleted, materialize, positionIdAt, type Doc, type PositionId } from "@zettel/model";
import { readThreads, type ProposalSpan } from "@zettel/marginalia";
import { readDir, writeTxn } from "../../zettel-cli/src/doc-io.ts";
import { TSX_LOADER, startSession, txnNames, waitUntilReady, zettel } from "./harness.ts";

registerCommentIsland();

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED = join(HERE, "seed-suggestion.ts");
const RECEIPTS = "/private/tmp/zettel-suggested-edits-receipts";

const receipt = async (target: Page | import("@playwright/test").Locator, name: string): Promise<void> => {
  if (process.env["ZETTEL_PAPER_RECEIPTS"] !== "1") return;
  mkdirSync(RECEIPTS, { recursive: true });
  await target.screenshot({ path: join(RECEIPTS, name) });
};

const isolatedEnv = (home: string): NodeJS.ProcessEnv => ({
  ...process.env,
  ZETTEL_AGENT: "",
  XDG_CONFIG_HOME: join(home, "xdg"),
  XDG_STATE_HOME: join(home, "state"),
  XDG_DATA_HOME: join(home, "data"),
  ZETTEL_NO_BROWSER: "1",
});

const blockHandleFor = (record: string, home: string, words: string): string => {
  const read = zettel(["read", record, "--handles"], home);
  expect(read.status, read.stderr || read.stdout).toBe(0);
  const row = read.stdout.split("\n").find((line) => line.includes(words));
  if (row === undefined) throw new Error(`no block contains ${JSON.stringify(words)}:\n${read.stdout}`);
  return row.trim().split(/\s+/)[0]!;
};

const seedSuggestion = (
  record: string,
  home: string,
  seat: string,
  handle: string,
  replacement: string,
  note = "", thread = "", replyTo = "",
): string => {
  const seeded = spawnSync("node", [
    "--import", TSX_LOADER, SEED, record, seat, handle, replacement, note, thread, replyTo,
  ], { cwd: home, encoding: "utf8", env: isolatedEnv(home) });
  expect(seeded.status, seeded.stderr || seeded.stdout).toBe(0);
  return (JSON.parse(seeded.stdout) as { thread: string }).thread;
};

const currentDoc = (record: string): Doc => {
  const { baseJson, txns } = readDir(record);
  return loadDoc(baseJson, txns);
};

const idsIn = (record: Doc, spans: readonly ProposalSpan[]): PositionId[] => spans.flatMap((span) =>
  Array.from({ length: span.to - span.from }, (_, at) => positionIdAt(record, span.from + at)),
);

const newTxn = async (record: string, before: ReadonlySet<string>): Promise<string> => {
  await expect.poll(() => txnNames(record).filter((name) => !before.has(name)).length).toBe(1);
  return txnNames(record).find((name) => !before.has(name))!;
};

const doorOf = (record: string, name: string): unknown =>
  (JSON.parse(readFileSync(join(record, "txns", name), "utf8")) as { meta?: { door?: unknown } }).meta?.door;

const watchMotion = (page: Page): Promise<void> => page.addInitScript(() => {
  const animate = Element.prototype.animate;
  const win = window as typeof window & { __suggestionMotion: number[] };
  win.__suggestionMotion = [];
  Element.prototype.animate = function (frames, options) {
    win.__suggestionMotion.push(typeof options === "number" ? options : Number(options?.duration ?? 0));
    return animate.call(this, frames, options);
  };
});

const openThread = async (page: Page, handle: string): Promise<void> => {
  const row = page.locator(`.margin-row[data-thread="${handle}"]`);
  await expect(row).toHaveCount(1);
  if (!await row.isVisible()) {
    for (const cluster of await page.locator('.margin-cluster[aria-expanded="false"]').all()) await cluster.click();
  }
  await row.click();
};

test("a contracted conversation reviews clean proposals in place through one dispatch door", async ({ page }) => {
  const session = await startSession({ prefix: "shell-suggestion-review-", seat: "prompt" });
  try {
    await watchMotion(page);
    const before = "TLS erzwingen, falls intern noch über HTTP zugegriffen wird.";
    const after = "HTTPS ist im Browser sichtbar — vermutlich TLS-Terminierung per Reverse-Proxy vor Odoo. Kurz bei der IT bestätigen: Ist Odoos eigener Port (meist 8069) auch noch direkt über HTTP erreichbar, oder läuft aller Zugriff zwingend über den Proxy?";
    expect(zettel(["append", "--agent", session.seat, session.rec, before], session.home).status).toBe(0);
    const snapshot = readDir(session.rec);
    const human = new Client(session.seat, snapshot.baseJson, snapshot.txns);
    const block = walkBlocks(human.doc).find((b) => b.text === before)!;
    const opened = human.comment(block.contentStart, block.contentStart + before.length, "test/fixture", Date.now());
    writeTxn(session.rec, opened.file);
    for (const text of ["Does Odoo use plain HTTP?", "It looks like it uses HTTPS in the browser.", "Please make this a confirmation question."])
      writeTxn(session.rec, human.replyMarkdown(opened.handle, text, "test/fixture", Date.now()));
    const target = readThreads(human.doc).find((t) => t.handle === opened.handle)!.replies.at(-1)!.handle;
    await page.setViewportSize({ width: 1440, height: 1150 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);
    await openThread(page, opened.handle);
    const first = seedSuggestion(session.rec, session.home, "archivist/claude", block.key, after,
      "Dann würde ich den Punkt als Bestätigungsfrage formulieren:", opened.handle, target);
    const card = page.locator(".margin-card");
    const suggestion = card.locator(`[data-shell-suggestion-card="${first}"]`);
    await expect(card.locator(".margin-turn")).toHaveCount(2);
    await expect(page.locator(".margin-row")).toHaveCount(1);
    await expect(suggestion.locator(".suggestion-proposed")).toHaveText(after);
    await expect(card.locator(".margin-turns-disclose")).toHaveText("Show 2 hidden turns");
    await expect(page.locator("#editor .suggestion-door")).toHaveText("1 suggested edit · in the conversation →");
    expect(await page.locator("#editor").innerText()).toContain(before);
    expect(await page.locator("#editor").innerText()).not.toContain("HTTPS ist im Browser");
    const count = txnNames(session.rec).length;
    await page.mouse.move(500, 100);
    await receipt(page, "conversation-open.png");
    await suggestion.locator("summary").click();
    await expect(suggestion.locator(".suggestion-original p")).toHaveText(before);
    await page.mouse.move(500, 100);
    await receipt(page, "conversation-compare.png");
    if (process.env["ZETTEL_PAPER_RECEIPTS"] === "1") await page.waitForTimeout(220);
    await receipt(card, "conversation-card.png");
    expect(txnNames(session.rec)).toHaveLength(count);
    const measured = await suggestion.evaluate((node) => {
      const style = (selector: string) => getComputedStyle(node.querySelector(selector)!);
      const rail = getComputedStyle(node);
      const proposed = style(".suggestion-proposed"), original = style(".suggestion-original p"), action = style(".suggestion-action");
      return { rail: rail.borderLeftWidth, inset: rail.paddingLeft, gap: rail.gap,
        font: proposed.fontSize, line: proposed.lineHeight, originalPadding: original.padding,
        summaryBorder: style("summary").borderWidth, radius: original.borderRadius, height: action.height, actionPadding: action.padding, actionRadius: action.borderRadius };
    });
    expect(measured).toEqual({ rail: "2px", inset: "10px", gap: "10px", font: "14px", line: "22px",
      originalPadding: "10px 11px", summaryBorder: "0px", radius: "2px", height: "32px", actionPadding: "0px 16px", actionRadius: "3px" });
    await suggestion.locator("summary").focus();
    await page.keyboard.press("Tab");
    await expect(suggestion.getByRole("button", { name: "Accept", exact: true })).toBeFocused();
    const beforeAccept = new Set(txnNames(session.rec));
    await page.evaluate(() => { (window as typeof window & { __suggestionMotion: number[] }).__suggestionMotion = []; });
    await suggestion.getByRole("button", { name: "Accept", exact: true }).click();
    expect(await page.evaluate(() => (window as typeof window & { __suggestionMotion: number[] }).__suggestionMotion))
      .toEqual(expect.arrayContaining([180, 600]));
    await receipt(page, "conversation-accepted-motion.png");
    await expect(suggestion.locator(".suggestion-decision")).toHaveText(`Accepted by ${session.seat}`);
    expect(doorOf(session.rec, await newTxn(session.rec, beforeAccept))).toBe("editor/dispatch");
    await expect(page.locator("#editor")).toContainText(after);
    const second = seedSuggestion(session.rec, session.home, "archivist/claude", block.key, "A second proposed account.", "An alternative.", opened.handle);
    await expect(card.locator(".margin-turn")).toHaveCount(3);
    const next = card.locator(`[data-shell-suggestion-card="${second}"]`);
    await expect(next.getByRole("button", { name: "Reject", exact: true })).toBeVisible();
    await expect(card).toHaveAttribute("data-thread", opened.handle);
    await page.setViewportSize({ width: 360, height: 740 });
    await expect.poll(async () => {
      const box = await next.boundingBox();
      return box !== null && box.x >= 0 && box.x + box.width <= 360;
    }).toBe(true);
    const beforeReject = new Set(txnNames(session.rec));
    await next.getByRole("button", { name: "Reject", exact: true }).click();
    await expect(next.locator(".suggestion-decision")).toHaveText(`Rejected by ${session.seat}`);
    expect(doorOf(session.rec, await newTxn(session.rec, beforeReject))).toBe("editor/dispatch");
    await page.reload();
    await waitUntilReady(page);
    await openThread(page, opened.handle);
    await expect(page.locator(".margin-card .margin-turn")).toHaveCount(3);
    await expect(page.locator(".suggestion-decision")).toHaveCount(2);
    await page.locator(".suggestion-original summary", { hasText: "View suggestion" }).click();
    await expect(page.locator(".suggestion-original[open]")).toContainText("A second proposed account.");
  } finally { await session.stop(); }
});

test("human text moved into either proposal span survives the corresponding real decision", async ({ page }) => {
  const session = await startSession({ prefix: "shell-suggestions-moved-e2e-", seat: "agent" });
  try {
    const first = "The quick brown fox crosses the quiet yard.";
    const second = "The slow red fox crosses the wide field.";
    const appended = zettel(["append", "--agent", session.seat, session.rec, `${first}\n\n${second}`], session.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    const insertThread = seedSuggestion(session.rec, session.home, "cc/insert", blockHandleFor(session.rec, session.home, first),
      "The swift brown fox crosses the quiet yard.");
    const deleteThread = seedSuggestion(session.rec, session.home, "cc/delete", blockHandleFor(session.rec, session.home, second),
      "The slow blue fox crosses the wide field.");

    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);
    const card = page.locator(".suggestion-card");
    await openThread(page, insertThread);
    const snapshot = readDir(session.rec);
    const human = new Client(session.seat, snapshot.baseJson, snapshot.txns);
    const insertion = readThreads(human.doc).find((t) => t.handle === insertThread)!.proposal!.inserts[0]!;
    writeTxn(session.rec, human.insertText(insertion.from + 1, "HUMAN-INS", "test/fixture"));
    await expect(page.locator("#editor")).toContainText("HUMAN-INS");
    expect(await page.locator("#editor").innerText()).toContain("HUMAN-INS");
    await card.getByRole("button", { name: "Reject" }).click();
    await openThread(page, deleteThread);

    await expect(card).toHaveAttribute("data-shell-suggestion-card", deleteThread);
    const fresh = readDir(session.rec);
    const human2 = new Client(session.seat, fresh.baseJson, fresh.txns);
    const deletion = readThreads(human2.doc).find((t) => t.handle === deleteThread)!.proposal!.deletes[0]!;
    writeTxn(session.rec, human2.insertText(deletion.from + 1, "HUMAN-DEL", "test/fixture"));
    await expect(card.locator(".suggestion-proposed")).toContainText("HUMAN-DEL");
    await card.getByRole("button", { name: "Accept" }).click();

    await expect(page.locator("#editor")).toContainText("HUMAN-INS");
    await expect(page.locator("#editor")).toContainText("HUMAN-DEL");
    expect(materialize(currentDoc(session.rec))).toContain("HUMAN-INS");
    expect(materialize(currentDoc(session.rec))).toContain("HUMAN-DEL");
  } finally {
    await session.stop();
  }
});

test("a losing deliberate decision refuses before dispatch and writes no transaction", async ({ page }) => {
  const session = await startSession({ prefix: "shell-suggestions-refusal-e2e-", seat: "agent" });
  try {
    const before = "The paragraph remains under the higher seat's standing stamp.";
    const appended = zettel(["append", "--agent", "zz-holder", session.rec, before], session.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    const { baseJson, txns } = readDir(session.rec);
    const holder = new Client("zz-holder", baseJson, txns);
    const block = walkBlocks(holder.doc).find((candidate) => candidate.text === before)!;
    const removed = holder.deleteRange(block.contentStart, block.text.length, "test/fixture");
    const restored = holder.undo("test/fixture");
    if (restored === null || "barrier" in restored) throw new Error("fixture: deletion must be undoable");
    writeTxn(session.rec, removed);
    writeTxn(session.rec, restored.file);
    const thread = seedSuggestion(session.rec, session.home, "cc/proposer", blockHandleFor(session.rec, session.home, before),
      "A replacement account is offered for the entire paragraph.");
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);
    const count = txnNames(session.rec).length;

    await openThread(page, thread);
    await page.locator(".suggestion-card").getByRole("button", { name: "Accept", exact: true }).click();

    await expect(page.locator("#refusal")).toContainText("held by zz-holder");
    await expect(page.locator("#refusal")).toContainText("Nothing was written.");
    await receipt(page.locator("#refusal"), "et-refusal-alert.png");
    await receipt(page.locator(`[data-shell-suggestion-card="${thread}"]`), "et-refused-open.png");
    expect(txnNames(session.rec)).toHaveLength(count);
    await expect(page.locator(`[data-shell-suggestion-card="${thread}"] [data-toolbar-treatment="accept"]`)).toBeVisible();
    await expect(page.locator(`[data-z-suggestion="${thread}"]`)).not.toHaveCount(0);
    expect(readThreads(currentDoc(session.rec)).find((row) => row.handle === thread)?.proposal?.status).toBe("open");
  } finally {
    await session.stop();
  }
});

test("lagged accept and reject converge in either arrival order on the exact vanished state", async ({ page }) => {
  for (const order of ["accept-reject", "reject-accept"] as const) {
    const session = await startSession({ prefix: `shell-suggestions-${order}-e2e-`, seat: "agent" });
    try {
      const before = "The old paragraph has no words in common.";
      const after = "Completely novel replacement language appears here.";
      const appended = zettel(["append", "--agent", session.seat, session.rec, before], session.home);
      expect(appended.status, appended.stderr || appended.stdout).toBe(0);
      const thread = seedSuggestion(session.rec, session.home, "cc/proposer", blockHandleFor(session.rec, session.home, before), after);
      await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
      await waitUntilReady(page);
      await openThread(page, thread);
      await expect(page.locator(`[data-shell-suggestion-card="${thread}"]`)).toBeVisible();

      const { baseJson, txns } = readDir(session.rec);
      const snapshot = loadDoc(baseJson, txns);
      const proposal = readThreads(snapshot).find((row) => row.handle === thread)!.proposal!;
      const originalIds = idsIn(snapshot, proposal.deletes);
      const proposedIds = idsIn(snapshot, proposal.inserts);
      const accepted = new Client("julian", baseJson, txns).acceptProposal(thread, "accept/test");
      const rejected = new Client("nik", baseJson, txns).rejectProposal(thread, "reject/test");
      for (const file of order === "accept-reject" ? [accepted, rejected] : [rejected, accepted]) writeTxn(session.rec, file);

      const decision = page.locator(`[data-shell-suggestion-card="${thread}"] .suggestion-decision`);
      await expect(decision).toHaveText("Rejected by nik, but the kept text was since removed");
      await expect(decision).toHaveClass(/is-vanished/);
      if (order === "accept-reject") {
        await receipt(page.locator(`[data-shell-suggestion-card="${thread}"]`), "et-vanished.png");
      }
      await expect(page.locator(`[data-shell-suggestion-card="${thread}"] [data-toolbar-treatment]`)).toHaveCount(0);
      await expect(page.locator(`[data-z-suggestion="${thread}"]`)).toHaveCount(0);

      const finalDoc = currentDoc(session.rec);
      const final = readThreads(finalDoc).find((row) => row.handle === thread)!.proposal!;
      expect(final).toMatchObject({ status: "rejected", decidedBy: "nik", survives: false });
      expect(final.inserts).toEqual([]);
      expect(final.deletes).toEqual([]);
      expect(materialize(finalDoc)).not.toContain(before);
      expect(materialize(finalDoc)).not.toContain(after);
      expect(originalIds.every((id) => deleterOf(finalDoc, id) === "julian")).toBe(true);
      expect(proposedIds.every((id) => deleterOf(finalDoc, id) === "nik")).toBe(true);
    } finally {
      await session.stop();
    }
  }
});
