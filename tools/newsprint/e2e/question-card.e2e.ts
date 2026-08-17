import { expect, test } from "@playwright/test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import {
  CLI_ENTRY, TSX_LOADER,
  startSession, txnNames, waitUntilReady, zettel,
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
  // options[1] ("Wait a week"), NOT options[0] -- fix round 1 (Finding 3). options[0] is already
  // FIRST in record order, so marking IT recommended makes render.ts's "recommendation renders
  // first" reorder a no-op: the reconcile-survival gate's `firstOptionText` assertion would pass
  // whether that reorder ran, survived a reconcile, or was never written at all. Marking the
  // SECOND record option recommended instead makes "renders first" an actual claim -- the DOM
  // order must diverge from record order for the assertion to mean anything.
  const markedRec = zettel(["mark", s.rec, options[1]!, "--set", "recommended", "--agent", "cc/asker"], s.home);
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
//
// FIX ROUND 1 (Finding 1, CRITICAL): the original assertion, `toMatch(/cc\/asker/)`, is
// satisfied by the watcher's OWN STARTUP BANNER --
// `"zettel watch: watching .../txns as cc/asker (N txns already present, none will be
// answered)"` -- which names cc/asker without any wake at all. Probed by hand with no tap
// performed: the banner alone matches, `true`. Confirmed the gate was structurally blind to
// this by deleting `handleOptionTap`'s dispatch in a scratch mutation of mount.ts -- the tap
// then mints nothing, and the OLD assertion still passed.
//
// FIX ROUND 1 AMENDMENT: `toMatch(/wake for cc\/asker/)` closes THAT hole but is still not the
// strongest available assertion, because `cc/asker` is a seat name the SETUP chose -- a future
// log-format tweak that echoed the seat in some other startup line could quietly reopen the
// same shape of gap. The rule that actually generalizes: match evidence only the BEHAVIOUR can
// mint, never evidence the setup can produce. A transaction's FILENAME carries a counter range
// allocated by the tap, AT TAP TIME (`tools/zettel-cli/src/index.ts`'s `printWake`: `wake for
// ${self}: ${wake.file} from ${wake.from}...`) -- the setup cannot know that counter before the
// tap runs, so a wake line naming a file that was already present before the tap is not
// evidence of anything the tap did. `txnNames(s.rec)`, snapshotted before the tap, is what makes
// "already present" checkable.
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
    // Not the banner: the banner is already on the page by now, so this pins that whatever
    // matches below arrives AFTER it, not that the banner itself is the eventual match.
    expect(said(), "the watcher must not have a wake queued before the tap even happens").not.toMatch(/wake for cc\/asker/);

    // THE PRE-TAP SNAPSHOT -- every filename the record holds before anything the tap could
    // mint exists. Read straight off disk, independent of anything the watcher itself reports.
    const beforeTxns = new Set(txnNames(s.rec));

    await page.locator("[data-z-option-tap]").first().click();

    await expect.poll(() => said(), { timeout: 30_000 }).toMatch(/wake for cc\/asker: \S+ from \S+ thread=\S+/);
    const wakeLine = /wake for cc\/asker: (\S+) from (\S+) thread=(\S+)/.exec(said());
    expect(wakeLine, `no wake line with file/from/thread in:\n${said()}`).not.toBeNull();
    const [, file, from, thread] = wakeLine!;
    // FIX ROUND 2: `expect(thread).toBeTruthy()` used to sit here. `\S+` cannot match empty, so
    // that asserted a property of the REGEX, never of the wake -- it would pass on any string the
    // pattern accepted at all. Made real instead: cross-check the thread handle the wake reports
    // against the record itself, independent of the watcher's own stdout -- a fabricated or
    // stale-looking handle would fail this even if it were non-empty.
    const commentsRead = zettel(["read", s.rec, "--comments"], s.home);
    expect(commentsRead.status, commentsRead.stderr || commentsRead.stdout).toBe(0);
    expect(commentsRead.stdout, `the wake's thread ${thread} does not resolve to a real thread in the record`)
      .toContain(`thread=${thread}`);
    // THE INJECTION-PROOF CHECK: the file the wake names must be NEW -- absent from the
    // pre-tap snapshot, and present in the record now. A banner, a stale txn, or any other line
    // the setup could have produced on its own cannot satisfy this: none of them name a file
    // that (a) exists on disk today and (b) did not exist a moment ago.
    expect(beforeTxns.has(file!), `the wake's file ${file} was already present before the tap`).toBe(false);
    expect(txnNames(s.rec), `${file} never actually landed in the record`).toContain(file);
    // And it is minted by the seat that clicked (this page's own session seat), not by cc/asker
    // itself -- the wake is a SUMMONS from the tapper to the asker, never the asker's own echo.
    expect(from).toBe(s.seat);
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
// not be driven red by the ONE mutation task-7-brief.md prescribed. FIX ROUND 1, Finding 2:
// that investigation turned out to be the reason the call was findable as DEAD CODE --
// `render.ts`'s tap button is `type="button"`, which has no activation behavior for
// `preventDefault` to cancel in the first place -- so `mount.ts` no longer calls it at all.
// This test's own behavior is unchanged by that deletion, which is itself confirmation: the
// call was never what protected the caret.
test("tapping an option neither moves the caret into it nor changes its text", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    const options = page.locator('[data-z-option="true"]');
    // Cardinality, not presence: two options, and `.first()` below must be reaching a REAL
    // single option, not the first of an accidentally-doubled set.
    await expect(options).toHaveCount(2);

    // RECONCILE, per the global constraint (fix round 1, Finding 5) -- gate 5 and the
    // editability arm each reconcile incidentally (a write of their own forces a repaint); this
    // arm did not, so it was only ever proving the tap's caret behavior against a card fresh
    // from its own initial render, never against one that survived a reconcile pass first. A
    // real peer edit, unrelated to the card, forces exactly that pass before the tap runs.
    const reconciled = zettel(
      ["--agent", "cc/asker", "append", s.rec, "an unrelated paragraph, appended to force a reconcile"],
      s.home,
    );
    expect(reconciled.status, reconciled.stderr || reconciled.stdout).toBe(0);
    await expect.poll(() => page.locator("#editor").textContent(), { timeout: 10_000 })
      .toContain("an unrelated paragraph, appended to force a reconcile");
    await expect(options).toHaveCount(2); // the card is still whole after the reconcile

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
    // FIX ROUND 2 (Medium): `opt.contains(sel.anchorNode)` alone is satisfied by TOTAL CARET
    // LOSS -- `Node.contains(null)` is `false`, so a selection that has been destroyed entirely
    // (no ranges, null anchor) passes the exact same as a caret correctly restored elsewhere.
    // Verified by mutation: swapping `handleOptionTap`'s restore (mount.ts) for
    // `getSelection().removeAllRanges()` left this arm green. Mirrors the jsdom sibling
    // (tools/newsprint/web/question-tap.test.ts's "rangeCount > 0" / "anchorNode not null" /
    // "root.contains(anchorNode)" trio) rather than just the one check that happens to be
    // false-shaped for "not in the option".
    const selection = await page.evaluate(() => {
      const sel = getSelection();
      const opt = document.querySelectorAll('[data-z-option="true"]')[0]!;
      const editor = document.getElementById("editor");
      return {
        rangeCount: sel?.rangeCount ?? 0,
        anchorIsNull: (sel?.anchorNode ?? null) === null,
        anchorInEditor: editor !== null && sel !== null && editor.contains(sel.anchorNode),
        anchorInOption: sel !== null && opt.contains(sel.anchorNode),
      };
    });
    expect(selection.rangeCount, "the selection must still have a live range, not have been dropped entirely").toBeGreaterThan(0);
    expect(selection.anchorIsNull, "the caret must still resolve to a live node").toBe(false);
    expect(selection.anchorInEditor, "the caret must still be inside the editor").toBe(true);
    expect(selection.anchorInOption, "the caret must not be inside the tapped option").toBe(false);
  } finally { await s.stop(); }
});

