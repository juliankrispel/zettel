import { test, expect, type Page } from "@playwright/test";
import { Client } from "../../collab-proto/src/client-core.ts";
import { readDir, writeTxn } from "../../zettel-cli/src/doc-io.ts";
import { startSession as start, txnNames, waitUntilReady, zettel, type Session } from "./harness.ts";
import {
  anchorAt, doc as emptyDoc, marker, materialize, positionCount, serializePositionId, spliceAt, tx,
  type Doc, type Op, type PositionId,
} from "@zettel/model";
import { MARGINALIA } from "@zettel/marginalia";
import { COMMENT_MARK, commentThreadIsland } from "@zettel/island-comment";

// ROW 68: THE HIDDEN-REGION CARVE, ON THE ARM jsdom CANNOT REACH.
//
// `packages/view-dom/src/hidden-span.ts` carves an edit range around any top-level block the
// view's `showBlock` predicate hides, so a selection crossing an invisible comment region
// deletes the prose either side and steps over the islands. Its six existing gates
// (`mount.hidden-region-delete.test.ts`, `hidden-span.test.ts`) all run under jsdom, whose
// `InputEvent` has NO `getTargetRanges()` at all — so every one of them takes mount's valve
// (`valve.ts`'s `chooseRange`) through the FALLBACK arm, the live `Selection`. A real browser
// supplies target ranges and takes the TARGET arm instead.
//
// `carveFor` sits downstream of both arms, so the guard applies to the target arm by
// construction. By construction is not measured, and this is the core edit path every keystroke
// crosses — so these gates measure it, in Chromium, and gate 1 proves which arm it ran on rather
// than assuming.
//
// THE FIXTURE IS A LEGACY RECORD, DELIBERATELY. Since 0.23.0 no writer can strand the region any
// more: every body door places at `bodyEndOffset` (`packages/marginalia/src/comments.ts`), in
// FRONT of the region. The records this guard exists for are the ones already written — so the
// fixture reproduces exactly how they were made, by appending prose at the document's true end
// (`positionCount`) after a comment existed, through the same `Client` door the CLI writes
// through. A hand-forged transaction would prove nothing about a record anyone actually has —
// UNLESS the shape it forges is no longer reachable any other way, which is exactly what
// happened next (see `buildScene`'s comment below): a hand-forged transaction became the only
// way to build this fixture at all.
const startSession = (): Promise<Session> => start({ prefix: "newsprint-hidden-region-e2e-", seat: "agent" });

/** The thread's opening reply, asserted verbatim by the CLI read-back. */
const THREAD_TEXT = "a thread that must survive an ordinary prose delete";

// The offset range of `text`'s first occurrence in `d`'s materialized reading — `zettel comment`'s
// own resolution (`requireBodyBlock`) spans a whole block the same way; this mirrors it for a
// fixture that never goes through that CLI path. Named for what it does, not what it stands in
// for: this is not a hidden-span search, just an anchor-range lookup.
const anchorRangeFor = (d: Doc, text: string): { from: number; to: number } => {
  const from = materialize(d).indexOf(text);
  if (from === -1) throw new Error(`fixture doc does not contain ${JSON.stringify(text)}`);
  return { from, to: from + text.length };
};

