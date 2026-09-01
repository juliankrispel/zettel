import { expect, test, type Page } from "@playwright/test";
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
  // Mark the SECOND record option so the browser gate can prove recommendation is labeled while
  // the author's order remains unchanged.
  const markedRec = zettel(["mark", s.rec, options[1]!, "--set", "recommended", "--agent", "cc/asker"], s.home);
  expect(markedRec.status, markedRec.stderr || markedRec.stdout).toBe(0);
  return Object.assign(s, { question, options });
};

test("a question can be authored, configured, undone, and answered through the shared menu", async ({ page }) => {
  const s = await startQuestionSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    const editor = page.locator("#editor");
    await editor.focus();
    await page.keyboard.press("/");
    await expect(page.getByLabel("Search blocks")).toBeFocused();
    await page.keyboard.type("question");
    await page.keyboard.press("Enter");

    const card = editor.locator('[data-z-question]');
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("data-z-question", "open");
    await expect(card.locator('[data-z-option-tap="true"]')).toHaveText(["Choose", "Choose"]);
    await page.keyboard.type("Where should we eat?", { delay: 20 });
    await expect(card).toContainText("Where should we eat?");
    await expect(card).not.toContainText("What should we decide?");

    const second = card.locator('[data-z-option="true"]').nth(1);
    const box = await second.boundingBox();
    if (box === null) throw new Error("second question option has no box");
    await page.mouse.click(box.x + 20, box.y + box.height / 2);
    const tools = page.getByRole("toolbar", { name: "Edit question" });
    await expect(tools).toBeVisible();
    await tools.getByLabel("Recommend selected option").click();
    await expect(second).toHaveAttribute("data-z-recommended", "true");

    await tools.getByLabel("Add option").click();
    await expect(card.locator('[data-z-option="true"]')).toHaveCount(3);
    const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";
    const redo = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z";
    await page.keyboard.press(undo);
    await expect(card.locator('[data-z-option="true"]')).toHaveCount(2);
    // The browser's paired historyUndo signal can arrive in a later task; let the editor's
    // dedupe window close before issuing a distinct redo gesture.
    await page.waitForTimeout(25);
    await page.keyboard.press(redo);
    await expect(card.locator('[data-z-option="true"]')).toHaveCount(3);

    const beforeOther = txnNames(s.rec).length;
    await card.getByRole("button", { name: "Give another answer" }).click();
    const other = card.getByRole("textbox", { name: "Other answer" });
    await expect(other).toBeFocused();
    await expect(card.getByRole("button", { name: "Add & choose" })).toBeVisible();
    expect(txnNames(s.rec)).toHaveLength(beforeOther); // opening a form is not a write
    await other.type("Somewhere / outdoors");
    await expect(page.getByLabel("Search blocks")).toHaveCount(0);
    await other.press("Enter");
    await expect.poll(() => txnNames(s.rec).length).toBeGreaterThan(beforeOther);
    await expect(other).toHaveCount(0);
    await expect(page.locator(".composer-input")).not.toBeFocused();
    await expect(card).toHaveAttribute("data-z-question", "decided");
    await expect(card.locator('[data-z-option="true"]')).toHaveCount(4);
    const custom = card.locator('[data-z-option="true"]').last();
    await expect(custom).toContainText("Somewhere / outdoors");
    await expect(custom).toHaveAttribute("data-z-chosen", "true");

    await page.reload();
    await waitUntilReady(page);
    const restored = editor.locator('[data-z-question="decided"]');
    await expect(restored.locator('[data-z-option="true"]').last()).toContainText("Somewhere / outdoors");
    await expect(restored.locator('[data-z-chosen="true"]')).toHaveCount(1);
  } finally { await s.stop(); }
});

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
test("a tap while condensed wakes a real watch on the asker's seat", async ({ page }) => {
  const s = await seedQuestionSession();
  const watcher = spawn("node", [
    "--import", TSX_LOADER, CLI_ENTRY,
    "--agent", "cc/asker", "watch", s.rec, "--server", s.origin, "--next",
  ], { cwd: s.home, env: isolatedEnv(s.home) });
  const said = collect(watcher);
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    await page.locator("#document-fold-toggle").click();
    await expect(page.locator("#document-fold-toggle")).toHaveAttribute("aria-pressed", "true");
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

    const optionWords = () => options.first().evaluate((option) =>
      [...option.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent ?? "").join(""));
    const textBefore = await optionWords();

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

    expect(await optionWords()).toBe(textBefore);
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
// Targets the recommended option directly. Fix round 1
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
    const option = page.locator('[data-z-option="true"][data-z-recommended="true"]');
    await expect(option).toBeVisible();
    // Click the WORDS, not the button, and NOT through harness.ts's `typeInto` -- that helper
    // unconditionally clicks `#editor` itself before typing (`typeInto`'s own body), which would
    // discard this click's placement and land the caret wherever `#editor`'s bounding-box center
    // happens to be instead of inside the option. Clicking near the option's own top-left keeps
    // the point off the tap button (appended as the LAST child, after the words).
    const wordPoint = await option.evaluate((element) => {
      const node = [...element.childNodes].find((candidate) =>
        candidate.nodeType === Node.TEXT_NODE && candidate.textContent?.includes("Wait a week"));
      if (node === undefined) return null;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    expect(wordPoint, "the option's editable words have no hit target").not.toBeNull();
    await page.mouse.click(wordPoint!.x, wordPoint!.y);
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
    // the authored option order and recommendation label both survive.
    await expect(page.locator("[data-z-option-tap]")).toHaveCount(2);
    await expect(page.locator("[data-z-question-asked]")).toHaveCount(1);
    await expect(page.locator('[data-z-option="true"]')).toHaveCount(2);
    const options = page.locator('[data-z-option="true"]');
    await expect(options.first()).toContainText("Ship now");
    const recommended = options.nth(1);
    await expect(recommended).toContainText("Wait a week");
    // The recommended label itself survives too, not merely the text ordering around it.
    await expect(recommended).toHaveAttribute("data-z-recommended", "true");
    await expect(recommended.locator("[data-z-option-recommended-label]")).toHaveText("Recommended");
  } finally { await s.stop(); }
});

// ---- TASK 8 -- THE CLI/BROWSER DIFFERENTIAL (gates 6, 3, 7) --------------------------------
//
// All three gates below are one claim, from three angles: the card is a READING of the record,
// never a second truth. Gate 6 diffs the card against `read --marks` in both directions (a
// state the CLI produced, and a state the tap produced). Gate 3 pins that the card's
// attribution comes from the winning `chosen` mark's own author, never from the page's session
// seat. Gate 7 pins that opening the page and rendering the card writes nothing at all.
//
// Fixture note, same discipline as Task 7's header: checked against the real CLI and the real
// DOM before being trusted, not copied from the brief as given. Two defects turned up in the
// brief's own snippet:
//
//   1. `render.ts`'s `data-z` attribute (`zid(id)`, "<agent>:<counter>") and `read --marks`'s
//      block handle (`serializePositionId(id)`, "<counter>.<base64url(agent)>") are TWO
//      DIFFERENT ENCODINGS of the same PositionId -- the brief's `cardState`/`cliState`
//      compared `data-z` against a CLI handle directly, which can never match regardless of
//      whether the card and the CLI agree about anything. `render.ts`'s `setBlockIdentity`
//      also stamps the block's DOM `id` with `serializePositionId(id)` itself -- the SAME
//      function `read --marks` uses for every handle it prints -- so reading `id` (never
//      `data-z`) is what makes the comparison a comparison of one identity, not two spellings
//      of it that need a conversion function in between.
//   2. The brief's `cliState` compared a parsed mark value to the STRING `"true"` (`... ===
//      "true"`), but `chosen`'s value is JSON `true` -- a boolean -- both in the record (Task
//      6's `c.rule` mints it that way) and in `read --marks`'s own printed line (`chosen =
//      true`, no quotes, block-marks.ts's `renderBlockMarks`). A boolean can never equal that
//      string, so the brief's comparison could never find the ruled option in EITHER
//      direction. `markValue` below parses each state line's JSON value for real, so the
//      comparison is against the same type the record actually holds.
//
// Both are fixed in the helpers below; nothing about the DOM contract or the CLI's own output
// needed to change.

// One more reconcile helper, shared by the three gates below that need it -- the identical peer
// edit the RECONCILE SURVIVAL test above already uses, factored here because three more call
// sites want it. Global constraint (task-7-brief.md, carried into this file): a gate that only
// ever checks a card fresh from its own initial mount never proves it survives what Task 5's
// original seven green tests never reconciled through. Returns the reconcile edit's own minted
// txn filename -- gate 7 needs it to name exactly what SHOULD be the only new file.
const RECONCILE_TEXT = "an unrelated paragraph, appended to force a reconcile";
const forceReconcile = async (page: Page, s: Session): Promise<string> => {
  const appended = zettel(["--agent", "cc/asker", "append", s.rec, RECONCILE_TEXT], s.home);
  expect(appended.status, appended.stderr || appended.stdout).toBe(0);
  const minted = /txn=(\S+)/.exec(appended.stdout);
  expect(minted, `no txn= receipt in:\n${appended.stdout}`).not.toBeNull();
  await expect.poll(() => page.locator("#editor").textContent(), { timeout: 10_000 }).toContain(RECONCILE_TEXT);
  return minted![1]!;
};

// The read half of `--block --marks`, parsed off the command's own printed TEXT -- the bytes a
// human or a script actually reads -- not the internal `BlockMarksReading` object one layer
// behind it (tools/zettel-cli/src/block-marks.ts's own shape). Line form, from that file's
// `renderBlockMarks`: "  <type> = <json value>  mark=<handle>[  (shadowed)]" under a "state:"
// header.
interface ParsedStateMark { readonly value: unknown; readonly mark: string; readonly effective: boolean }

const parseStateMarks = (marksOutput: string): Map<string, ParsedStateMark[]> => {
  const out = new Map<string, ParsedStateMark[]>();
  const re = /^ {2}(\S+) = (.+?) {2}mark=(\S+?)( {2}\(shadowed\))?$/gm;
  for (const m of marksOutput.matchAll(re)) {
    const [, type, rawValue, mark, shadowed] = m;
    const list = out.get(type!) ?? [];
    list.push({ value: JSON.parse(rawValue!) as unknown, mark: mark!, effective: shadowed === undefined });
    out.set(type!, list);
  }
  return out;
};

// The EFFECTIVE claim's value for `key` -- the one a reader (the card included) actually folds,
// never a shadowed also-ran. Typed `unknown` on purpose: `status` is a string and `chosen` is a
// boolean, and a caller that compares against the wrong JS type -- as the brief's own snippet
// did (defect 2, above) -- gets a type error rather than a silently-false comparison.
const markValue = (marksOutput: string, key: string): unknown =>
  parseStateMarks(marksOutput).get(key)?.find((m) => m.effective)?.value;

// The SEAT holding the effective claim, decoded from the mark's OWN handle
// ("<counter>.<base64url(agent)>", packages/model/src/ids.ts's serializePositionId) -- never
// from anything the test's own setup chose. This is gate 3's whole claim made mechanical: the
// mark names its author, and nothing else here does.
const markSeat = (marksOutput: string, key: string): string | undefined => {
  const mark = parseStateMarks(marksOutput).get(key)?.find((m) => m.effective)?.mark;
  if (mark === undefined) return undefined;
  const dot = mark.indexOf(".");
  return dot < 0 ? undefined : Buffer.from(mark.slice(dot + 1), "base64url").toString("utf8");
};

const marksFor = (s: Session, handle: string): string => {
  const r = zettel(["read", s.rec, "--block", handle, "--marks"], s.home);
  expect(r.status, r.stderr || r.stdout).toBe(0);
  return r.stdout;
};

// What the CLI says about a question, as one comparable value -- both arms of gate 6 read this.
// `chosenHandle` is left in the CLI's own handle spelling, which is ALSO what `cardState` below
// reads off the DOM `id` attribute (see defect 1, above) -- so the two surfaces are compared as
// the exact same string, not two encodings of one identity.
const cliState = (s: Session, question: string, options: readonly string[]) => {
  const chosenHandle = options.find((o) => markValue(marksFor(s, o), "chosen") === true);
  return {
    status: markValue(marksFor(s, question), "status") === "decided" ? "decided" : "open",
    chosenHandle,
    ruledBy: chosenHandle === undefined ? undefined : markSeat(marksFor(s, chosenHandle), "chosen"),
  };
};

// The same three facts as the CARD states them. `id`, never `data-z` (defect 1, above): `id` is
// what `setBlockIdentity` stamps with `serializePositionId` itself -- the identical function
// `read --marks` uses for every handle it prints. Cardinality asserted, not assumed: the record
// may in principle carry more than one live `chosen` claim across siblings (a concurrent
// ruling), and `render.ts`'s own `resolveAmongSiblings` fold is what collapses that to exactly
// one decorated option -- this checks that collapse happened rather than trusting it did.
const cardState = async (page: Page) => {
  const chosen = page.locator('[data-z-chosen="true"]');
  await expect(chosen, "exactly one option is marked chosen once the question is decided").toHaveCount(1);
  return {
    status: await page.locator("[data-z-question]").getAttribute("data-z-question"),
    chosenHandle: await chosen.getAttribute("id"),
    ruledBy: (await page.locator("[data-z-question-ruled]").textContent())?.trim(),
  };
};

// ---- GATE 6 -- CLI PARITY, DIFFERENTIAL --------------------------------------------------
//
// Both directions: a state the CLI produced, and a state the tap produced. This is what stops
// the browser and the CLI developing two opinions about what was decided -- render.ts's card
// decoration and block-marks.ts's reading both fold `attributesAt`/`resolveAmongSiblings` the
// same way, and this is the gate that would notice if a future edit made only one of them do
// so.
test("the card shows exactly what read --marks reports -- CLI-produced state", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    // Rules the NON-recommended option, options[0]. Ruling the recommended one
    // would make chosen == recommended == first-in-DOM everywhere below, confounding "the card
    // read the winning `chosen` mark" with "the card decorated the recommended option" -- a
    // CONFOUNDED FIXTURE (fix round 1, HIGH): proved by mutating render.ts to decorate the
    // recommended element instead of the resolved winner and finding this gate stayed green
    // against the old fixture. See task-8-report.md's fix-round-1 section for the mutation and
    // the re-proof against this one.
    const ruled = zettel(["rule", s.rec, s.options[0]!, "--agent", "cc/other"], s.home);
    expect(ruled.status, ruled.stderr || ruled.stdout).toBe(0);

    await page.goto(s.url);
    await waitUntilReady(page);
    await expect(page.locator("[data-z-question]")).toHaveAttribute("data-z-question", "decided");

    // RECONCILE (global constraint) -- the parity check below runs against a card that has
    // survived a real reconcile pass, not merely its own initial mount.
    await forceReconcile(page, s);

    const card = await cardState(page);
    const cli = cliState(s, s.question, s.options);
    // Both-undefined would satisfy `toBe` trivially; make that impossible by construction.
    expect(cli.chosenHandle).toBeDefined();
    expect(card.status).toBe(cli.status);
    expect(card.chosenHandle).toBe(cli.chosenHandle);
    expect(card.ruledBy).toContain(cli.ruledBy);
  } finally { await s.stop(); }
});