// The arm that proves the first is a CONSTRAINT and not just read-only options.
//
// Targets options[0] in DOM order (`.first()`) -- which, since `seedQuestionSession` marks
// options[1] recommended, is the RECOMMENDED option after render.ts's reorder. Fix round 1
// (Finding 4) closed the actual defect this test used to be steered around: the "Recommended"
// label render.ts prepends now carries `contenteditable="false"`, same as the tap button beside
// it, so a click landing on the label snaps to the nearest EDITABLE boundary (standard
// contenteditable semantics for a non-editable island) instead of accepting an edit that would
// only be reverted by the next reconcile. That made the earlier `.nth(1)`-plus-14-line-comment
// workaround unnecessary; the plain selector now exercises the harder case (the option WITH the
// decorative label) rather than steering around it.
test("an option's words are still editable", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    const option = page.locator('[data-z-option="true"]').first();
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
    // the recommended option still rendered first -- "Wait a week" (options[1]), the record's
    // SECOND option, marked recommended precisely so this is a real claim: it renders first only
    // if render.ts's reorder both ran AND survived the reconcile pass just forced above (fix
    // round 1, Finding 3 -- options[0] is already first in record order, so recommending IT
    // would make this assertion pass whether the reorder code ran at all).
    await expect(page.locator("[data-z-option-tap]")).toHaveCount(2);
    await expect(page.locator("[data-z-question-asked]")).toHaveCount(1);
    await expect(page.locator('[data-z-option="true"]')).toHaveCount(2);
    const firstOption = page.locator('[data-z-option="true"]').first();
    await expect(firstOption).toContainText("Wait a week");
    // The recommended label itself survives too, not merely the text ordering around it.
    await expect(firstOption).toHaveAttribute("data-z-recommended", "true");
    await expect(firstOption.locator("[data-z-option-recommended-label]")).toHaveText("Recommended");
  } finally { await s.stop(); }
});
