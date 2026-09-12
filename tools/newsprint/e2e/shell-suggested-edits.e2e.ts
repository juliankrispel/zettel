import { insulinOverview } from "../web/.shell/zoom/conversation/insulin-overview.fixture.ts";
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

const watchMotion = (page: Page) => page.addInitScript(() => {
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

const readingSuggestion = async (page: Page) => {
  const session = await startSession({ prefix: "suggestion-reading-", seat: "agent" });
  try {
    expect(zettel(["append", "--agent", session.seat, session.rec, "Alpha omega."], session.home).status).toBe(0);
    const block = blockHandleFor(session.rec, session.home, "Alpha omega.");
    const handle = seedSuggestion(session.rec, session.home, "cc/proposer", block, "Alpha secret omega.");
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    await waitUntilReady(page);
    await expect(page.locator("#editor .suggestion-pending-insert")).toHaveText("secret ");
    return { ...session, handle, block };
  } catch (error) { await session.stop(); throw error; }
};

// Name the two DOM boundaries around the hidden atoms, as a browser caret must be able to do.
const besideInsertion = async (page: Page, side: "before" | "after") => page.evaluate((side) => {
  const editor = document.getElementById("editor")!;
  editor.focus();
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const visible: Text[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (!text.parentElement?.closest(".suggestion-pending-insert")) visible.push(text);
  }
  const node = visible.find(n => side === "before" ? n.data.endsWith("Alpha ") : n.data.startsWith("omega."));
  if (!node) throw new Error(`no ${side} boundary around the insertion`);
  window.getSelection()!.setPosition(node, side === "before" ? node.length : 0);
}, side);

// The record's visible reading, trimmed: the fixture record opens with empty blocks, whose blank
// lines are not what these scenes are about.
const readingText = (page: Page): Promise<string> =>
  page.locator("#editor").evaluate((el) => (el as HTMLElement).innerText.trim());

const caretInOriginal = (page: Page) => page.evaluate(() => {
  const selection = window.getSelection()!;
  const node = selection.anchorNode!;
  const range = document.createRange();
  range.selectNodeContents(document.getElementById("editor")!);
  range.setEnd(node, selection.anchorOffset);
  const fragment = range.cloneContents();
  fragment.querySelectorAll(".suggestion-pending-insert").forEach(n => n.remove());
  return { prefix: fragment.textContent,
    hidden: (node instanceof Element ? node : node.parentElement)?.closest(".suggestion-pending-insert") !== null };
});

test("a pending reading mark opens its word card and retires in the pinned passage", async ({ page }) => {
  const session = await readingSuggestion(page);
  try {
    await expect.poll(() => readingText(page)).toBe("Alpha omega.");
    await expect(page.locator("#editor ins.zsuggest")).toBeHidden();
    const mark = page.locator("button.zoom-suggestion-trigger");
    await expect(mark).toHaveCount(1);
    // ONE PRESS. The sentence is a preview shown on hover and focus; pressing the mark goes where
    // it would have sent you (Julian, 2026-09-12). The sheet earns a press only when a block
    // carries several proposals and one cannot be chosen for you.
    await mark.click();
    await expect(page).toHaveURL(new RegExp(`#c/${session.handle}$`));
    await expect(page.locator(".zoom-decision blockquote p")).toHaveCount(1);
    await expect(page.locator(".zoom-decision ins")).toHaveText("secret ");
    await expect(page.locator("#editor")).toHaveAttribute("data-aperture", "");
    await expect(page.locator("#editor ins.zsuggest")).toBeHidden();
    await expect(mark).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(mark).toBeVisible();
    await mark.click();
    await page.getByRole("button", { name: "Reject", exact: true }).click();
    await expect(page.locator(".zoom-suggestion-mark, #editor .zsuggest")).toHaveCount(0);
  } finally { await session.stop(); }
});

test("arrow keys cross a hidden insertion in both directions without entering it", async ({ page }) => {
  const session = await readingSuggestion(page);
  try {
    await besideInsertion(page, "before");
    await page.keyboard.press("ArrowRight");
    expect(await caretInOriginal(page)).toEqual({ prefix: "Alpha o", hidden: false });
    await page.keyboard.press("ArrowLeft");
    expect(await caretInOriginal(page)).toEqual({ prefix: "Alpha ", hidden: false });
    await page.keyboard.press("ArrowLeft");
    expect(await caretInOriginal(page)).toEqual({ prefix: "Alpha", hidden: false });
  } finally { await session.stop(); }
});

for (const side of ["before", "after"] as const) test(`typing immediately ${side} hidden atoms stays visible and preserves the proposal`, async ({ page }) => {
  const session = await readingSuggestion(page);
  try {
    await besideInsertion(page, side);
    await page.keyboard.type("X");
    await expect.poll(() => readingText(page)).toBe("Alpha Xomega.");
    await expect(page.locator("#editor .suggestion-pending-insert")).toHaveText("secret ");
    expect((await caretInOriginal(page)).hidden).toBe(false);
    await expect.poll(() => materialize(currentDoc(session.rec))).toContain("X");
    await page.reload();
    await waitUntilReady(page);
    await expect.poll(() => readingText(page)).toBe("Alpha Xomega.");
  } finally { await session.stop(); }
});

test("selecting and copying across hidden atoms copies only the original wording", async ({ page, context }) => {
  const session = await readingSuggestion(page);
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: session.origin });
    await besideInsertion(page, "before");
    await page.keyboard.press("Home");
    await page.evaluate(() => {
      const range = document.createRange();
      // The passage's own block -- the record also holds empty blocks, and the first is one.
      const block = [...document.querySelectorAll<HTMLElement>("#editor [data-z]")].find((b) => b.textContent?.includes("Alpha"))!;
      range.selectNodeContents(block);
      const selection = window.getSelection()!;
      selection.removeAllRanges(); selection.addRange(range);
    });
    expect(await page.evaluate(() => window.getSelection()!.toString())).toBe("Alpha omega.");
    await page.keyboard.press("ControlOrMeta+c");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Alpha omega.");
  } finally { await session.stop(); }
});