test("the card shows exactly what read --marks reports -- tap-produced state", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    await page.goto(s.url);
    await waitUntilReady(page);
    await expect(page.locator("[data-z-option-tap]")).toHaveCount(2);

    // Tap the first, non-recommended record option; authored order is preserved in the DOM.
    await page.locator("[data-z-option-tap]").first().click();
    // The DOM can show "decided" the instant the local write applies; `zettel read` reads the
    // record on DISK, so wait for the write to actually land there before comparing surfaces --
    // otherwise this could read a stale, pre-write CLI state and pass by accident.
    await expect(page.locator("[data-z-question]")).toHaveAttribute("data-z-question", "decided");
    await expect.poll(() => markValue(marksFor(s, s.question), "status"), { timeout: 10_000 }).toBe("decided");

    // RECONCILE (global constraint) -- the tap's own write is a LOCALLY-originated commit, not
    // a peer edit arriving through `applyExternal` like the other three gates' `forceReconcile`
    // (fix round 1, minor): a real peer edit here proves the comparison below survives an actual
    // reconcile pass, not merely the tap's own optimistic repaint.
    await forceReconcile(page, s);

    const card = await cardState(page);
    const cli = cliState(s, s.question, s.options);
    expect(cli.chosenHandle).toBeDefined();
    expect(card.chosenHandle).toBe(cli.chosenHandle);
    expect(card.ruledBy).toContain(cli.ruledBy);
  } finally { await s.stop(); }
});

