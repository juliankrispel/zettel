import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import {
  CLI_ENTRY, TSX_LOADER,
  startSession, waitUntilReady, zettel,
  type Session,
} from "./harness.ts";

// TASK 7: THE BROWSER GATES -- the wake (gate 5) and the tap-as-control (gate 8). Neither can be
// claimed from jsdom: gate 5 needs a REAL `zettel watch` process receiving a REAL mention minted
// by a REAL click, and gate 8 needs REAL focus/caret/preventDefault, which jsdom fakes in ways
// that would let the gate pass against broken code (see the caret-arm note below).
//
// Fixture note: everything here was checked against the real CLI before being trusted -- the
// plan's own snippets are BRIEFED, not gospel. Two classes of defect turned up:
//
//   1. `zettel append`'s markdown door treats EVERYTHING after `<dir>` as the verbatim block
//      text (its own --help: "Everything after <dir> is your text, verbatim"), so a trailing
//      `--agent cc/asker` there is never parsed as identity -- it either gets literally appended
//      as words, or (with --blocks already supplying the payload) leaves the write with no
//      identity at all, which is what actually happened: `zettel: no agent identity for a
//      write...`, exit 1. `--agent` is a GLOBAL flag and must precede the verb. `zettel mark`
//      does NOT have this hazard (its parser scans for flags at any position), which is why only
//      the append call needed reordering.
//   2. `zettel watch` requires `--server <origin>` -- it is not optional, and the plan's spawn
//      omitted it entirely, along with the XDG isolation every other spawned CLI call in this
//      suite carries. Without the isolation env, a watcher spawned bare would read (and could
//      mutate) the developer's REAL `~/.config`/`~/.local/state` zettel roots and server note --
//      confirmed by hand against a scratch record before writing this file.
//
// Both fixes are applied below; nothing about the DOM contract or the write path needed to
// change. See task-7-report.md for the manual repro transcript.
const startQuestionSession = (): Promise<Session> =>
  startSession({ prefix: "newsprint-qcard-e2e-", seat: "agent" });

// The block handle for the paragraph containing `needle` -- same shape as every other e2e file's
// own copy (conversation.e2e.ts, changes-pane.e2e.ts, ...); not hoisted into harness.ts because
// each file's copy reads its OWN Session shape and none of those callers share this module.
const blockHandleFor = (rec: string, home: string, needle: string): string => {
  const out = zettel(["read", rec, "--handles"], home).stdout;
  const line = out.split("\n").find((l) => l.includes(needle));
  if (!line) throw new Error(`no --handles line contains ${JSON.stringify(needle)}:\n${out}`);
  const handle = line.trim().split(/\s+/)[0]!;
  if (handle === "(empty)") throw new Error(`the block containing ${JSON.stringify(needle)} is empty:\n${out}`);
  return handle;
};

// Same XDG containment every spawned CLI call in this suite (harness.ts's own `zettel()`,
// conversation.e2e.ts's watcher spawns) uses -- kept local rather than imported because
// harness.ts's versions are private to its own `zettel()`/`startSession()`.
const isolatedEnv = (home: string): NodeJS.ProcessEnv => ({
  ...process.env, ZETTEL_AGENT: "",
  XDG_CONFIG_HOME: join(home, "xdg"), XDG_STATE_HOME: join(home, "state"),
});

// `--blocks -` reads the JSON payload from stdin, so this needs `spawnSync`'s `input` -- which
// harness.ts's own `zettel()` does not thread through (its callers never need stdin). `--agent`
// goes BEFORE the verb (defect 1 above).
const zettelIn = (args: string[], cwd: string, input: string) =>
  spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd, input, encoding: "utf8", env: isolatedEnv(cwd),
  });

// Reads a spawned child's combined stdout+stderr as a live string -- the same pattern every
// other e2e file in this directory hand-rolls per watcher spawn (see conversation.e2e.ts's
// `watcherOut`); named `collect` here because the brief's gate 5 snippet calls it that.
const collect = (child: ChildProcess): (() => string) => {
  let out = "";
  child.stdout?.on("data", (d) => { out += String(d); });
  child.stderr?.on("data", (d) => { out += String(d); });
  return () => out;
};