// THE SPINE FOLLOWS THE COLUMN WHEN THE PANE SLIDES. The reading measure is fixed and centred, so
// closing the sidebar TRANSLATES the column without resizing it: a spine that only listened for a
// resize kept its old left and ended up drawn through the prose (Julian, 2026-09-12, with a
// screenshot of three green lines down the middle of the Insulin overview).
test("the spine stays in the gutter when the sidebar opens and closes", async ({ page }) => {
  const session = await readingSuggestion(page);
  try {
    const spine = page.locator(".zoom-suggestion-mark");
    await expect(spine).toHaveCount(1);
    const gutterGap = async () => page.evaluate(() => {
      const mark = document.querySelector(".zoom-suggestion-mark")!.getBoundingClientRect();
      const column = document.querySelector("#editor")!.getBoundingClientRect();
      return Math.round(column.left - mark.left);
    });
    const before = await gutterGap();
    expect(before).toBeGreaterThan(0);

    await page.locator("#zoom-nav-toggle").click();
    await expect(page.locator("#zoom-sidebar")).toBeHidden();
    // Sampled after the slide settles: one reading mid-transition proves nothing either way.
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => {
      const d = a.effect?.getTiming().duration ?? 0;
      return typeof d === "number" && Number.isFinite(d) && d > 0;
    }).map((a) => a.finished.catch(() => {}))));
    await expect.poll(gutterGap).toBe(before);

    await page.locator("#zoom-nav-toggle").click();
    await expect(page.locator("#zoom-sidebar")).toBeVisible();
    await expect.poll(gutterGap).toBe(before);
  } finally { await session.stop(); }
});