/**
 * Build the scene: paragraph "hello", a comment on it, paragraph "world".
 *
 * `strand` decides where "world" lands, and it is the ONLY variable between the two gates below:
 *
 *   `true`  — at `positionCount`, BEHIND the comment region, which is what every pre-0.23.0
 *             writer did and what leaves the region invisible in the middle of the body.
 *   `false` — through today's `zettel append`, which places at the end of the BODY, so the
 *             region stays where `buildComment` put it: last. Nothing hidden lies between the
 *             two paragraphs, and the control below proves the ordinary merge still happens.
 *
 * FIXTURE-VS-VERB (fix round 1, Task 13's e2e finding): `strand: true` used to file its comment
 * through the live `zettel comment` verb, same as `strand: false`. That verb now runs through
 * `buildComment` (spec unplaced-islands §4), which files EVERY new thread unplaced — no
 * position, no splice, no marginalia region, by construction (G3). For `strand: false` that is
 * fine: the CONTROL never wanted a region between "hello" and "world" in the first place, and an
 * unplaced thread produces that exact "nothing hidden" shape for a different, equally valid
 * reason. For `strand: true` it is fatal: the whole point of THIS shape is a thread that DOES
 * occupy a body position, stranded behind later prose, which is what `carveFor` exists to step
 * around. A verb that can no longer place anything cannot build that fixture anymore, at all —
 * so `strand: true` now hand-forges the placed shape directly (marginalia marker + island,
 * spliced into the body, plus the SAME anchor-mark composition the pre-migration `buildComment`
 * used — see `tools/collab-proto/test/append-body-end.test.ts`'s `withPlacedComment`, the
 * reference this mirrors), then replies into it through the ordinary, placement-agnostic reply
 * seam (`Client.replyMarkdown` — Task 7's migration made `bodyDocOf`/`applyToSlot` resolve a
 * reply identically whether the thread they target is placed or not, so this is not a special
 * path, just the normal one pointed at a placed island). This is not a step down in fidelity:
 * "the records this guard exists for are the ones already written" is now true in the strongest
 * sense available — nothing running today can write one, so nothing but a hand-forged
 * transaction can prove the guard still protects it.
 *
 * The legacy write uses its own seat (`legacy-writer`), never the session's: two writers minting
 * counters on ONE seat is the double-spend hazard `CLAUDE.md` names, and a fixture has no
 * business manufacturing it.
 */
const buildScene = (s: Session, strand: boolean): void => {
  const append = (text: string) => {
    const r = zettel(["append", "--agent", s.seat, s.rec, text], s.home);
    expect(r.status, `append ${text}: ${r.stderr || r.stdout}`).toBe(0);
  };
  append("hello");

  if (!strand) {
    const handles = zettel(["read", s.rec, "--handles"], s.home).stdout;
    const line = handles.split("\n").find((l) => l.includes("hello"));
    if (line === undefined) throw new Error(`no --handles line contains "hello":\n${handles}`);
    const handle = line.trim().split(/\s+/)[0]!;
    const commented = zettel(["comment", "--agent", s.seat, s.rec, handle, THREAD_TEXT], s.home);
    expect(commented.status, `comment: ${commented.stderr || commented.stdout}`).toBe(0);
    append("world");
    return;
  }

  const { baseJson, txns } = readDir(s.rec);
  const legacy = new Client("legacy-writer", baseJson, txns);

  // File the PLACED thread: a `marginalia` marker + an empty `comment-thread` island, spliced at
  // the body's true end, plus the anchor mark over "hello" — the exact two-op composition
  // pre-migration `buildComment` minted in one transaction (`insert` + `mark`), just built by
  // hand because the live door can no longer produce it.
  let threadId!: PositionId;
  const filed = legacy.edit((doc, alloc) => {
    threadId = alloc.alloc(1)[0]!;
    const { from, to } = anchorRangeFor(doc, "hello");
    const insert = spliceAt(doc, positionCount(doc), 0, [marker(alloc.alloc(1)[0]!, MARGINALIA), commentThreadIsland(threadId, emptyDoc())]);
    const mark: Op = {
      op: "mark",
      markOp: {
        id: alloc.alloc(1)[0]!, type: COMMENT_MARK, action: "add",
        start: anchorAt(doc, from, "before"), end: anchorAt(doc, to, "after"),
        value: serializePositionId(threadId),
      },
    };
    return tx({ origin: "comment", agent: "legacy-writer" }, insert, mark);
  }, "e2e-legacy-fixture");
  writeTxn(s.rec, filed);

  // The opening reply — through the ordinary, placement-agnostic reply seam, so this exercises
  // the exact same builder a live `zettel comment ... THREAD_TEXT` call would have, just aimed
  // at a thread that already has a body position.
  const handle = serializePositionId(threadId);
  writeTxn(s.rec, legacy.replyMarkdown(handle, THREAD_TEXT, "e2e-legacy-fixture"));

  // "world" lands at the document's true end, behind the region — unchanged from before.
  writeTxn(s.rec, legacy.appendAt("world", legacy.positionCount(), undefined, "e2e-legacy-fixture"));
};

