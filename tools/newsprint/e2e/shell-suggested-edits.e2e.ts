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
): string => {
  const seeded = spawnSync("node", [
    "--import", TSX_LOADER, SEED, record, seat, handle, replacement,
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

const putCaretInside = async (page: Page, selector: string): Promise<void> => {
  await page.locator(selector).first().evaluate((element) => {
    const node = element.firstChild;
    if (!(node instanceof Text)) throw new Error("suggestion ink has no text node");
    const range = document.createRange();
    range.setStart(node, Math.min(1, node.length));
    range.collapse(true);
    const selection = getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    document.getElementById("editor")!.focus();
  });
};

test("the default shell reviews a small edit and paragraph rewrite through one dispatch door", async ({ page }) => {
  const session = await startSession({ prefix: "shell-suggestions-e2e-", seat: "agent" });
  try {
    const smallBefore = "Quotas are operator policy at the relay boundary.";
    const smallAfter = "Strict quotas are explicit operator policy at the boundary.";
    const largeBefore = "This paragraph records the old account in a deliberately long and unmistakable form.";
    const largeAfter = "A wholly different account now replaces every material claim in the passage.";
    const appended = zettel([
      "append", "--agent", session.seat, session.rec, `${smallBefore}\n\n${largeBefore}`,
    ], session.home);
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);

    await page.setViewportSize({ width: 1440, height: 1150 });
    await page.goto(`${session.origin}/r/?as=${encodeURIComponent(session.seat)}`);
    await waitUntilReady(page);

    const small = seedSuggestion(
      session.rec, session.home, "cc/small", blockHandleFor(session.rec, session.home, smallBefore), smallAfter,
    );
    const large = seedSuggestion(
      session.rec, session.home, "cc/large", blockHandleFor(session.rec, session.home, largeBefore), largeAfter,
    );
    const seededDoc = currentDoc(session.rec);
    const rows = readThreads(seededDoc);
    const smallReading = rows.find((thread) => thread.handle === small)!.proposal!;
    const largeReading = rows.find((thread) => thread.handle === large)!.proposal!;
    const acceptedIds = idsIn(seededDoc, smallReading.inserts);
    const acceptedDeletes = idsIn(seededDoc, smallReading.deletes);
    const rejectedIds = idsIn(seededDoc, largeReading.inserts);

    const card = page.locator(".suggestion-card");
    await expect(card).toHaveAttribute("data-shell-suggestion-card", small);
    await expect(card.locator(".suggestion-position")).toHaveText("1 OF 2");
    await expect(page.locator(`del[data-z-suggestion="${small}"]`)).not.toHaveCount(0);
    await expect(page.locator(`ins[data-z-suggestion="${small}"]`)).not.toHaveCount(0);
    expect(await page.locator(`del[data-z-suggestion="${small}"]`).first().evaluate((del, handle) => {
      const ins = document.querySelector(`ins[data-z-suggestion="${handle}"]`)!;
      return Boolean(del.compareDocumentPosition(ins) & Node.DOCUMENT_POSITION_FOLLOWING);
    }, small)).toBe(true);
    await receipt(page, "ag-open.png");
    await receipt(card, "et-open.png");

    const readOnly = txnNames(session.rec).length;
    await card.getByRole("button", { name: "Next" }).click();
    await expect(card).toHaveAttribute("data-shell-suggestion-card", large);
    await expect(card.locator(".suggestion-meta")).toHaveText(
      "proposed by cc/large — replaces the paragraph · show what it was",
    );
    await expect(page.locator(`del[data-z-suggestion="${large}"].is-suggestion-hidden`)).not.toHaveCount(0);
    await expect(page.locator(`ins[data-z-suggestion="${large}"].is-suggestion-plain`)).not.toHaveCount(0);
    await receipt(page, "66-large.png");
    await card.getByRole("button", { name: "show what it was" }).click();
    await expect(card.getByRole("button", { name: "show the proposed version" })).toHaveAttribute("aria-expanded", "true");
    expect(txnNames(session.rec)).toHaveLength(readOnly);

    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await card.evaluate((element) => {
      const block = element.closest("[data-z]")!;
      const range = document.createRange();
      range.selectNodeContents(block);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      (block as HTMLElement).focus();
    });
    await page.keyboard.press(process.platform === "darwin" ? "Meta+C" : "Control+C");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).not.toContain("SUGGESTED EDIT");
    expect(copied).not.toContain("proposed by");

    const toggle = card.getByRole("button", { name: "show the proposed version" });
    await toggle.focus();
    await page.keyboard.press("Tab");
    await expect(card.getByRole("button", { name: "Accept" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(card.getByRole("button", { name: "Reject" })).toBeFocused();

    await page.setViewportSize({ width: 360, height: 740 });
    const box = await card.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
    await page.locator("#theme-toggle").evaluate((button) => (button as HTMLButtonElement).click());
    await page.locator("#theme-toggle").evaluate((button) => (button as HTMLButtonElement).click());
    const treatments = await card.evaluate((element) => {
      const accept = getComputedStyle(element.querySelector('[data-toolbar-treatment="accept"]')!);
      const reject = getComputedStyle(element.querySelector('[data-toolbar-treatment="reject"]')!);
      const root = getComputedStyle(document.documentElement);
      return {
        scheme: document.documentElement.dataset["colorScheme"],
        acceptBackground: accept.backgroundColor,
        acceptInk: accept.color,
        rejectBackground: reject.backgroundColor,
        rejectBorder: reject.borderTopColor,
        action: root.getPropertyValue("--action").trim(),
        actionInk: root.getPropertyValue("--action-ink").trim(),
      };
    });
    expect(treatments.scheme).toBe("dark");
    expect(treatments.action).toBe("#2E6152");
    expect(treatments.actionInk).toBe("#F2EFE7");
    expect(treatments.acceptBackground).toBe("rgb(46, 97, 82)");
    expect(treatments.acceptInk).toBe("rgb(242, 239, 231)");
    expect(treatments.rejectBackground).toBe("rgba(0, 0, 0, 0)");
    expect(treatments.rejectBorder).toBe("rgb(46, 97, 82)");

    await page.locator("#theme-toggle").evaluate((button) => (button as HTMLButtonElement).click());
    await page.locator("#theme-toggle").evaluate((button) => (button as HTMLButtonElement).click());
    await page.setViewportSize({ width: 1440, height: 1150 });
    const beforeReject = new Set(txnNames(session.rec));
    await card.getByRole("button", { name: "Reject" }).click();
    await expect(card.locator(".suggestion-decision")).toHaveText(`rejected by ${session.seat}`);
    await page.mouse.click(1200, 1000);
    await receipt(page, "et-rejected-page.png");
    expect(doorOf(session.rec, await newTxn(session.rec, beforeReject))).toBe("editor/dispatch");
    await card.getByRole("button", { name: "Next" }).click();
    await expect(card).toHaveAttribute("data-shell-suggestion-card", small);

    const beforeAccept = new Set(txnNames(session.rec));
    await card.getByRole("button", { name: "Accept" }).click();
    await expect(card.locator(".suggestion-decision")).toHaveText(`accepted by ${session.seat}`);
    await page.mouse.click(1200, 1000);
    await receipt(page, "et-accepted-page.png");
    expect(doorOf(session.rec, await newTxn(session.rec, beforeAccept))).toBe("editor/dispatch");
    await expect(page.locator("#editor ins.zsuggest, #editor del.zsuggest")).toHaveCount(0);
    await expect(page.locator("#editor")).toContainText(smallAfter);
    await expect(page.locator("#editor")).toContainText(largeBefore);

    const finalDoc = currentDoc(session.rec);
    expect(acceptedIds.every((id) => id.agent === "cc/small" && !isDeleted(finalDoc, id))).toBe(true);
    expect(acceptedDeletes.every((id) => deleterOf(finalDoc, id) === session.seat)).toBe(true);
    expect(rejectedIds.every((id) => deleterOf(finalDoc, id) === session.seat)).toBe(true);
    expect(readThreads(finalDoc).filter((thread) => thread.handle === small || thread.handle === large)
      .map((thread) => ({ status: thread.proposal?.status, resolved: thread.resolved })))
      .toEqual([{ status: "accepted", resolved: false }, { status: "rejected", resolved: false }]);
  } finally {
    await session.stop();
  }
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
    await expect(card).toHaveAttribute("data-shell-suggestion-card", insertThread);
    await putCaretInside(page, `ins[data-z-suggestion="${insertThread}"]`);
    await page.keyboard.type("HUMAN-INS");
    await card.getByRole("button", { name: "Reject" }).click();
    await card.getByRole("button", { name: "Next" }).click();

    await expect(card).toHaveAttribute("data-shell-suggestion-card", deleteThread);
    await putCaretInside(page, `del[data-z-suggestion="${deleteThread}"]`);
    await page.keyboard.type("HUMAN-DEL");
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

    await page.getByRole("group", { name: "Suggested edit by cc/proposer" })
      .getByRole("button", { name: "Accept" }).click();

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
      await expect(decision).toHaveText("rejected by nik, but the kept text was since removed");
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