// THE PREVIEW IS NOT ALLOWED TO COVER ITS OWN SUBJECT. It used to open 24px to the RIGHT of the
// spine — inside the reading column — so the sentence announcing a rewrite sat on the first lines
// of the block being rewritten (Julian, 2026-09-12, with a screenshot of it over the paragraph).
// Geometry is the only place this is observable: the rule is a hanging position, and a stylesheet
// assertion would only repeat the declaration back.
//
// BOTH NAV STATES, because the room to hang in is the gutter minus wherever the frame starts, and
// the sidebar moves that by 260px. Shut, the sentence hangs in the margin; open at this width
// there is no margin worth the name and it drops below the block. Neither may touch the words.
test("the preview never covers the paragraph it is about, in either nav state", async ({ page }, info) => {
  const session = await readingSuggestion(page);
  try {
    const mark = page.locator(".zoom-suggestion-mark");
    await expect(mark).toHaveCount(1);
    const sheet = page.locator(".zoom-suggestion-sheet");
    const geometry = async () => page.evaluate(() => {
      const rect = (el: Element) => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        return { left, right, top, bottom };
      };
      const block = [...document.querySelectorAll("#editor [data-z]")]
        .find((node) => node.textContent?.includes("Alpha"))!;
      return {
        sheet: rect(document.querySelector(".zoom-suggestion-sheet")!),
        block: rect(block),
        sidebar: rect(document.getElementById("zoom-sidebar")!),
        below: document.querySelector(".zoom-suggestion-mark")!.hasAttribute("data-below"),
      };
    });
    const clear = (g: Awaited<ReturnType<typeof geometry>>): boolean =>
      Math.round(g.sheet.right) <= Math.round(g.block.left) || Math.round(g.sheet.top) >= Math.round(g.block.bottom);

    await mark.hover();
    await expect(sheet).toBeVisible();
    const open = await geometry();
    expect(clear(open)).toBe(true);
    await page.screenshot({ path: info.outputPath("suggestion-preview-nav-open.png") });

    await page.locator("#zoom-nav-toggle").click();
    await expect(page.locator("#zoom-sidebar")).toBeHidden();
    await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => {
      const d = a.effect?.getTiming().duration ?? 0;
      return typeof d === "number" && Number.isFinite(d) && d > 0;
    }).map((a) => a.finished.catch(() => {}))));
    await mark.hover();
    await expect(sheet).toBeVisible();
    const shut = await geometry();
    expect(clear(shut)).toBe(true);
    // With the pane out of the way there IS a margin, and the sentence takes it.
    expect(shut.below).toBe(false);
    expect(Math.round(shut.sheet.right)).toBeLessThanOrEqual(Math.round(shut.block.left));
    expect(shut.sheet.left).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath("suggestion-preview-nav-shut.png") });
  } finally { await session.stop(); }
});

test("several suggestions on one reading block can each be picked", async ({ page }) => {
  const session = await readingSuggestion(page);
  try {
    const second = seedSuggestion(session.rec, session.home, "cc/alternative", session.block, "Alpha hidden omega.");
    // TWO PROPOSALS, ONE SPINE, AND A SHEET THAT LISTS THEM. The native picker is gone with the
    // old mark: a block carries ONE spine however many proposals sit on it (row 105 — one column
    // of marks), and its second level names each of them in a sentence you can choose between.
    const spine = page.locator("button.zoom-suggestion-trigger");
    await expect(page.locator(".zoom-suggestion-mark")).toHaveCount(1);
    await expect(spine).toHaveAttribute("aria-label", "2 suggested edits");
    await spine.click();
    const sentences = page.locator(".zoom-suggestion-sheet button");
    await expect(sentences).toHaveCount(2);
    await sentences.nth(1).click();
    await expect(page).toHaveURL(new RegExp(`#c/(${second}|${session.handle})$`));
    await expect(page.locator(".zoom-decision")).toBeVisible();
    await page.keyboard.press("Escape");
    await spine.click();
    await sentences.nth(0).click();
    await expect(page.locator(".zoom-decision")).toBeVisible();
  } finally { await session.stop(); }
});

test("Levels 1 and 3 hide suggestion marks; Level 0 restores them", async ({ page }) => {
  const session = await readingSuggestion(page);
  try {
    const snapshot = readDir(session.rec);
    const human = new Client(session.seat, snapshot.baseJson, snapshot.txns);
    const block = walkBlocks(human.doc).find(b => b.key === session.block)!;
    const first = human.comment(block.contentStart, block.contentStart + block.text.length, "test/fixture", Date.now());
    writeTxn(session.rec, first.file);
    const second = human.comment(block.contentStart, block.contentStart + block.text.length, "test/fixture", Date.now());
    writeTxn(session.rec, second.file);
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#p/${first.handle}`);
    await waitUntilReady(page);
    await expect(page.locator("#editor")).toHaveAttribute("data-aperture", "");
    await expect.poll(() => readingText(page)).toBe("Alpha omega.");
    await expect(page.locator("#editor ins.zsuggest")).toBeHidden();
    await expect(page.locator(".zoom-suggestion-mark:visible")).toHaveCount(0);
    const reply = human.replyMarkdown(first.handle, "A branch root.", "test/fixture", Date.now());
    writeTxn(session.rec, reply);
    const turn = readThreads(human.doc).find(t => t.handle === first.handle)!.replies[0]!.handle;
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}#t/${turn}`);
    await waitUntilReady(page);
    // At Level 3 the passage header stands down entirely (spec §6), so the editor is hidden rather
    // than an aperture -- either way it is not a surface a Level 0 control belongs on.
    await expect(page.locator("#editor")).toBeHidden();
    await expect(page.locator(".zoom-suggestion-mark:visible")).toHaveCount(0);
    await page.locator(".zoom-crumb-record").click();
    await expect(page.locator("#editor")).not.toHaveAttribute("data-aperture", "");
    await expect(page.locator("button.zoom-suggestion-trigger")).toBeVisible();
  } finally { await session.stop(); }
});