/** The record as a second, independent reader sees it — sharing no state with the browser. */
const cliReading = (s: Session): string => zettel(["read", s.rec], s.home).stdout;
const cliComments = (s: Session): string => zettel(["read", s.rec, "--comments"], s.home).stdout;

/** Every rendered paragraph's text, in order — including the empty one a fresh record is born with. */
const paragraphs = (page: Page): Promise<string[]> =>
  page.locator("#editor p").evaluateAll((ps) => ps.map((p) => p.textContent ?? ""));

/**
 * Record what `getTargetRanges()` reports for the next delete, from the page's own side.
 *
 * This is the ARM PROOF, and it is why this file exists. mount's valve keys on exactly one
 * number — `targetRanges.length` — so a capture-phase listener reading the same number off the
 * same event says which arm mount took, without a debug hook in production code. jsdom's
 * `InputEvent` has no such method: there, this would read -1.
 */
const watchTargetRanges = (page: Page): Promise<void> =>
  page.evaluate(() => {
    (window as unknown as { __targetRanges: number[] }).__targetRanges = [];
    document.addEventListener("beforeinput", (e) => {
      const ev = e as InputEvent;
      if (!ev.inputType.startsWith("delete")) return;
      const fn = (ev as { getTargetRanges?: () => unknown[] }).getTargetRanges;
      (window as unknown as { __targetRanges: number[] }).__targetRanges.push(
        typeof fn === "function" ? fn.call(ev).length : -1,
      );
    }, true);
  });

const targetRangeCounts = (page: Page): Promise<number[]> =>
  page.evaluate(() => (window as unknown as { __targetRanges: number[] }).__targetRanges);

/**
 * A real mouse drag from a character boundary inside "hello" to one inside "world", then
 * Backspace. Coordinates come from the live DOM's own Range rects, never guessed pixels
 * (conversation.e2e.ts's idiom).
 */
const dragDeleteAcross = async (page: Page, from: { word: string; chars: number }, to: { word: string; chars: number }): Promise<void> => {
  const point = async (word: string, chars: number, edge: "left" | "right") => {
    const box = await page.evaluate(({ needle, count }) => {
      const p = [...document.querySelectorAll("#editor p")].find((x) => (x.textContent ?? "").trim() === needle);
      if (!p) throw new Error(`no paragraph reads ${JSON.stringify(needle)}`);
      // NOT `p.firstChild`: the editor paints a run inside its own keyed <span>, so a paragraph's
      // first child is an ELEMENT and `setEnd(el, 2)` measures child nodes, not characters.
      const t = document.createTreeWalker(p, NodeFilter.SHOW_TEXT).nextNode() as Text | null;
      if (!t) throw new Error(`the paragraph reading ${JSON.stringify(needle)} paints no text node`);
      const r = document.createRange();
      r.setStart(t, 0);
      r.setEnd(t, count);
      const rect = r.getBoundingClientRect();
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    }, { needle: word, count: chars });
    return { x: edge === "right" ? box.right : box.left, y: box.y };
  };
  const a = await point(from.word, from.chars, "right");
  const b = await point(to.word, to.chars, "right");
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press("Backspace");
};