// ONE helper, used by every gate in this file. Poses a question as `cc/asker` through the CLI --
// a list-item marked kind=question, with two option list-items nested one hop under it -- and
// returns the session plus the handles. Seeded through the STRUCTURED door (`--blocks -`)
// because `append`'s markdown door flattens nesting past one level and the label field the
// structured door reads is `id`, never `label`.
const seedQuestionSession = async (): Promise<Session & {
  question: string; options: string[];
}> => {
  const s = await startQuestionSession();
  const appended = zettelIn(["--agent", "cc/asker", "append", "--blocks", "-", s.rec], s.home, JSON.stringify([
    { kind: "list", id: "L" },
    { kind: "list-item", id: "Q", parent: "L", text: "Ship it now, or wait?" },
    { kind: "list", id: "OPTS", parent: "Q" },
    { kind: "list-item", parent: "OPTS", text: "Ship now" },
    { kind: "list-item", parent: "OPTS", text: "Wait a week" },
  ]));
  expect(appended.status, appended.stderr || appended.stdout).toBe(0);
  const question = blockHandleFor(s.rec, s.home, "Ship it now");
  const markedKind = zettel(["mark", s.rec, question, "--set", "kind=question", "--agent", "cc/asker"], s.home);
  expect(markedKind.status, markedKind.stderr || markedKind.stdout).toBe(0);
  const options = [blockHandleFor(s.rec, s.home, "Ship now"), blockHandleFor(s.rec, s.home, "Wait a week")];
  const markedRec = zettel(["mark", s.rec, options[0]!, "--set", "recommended", "--agent", "cc/asker"], s.home);
  expect(markedRec.status, markedRec.stderr || markedRec.stdout).toBe(0);
  return Object.assign(s, { question, options });
};

// ---- GATE 5 -- THE WAKE FIRES, END TO END --------------------------------------------------
//
// Not a unit test of decideWake: a well-formed envelope is this gate's PREMISE, not its claim.
// The claim is that a real `zettel watch` process, started on the asker's own seat before the
// tap, receives a real mention minted by a real click in a real browser. The watcher must be
// started BEFORE `page.click`, or a mention that lands before the watch's own SSE connection is
// live would never be seen -- which is exactly the race this ordering exists to close.
test("a tap in the browser wakes a real watch on the asker's seat", async ({ page }) => {
  const s = await seedQuestionSession();
  const watcher = spawn("node", [
    "--import", TSX_LOADER, CLI_ENTRY,
    "--agent", "cc/asker", "watch", s.rec, "--server", s.origin, "--next",
  ], { cwd: s.home, env: isolatedEnv(s.home) });
  const said = collect(watcher);
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    // Sanity, by COUNT not mere presence: exactly one tap button per option, two options.
    await expect(page.locator("[data-z-option-tap]")).toHaveCount(2);
    // The watcher must actually be connected (claimed the seat) before the tap, or the mention
    // could land in the gap between spawn and SSE handshake.
    await expect.poll(async () => {
      const roster = (await (await fetch(`${s.butlerUrl}/roster`)).json()) as { agent: string }[];
      return roster.map((r) => r.agent).includes("cc/asker");
    }, { timeout: 10_000 }).toBe(true);

    await page.locator("[data-z-option-tap]").first().click();

    await expect.poll(() => said(), { timeout: 30_000 }).toMatch(/cc\/asker/);
  } finally {
    watcher.kill("SIGKILL");
    await s.stop();
  }
});

// ---- GATE 8 -- THE TAP IS A CONTROL, NOT TEXT ----------------------------------------------
//
// Two arms, meant to fail for DIFFERENT reasons -- see task-7-report.md for the full mutation
// transcript, including an honest finding: removing the tap branch's `e.preventDefault()`
// (mount.ts) did NOT redden this arm under any precondition tried (fresh load, a pixel-click
// prior caret, or a programmatically-set prior caret in the question's own words). The
// mechanism, empirically: a plain `<button>` click never touches document Selection in
// Chromium regardless of `preventDefault` -- Selection is set by mousedown's native
// hit-testing against EDITABLE content, which a button (doubly: contenteditable="false" AND
// a non-text control) is excluded from either way. The click branch's own post-write
// `writeSelection(before)` restore is what this arm is actually watching, and it behaves
// identically with or without that preventDefault call. Kept as a real regression net (a
// genuine caret escape, however it happened, would still be caught here) even though it could
// not be driven red by the ONE mutation task-7-brief.md prescribed.
test("tapping an option neither moves the caret into it nor changes its text", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    const options = page.locator('[data-z-option="true"]');
    // Cardinality, not presence: two options, and `.first()` below must be reaching a REAL
    // single option, not the first of an accidentally-doubled set.
    await expect(options).toHaveCount(2);
    const textBefore = await options.first().textContent();

    // A REAL prior caret, established in the QUESTION's own tracked words (never the decorative
    // "Asked by ..." span render.ts prepends, which is DOM-only content with no backing
    // document position -- a pixel click aimed at the question card's corner was found, by
    // hand, to land there unpredictably instead). Set programmatically so the position is
    // exact and reproducible: offset 2 into "Ship it now, or wait?", the question's real text.
    await page.locator("#editor").click();
    const established = await page.evaluate(() => {
      const li = document.querySelector("[data-z-question]");
      if (li === null) return false;
      const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        if (node.textContent?.includes("Ship it now")) {
          const sel = getSelection()!;
          sel.removeAllRanges();
          const r = document.createRange();
          r.setStart(node, 2);
          r.collapse(true);
          sel.addRange(r);
          return true;
        }
      }
      return false;
    });
    expect(established, "could not find the question's own text node to seed a real caret into").toBe(true);

    await page.locator("[data-z-option-tap]").first().click();

    expect(await options.first().textContent()).toBe(textBefore);
    expect(await page.evaluate(() => {
      const opt = document.querySelectorAll('[data-z-option="true"]')[0]!;
      const sel = getSelection();
      return sel !== null && opt.contains(sel.anchorNode);
    })).toBe(false);
  } finally { await s.stop(); }
});