// ---- GATE 3 -- ATTRIBUTION COMES FROM THE RECORD -------------------------------------------
//
// Not from session state. The ruling seat (`cc/other`) and the seat at the keyboard (`s.seat`,
// the page's own `?as=`) MUST DIFFER, or this gate cannot tell "read from the mark" apart from
// "read from the page's own seat" and proves nothing -- asserted as the fixture's own premise
// below, not merely assumed.
test("the card names the choosing hand from the mark, not the seat at the keyboard", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    // The POSITIVE form (fix round 1, minor): `not.toBe("cc/other")` is a negation `undefined`
    // would also satisfy. `"julian-krispel"` is harness.ts's own private `SEAT` constant, spelled
    // here rather than imported -- harness.ts deliberately does not export it ("exactly one name
    // for it"), and every "agent"-birth session (`seedQuestionSession`'s own `startSession`
    // call) resolves to exactly this literal.
    expect(s.seat).toBe("julian-krispel");
    const ruled = zettel(["rule", s.rec, s.options[0]!, "--agent", "cc/other"], s.home);
    expect(ruled.status, ruled.stderr || ruled.stdout).toBe(0);

    await page.goto(s.url); // opened AS s.seat -- harness.ts's `?as=${seat}`
    await waitUntilReady(page);
    await expect(page.locator("[data-z-question]")).toHaveAttribute("data-z-question", "decided");

    await forceReconcile(page, s); // global constraint -- see gate 6's CLI-produced arm

    const ruledText = await page.locator("[data-z-question-ruled]").textContent();
    expect(ruledText).toContain("cc/other");
    expect(ruledText).not.toContain(s.seat);
  } finally { await s.stop(); }
});

// ---- GATE 7 -- READING NEVER WRITES ---------------------------------------------------------
test("rendering cards over a record leaves txns byte-identical", async ({ page }) => {
  const s = await seedQuestionSession();
  try {
    const initial = txnNames(s.rec);

    await page.goto(s.url);
    await waitUntilReady(page);
    await expect(page.locator("[data-z-question]")).toBeVisible();
    expect(txnNames(s.rec)).toEqual(initial);

    // The stronger form of this same claim: a real peer edit forces a reconcile pass through
    // the card (global constraint), and mere rendering must add nothing even THEN -- not only
    // at the card's first paint. `forceReconcile`'s own write is the one legitimate new file;
    // set equality (not just a count) is what stops a card-triggered write from hiding behind
    // it by coincidence of count.
    const mintedFile = await forceReconcile(page, s);
    await expect(page.locator("[data-z-question]")).toBeVisible();

    expect(txnNames(s.rec)).toEqual([...initial, mintedFile].sort());
  } finally { await s.stop(); }
});