/**
 * The whole scene up to and including the gesture, shared by the gates below.
 *
 * THREE GATES, NOT ONE, and that is the reason this helper exists. Row 68 names two claims — the
 * thread survives, and the two blocks do not merge — and a single test asserting both proves only
 * whichever fails FIRST: with `carveFor` neutered, the paragraph count reds and the run stops
 * before the record is ever read back. Split, each claim is independently red under that
 * mutation, which is the only way either one is a gate rather than a bystander.
 *
 * Returns the record's transaction count from BEFORE the edit, so a caller can wait for the
 * browser's own write to land rather than reading a record the edit has not reached yet.
 */
const stagedDelete = async (page: Page, s: Session, strand: boolean): Promise<number> => {
  buildScene(s, strand);
  const before = txnNames(s.rec).length;
  await page.goto(s.url);
  await waitUntilReady(page);

  // THE FIXTURE CHECK. The thread exists, and the two paragraphs are painted adjacent with
  // nothing between them — which is true of BOTH placements, because the region is invisible
  // either way. What differs is the model, and that is exactly what these gates measure.
  expect(cliComments(s), "the scene opens with one thread on the first paragraph").toContain(THREAD_TEXT);
  await expect(page.locator("#editor p")).toHaveCount(3); // the born-empty block, hello, world
  expect(await paragraphs(page)).toEqual(["", "hello", "world"]);

  await watchTargetRanges(page);
  await dragDeleteAcross(page, { word: "hello", chars: 2 }, { word: "world", chars: 3 });

  // THE ARM PROOF, and the reason this file exists at all: Chromium reported exactly one target
  // range for this delete, so mount's valve took the "target" arm. -1 would mean
  // getTargetRanges() is missing (jsdom's shape, where every existing gate for this guard runs);
  // 0 would mean the fallback arm those gates take.
  expect(await targetRangeCounts(page), "Chromium supplies one target range for a selection delete")
    .toEqual([1]);
  return before;
};

test("a selection spanning a hidden comment region leaves the threads alone", async ({ page }) => {
  const s = await startSession();
  try {
    const before = await stagedDelete(page, s, true);

    // Read back by the CLI — a second reader sharing no memory with the browser. Waiting for the
    // record to GROW first is what stops this from passing against a record the edit never
    // reached: an unwritten delete cannot have swept anything.
    await expect.poll(() => txnNames(s.rec).length, { timeout: 10_000 }).toBeGreaterThan(before);
    await expect.poll(() => cliReading(s), { timeout: 10_000 }).not.toContain("hello");
    expect(cliComments(s), "the thread is still there, verbatim").toContain(THREAD_TEXT);
    expect(cliComments(s), "and it does not report itself retracted").not.toContain("retracted");
  } finally {
    await s.stop();
  }
});

test("the two blocks either side of a hidden region do not merge, because something is between them", async ({ page }) => {
  const s = await startSession();
  try {
    await stagedDelete(page, s, true);

    // Deliberate and stated in hidden-span.ts: an ordinary cross-block delete merges the blocks,
    // and that is impossible here. The reader loses exactly the characters they selected and
    // keeps two blocks. COUNT is asserted apart from CONTENT because a merge changes the count,
    // and a text-only assertion cannot see it.
    await expect(page.locator("#editor p")).toHaveCount(3);
    expect(await paragraphs(page)).toEqual(["", "he", "ld"]);
    await expect.poll(() => cliReading(s), { timeout: 10_000 }).toContain("he\nld");
  } finally {
    await s.stop();
  }
});

test("CONTROL: with the region at the document end the same drag merges the two blocks", async ({ page }) => {
  // Position is the only variable, and this is what proves the two gates above measure the guard
  // rather than a gesture that quietly did nothing: the identical drag, on a record written by
  // today's `append`, still performs an ordinary cross-block delete — two paragraphs become one.
  const s = await startSession();
  try {
    await stagedDelete(page, s, false);

    await expect(page.locator("#editor p")).toHaveCount(2);
    expect(await paragraphs(page)).toEqual(["", "held"]);
    await expect.poll(() => cliComments(s), { timeout: 10_000 }).toContain(THREAD_TEXT);
  } finally {
    await s.stop();
  }
});