// The arm that proves the first is a CONSTRAINT and not just read-only options.
//
// Targets options[1] (the SECOND option, "Wait a week"), not the first. Found by hand: the
// FIRST option in this fixture is marked `recommended`, and decorateQuestion (render.ts)
// prepends a decorative "Recommended" label span as that option's first child, ahead of the
// option's own words. A click near the recommended option's top-left corner lands inside that
// label, not the tracked words -- confirmed with `getSelection()` (anchorNode.textContent ===
// "Recommended"). Typing there DOES move a character in, but it never survives: the label's
// text is regenerated by the next reconcile/paint pass, exactly like any other DOM edit outside
// what the model tracks, so the option's rendered text reads unchanged afterward -- a plausible
// FALSE NEGATIVE for this arm, not a real failure of the tap contract. Confirmed empirically
// (own scratch fixture) that the identical click geometry against options[1], which carries no
// such label, lands the caret in the real words and the typed character survives. This label's
// own editability is a separate, real observation -- worth a look, out of scope for gate 8,
// which is about the TAP BUTTON's preventDefault, not the recommended label's contenteditable
// boundary.
test("an option's words are still editable", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    const option = page.locator('[data-z-option="true"]').nth(1);
    await expect(option).toBeVisible();
    // Click the WORDS, not the button, and NOT through harness.ts's `typeInto` -- that helper
    // unconditionally clicks `#editor` itself before typing (`typeInto`'s own body), which would
    // discard this click's placement and land the caret wherever `#editor`'s bounding-box center
    // happens to be instead of inside the option. Clicking near the option's own top-left keeps
    // the point off the tap button (appended as the LAST child, after the words).
    const box = await option.boundingBox();
    expect(box, "the option has no box to click into").not.toBeNull();
    await page.mouse.click(box!.x + 4, box!.y + 4);
    await page.keyboard.type("X", { delay: 30 });
    await expect(option).toContainText("X");
  } finally { await s.stop(); }
});

// ---- RECONCILE SURVIVAL -----------------------------------------------------------------
//
// The global constraint from task-7-brief.md: every gate that renders a card into #editor must
// carry at least one reconcile pass, because Task 5 shipped seven green tests over a card that
// the FIRST keystroke destroyed -- none of them reconciled. This is the browser half of that
// proof: a real peer edit, unrelated to the card, forces a real reconcile pass through the
// page's live-sync pipeline (applyExternal), and the card must come out the other side whole.
test("the card survives a reconcile pass triggered by an edit elsewhere in the document", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    await expect(page.locator("[data-z-option-tap]")).toHaveCount(2);

    // A REAL edit, from a REAL peer (`cc/asker`, not this page's own seat), unrelated to the
    // card -- an ordinary paragraph appended at the document's end.
    const appended = zettel(
      ["--agent", "cc/asker", "append", s.rec, "an unrelated paragraph, appended to force a reconcile"],
      s.home,
    );
    expect(appended.status, appended.stderr || appended.stdout).toBe(0);
    await expect.poll(() => page.locator("#editor").textContent(), { timeout: 10_000 })
      .toContain("an unrelated paragraph, appended to force a reconcile");

    // THE CARD IS STILL WHOLE, by count and by content: both tap buttons, the asker's hand, and
    // the recommended option still rendered first.
    await expect(page.locator("[data-z-option-tap]")).toHaveCount(2);
    await expect(page.locator("[data-z-question-asked]")).toHaveCount(1);
    await expect(page.locator('[data-z-option="true"]')).toHaveCount(2);
    const firstOptionText = await page.locator('[data-z-option="true"]').first().textContent();
    expect(firstOptionText).toContain("Ship now");
  } finally { await s.stop(); }
});