test("reading cards show only two changed words, and a heavy rewrite has clean labelled paragraphs", async ({ page }) => {
  const session = await startSession({ prefix: "suggestion-card-reading-", seat: "agent" });
  try {
    const before = "The quick brown fox crosses the quiet yard.";
    const after = "The swift brown fox crosses the wide yard.";
    const heavyBefore = insulinOverview.original;
    const heavyAfter = insulinOverview.proposed;
    expect(zettel(["append", "--agent", session.seat, session.rec, `${before}\n\n${heavyBefore}`], session.home).status).toBe(0);
    const small = seedSuggestion(session.rec, session.home, "cc/proposer", blockHandleFor(session.rec, session.home, before), after);
    // A REWRITE NOW HAS TO SAY WHY (row 121): the MCP door refuses one that hangs on no answer,
    // so the heavy case is seeded the way an agent must write it — a thread, and a note that
    // becomes the answer in it. The small fix above still needs none; that is the line, exercised.
    const heavyBlock = blockHandleFor(session.rec, session.home, heavyBefore);
    const heavyThread = /thread (\S+)/.exec(
      zettel(["--agent", session.seat, "comment", session.rec, heavyBlock, "Is this plainer?"], session.home).stdout)![1]!;
    const heavy = seedSuggestion(session.rec, session.home, "cc/proposer", heavyBlock, heavyAfter,
      "Plainer wording for a reader who is not a biologist.", heavyThread);
    await page.goto(`${session.origin}/r/?view=zoom&as=${session.seat}`);
    await waitUntilReady(page);
    const marks = page.locator("button.zoom-suggestion-trigger");
    await expect(marks).toHaveCount(2);
    await marks.first().click();
    await expect(page).toHaveURL(new RegExp(`#c/${small}$`));
    const card = page.locator(".zoom-decision");
    await expect(card).toContainText("suggested by cc/proposer");
    await expect(card.locator("blockquote p")).toHaveCount(1);
    await expect(card.locator("del")).toHaveText(["quick", "quiet"]);
    await expect(card.locator("ins")).toHaveText(["swift", "wide"]);
    await expect(page.locator("#editor del.zsuggest").first()).toHaveCSS("text-decoration-line", "none");
    await page.keyboard.press("Escape");
    await marks.nth(1).click();
    // AN ATTACHED PROPOSAL OPENS AT THE CONVERSATION IT HANGS ON, not at its own thread: row 121
    // made the answer the thing a decision belongs under, and the spine's sentence follows that
    // link rather than inventing a second destination.
    await expect(page).toHaveURL(new RegExp(`#c/${heavyThread}$`));
    await expect(card.locator("blockquote p")).toHaveCount(2);
    await expect(card.locator(".zoom-suggestion-label")).toHaveText(["Before", "After"]);
    await expect(card.locator(".zoom-suggestion-before")).toHaveText(`Before${heavyBefore}`);
    await expect(card.locator(".zoom-suggestion-after")).toHaveText(`After${heavyAfter}`);
    await expect(card.locator("del, ins")).toHaveCount(0);
    await expect(card).toContainText("suggested by cc/proposer");
    // The answer it hangs on, printed ON the card (row 121): a rewrite that only shows Before and
    // After asks the reader to accept a rewording with no reason in sight.
    await expect(card.locator(".zoom-suggestion-reason"))
      .toHaveText("Plainer wording for a reader who is not a biologist.");
    await card.getByRole("button", { name: "Reject", exact: true }).click();
    await expect(card).toContainText(`suggested by cc/proposer · rejected by ${session.seat}`);
  } finally { await session.stop(); }
});
