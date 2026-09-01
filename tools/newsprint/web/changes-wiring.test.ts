// @vitest-environment jsdom
// tools/newsprint/web/changes-wiring.test.ts
//
// The seam between the record's acts and the two surfaces that read them: the lane's lit set
// and the pane's ledger. `main.ts` cannot be imported by a test (fetch/EventSource/
// location.search all run at its module top level), so the wiring's decision -- what is lit,
// what is unseen, what the scope narrows -- is extracted into `changesView` and gated here.
// What is left in `main.ts` is plumbing; what is testable is the rule.
import { test, expect, describe } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildChangeActs, changesView, createChangesLedger, createChangesView, groupActs, type ChangeAct, type ChangesSource, type TxnFileRef } from "./changes.ts";
import { doc, marker, text, tx, spliceAt, type Doc } from "@zettel/model";

const pid = (agent: string, counter: number) => ({ agent, counter });
import { renderChangesPane, type ChangesPaneState } from "./changes-pane.tsx";
import { PANE_CHROME_HOST_ID, renderPaneChrome } from "./pane-chrome.tsx";
import { CLOSED, openRoot } from "./pane-stack.tsx";

const act = (file: string, handles: readonly string[], key = handles[0] ?? "k"): ChangeAct => ({
  file,
  seat: "julian",
  agentShaped: false,
  kind: "revision",
  logIndex: 0,
  blocks: handles.map((handle, i) => ({ key: `${key}:${i}`, handle, text: `text of ${handle}` })),
});

describe("one ledger, two consumers", () => {
  // GATE 1. The lane's lit set and the pane's unread rows are BOTH derived from the same
  // `readFiles`. Two watermarks would drift, and each would then lie about the other.
  test("a file in the read set lights nothing and reads as seen", () => {
    const acts = [act("a.json", ["H1"])];
    expect(changesView(acts, new Set(["a.json"]), null).lit.size).toBe(0);
    expect(changesView(acts, new Set(["a.json"]), null).unseen).toBe(false);
  });

  test("a file absent from the read set lights its blocks and reads as unseen", () => {
    const view = changesView([act("a.json", ["H1"])], new Set(), null);
    expect([...view.lit]).toEqual(["H1:0"]);
    expect(view.unseen).toBe(true);
  });

  // GATE 2. `markOwnArrivalRead` puts your own file in the read set the moment the butler
  // echoes it, so it is never unread -- and it is still in the history.
  test("your own act is in the ledger and lights nothing", () => {
    const view = changesView([act("mine.json", ["H1"])], new Set(["mine.json"]), null);
    expect(view.acts.map((a) => a.file)).toEqual(["mine.json"]);
    expect(view.lit.size).toBe(0);
  });

  // The lit state is PANE-SCOPED by default: a heavily worked record would otherwise open as a
  // column of amber, which is noise rather than information.
  test("scoping the pane narrows both the ledger and the lit set to that block", () => {
    const acts = [act("a.json", ["H1"]), act("b.json", ["H2"], "kb")];
    const view = changesView(acts, new Set(), "H1");

    expect(view.acts.map((a) => a.file)).toEqual(["a.json"]);
    expect([...view.lit]).toEqual(["H1:0"]);
  });

  // Unseen is about the RECORD, not the current scope: a dot that goes dark because you
  // happened to scope to a quiet block is a dot that lies.
  test("the masthead dot ignores the scope and answers about the whole record", () => {
    const acts = [act("a.json", ["H1"]), act("b.json", ["H2"], "kb")];
    expect(changesView(acts, new Set(["a.json"]), "H1").unseen).toBe(true);
  });
});

const read = (f: string) => readFileSync(resolve(process.cwd(), "tools/newsprint/web", f), "utf8");

/**
 * Source with its comments removed.
 *
 * The gate below is about what the CODE can reach, and prose is not reachable. Matching raw
 * source instead would red on a file that merely explains, in a comment, which module owns
 * acknowledgement -- and every file in this feature does explain exactly that, on purpose. A
 * gate that forbids naming the rule it enforces trains people to stop writing the rule down.
 *
 * (Deliberately crude: it also blanks a `//` inside a string literal. There is no URL or regex
 * in either file this can reach, and being slightly over-eager only removes text from the
 * haystack -- it can never invent a match that was not there.)
 */
const codeOf = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// GATE 3. The pane's excerpt is not the block. Acknowledgement happens in exactly one place --
// `visibleReadTracker`, after the real block has stayed readable in the viewport. This is a
// STRUCTURAL gate because the property is structural: the ledger writer must not be reachable
// from the pane's render path at all.
test("neither the changes pane nor its model can reach the read ledger", () => {
  for (const f of ["changes.ts", "changes-pane.tsx", "pane-buttons.tsx"]) {
    const code = codeOf(read(f));
    expect(code, `${f} must not import the ledger`).not.toMatch(/attention-persistence|attention-read/);
    expect(code, `${f} must not acknowledge anything`).not.toMatch(/markRead|markAttentionRead|markOwnArrivalRead/);
  }
});

// The other half: acknowledgement still requires the block itself. Rendering an act whose block
// is off-screen must not acknowledge it -- and it cannot, because the only path runs through the
// visibility dwell.
test("the visible-read tracker is the sole caller of the ledger's markRead in this surface", () => {
  const main = codeOf(read("main.ts"));

  // TWO call sites, both outside any pane render, and THE COUNT IS THE GATE -- a third must be
  // a deliberate act that edits this number:
  //   1. the visible-read tracker's `onRead`, after the block survived the viewport dwell,
  //   2. the bell's explicit "Mark mentions read", which is a reader saying so in words.
  expect([...main.matchAll(/markAttentionRead\(/g)].length).toBe(2);

  // The third and last REFERENCE is a handoff, not a call: `markOwnArrivalRead` receives the
  // writer as an argument and applies it to the reader's own echo. Counted separately because
  // it is a different shape, and pinned so that turning it into a fourth call site is visible.
  expect([...main.matchAll(/markAttentionRead\b/g)].length).toBe(4); // + the definition + that handoff
  expect(main).toMatch(/markOwnArrivalRead\([^)]*markAttentionRead\)/);

  // And none of them is inside the Changes surface's own wiring. The whole block, from the
  // ledger builder to the lane click that scopes it, is read-only with respect to the ledger:
  // painting, opening, scoping, selecting and closing the pane all leave `readFiles` alone.
  const wiring = /const changesActs = [\s\S]*?openChanges\(block\.id/.exec(main)?.[0] ?? "";
  expect(wiring, "the changes wiring block must be findable in main.ts").not.toBe("");
  expect(wiring).toMatch(/const paintChanges/); // the block really does span the pane's render
  expect(wiring).not.toMatch(/markAttentionRead|markRead\(/);
});

// GATE 1, NEGATIVE ARM, in `main.ts` itself. "Mark mentions read" is the bell's control, and
// the bell counts OBLIGATIONS (Task 6). Marking every arrival read from there would also mark
// every document CHANGE read -- answering a mention would silently swallow the pane's ledger
// and the lane's amber. The handler must therefore narrow to the files of currently-unread
// items that mention this reader, which the attention model already carries per item
// (`AttentionItem.mentionsYou`); deriving it a second way here would be a second watermark.
test("mark-mentions-read narrows to mentioning items, never the whole arrival log", () => {
  const main = readFileSync(resolve(process.cwd(), "tools/newsprint/web/main.ts"), "utf8");
  // TWO SPACES, not six: the handler used to be an object literal nested inside
  // `renderAttentionPanel(...)`'s call, and is now a property of the module-level
  // `notificationsHandlers`. The indent is what bounds the match, so it moves with the code.
  const handler = /onMarkAllRead: \(\) => \{[\s\S]*?\n {2}\},/.exec(main)?.[0] ?? "";

  expect(handler, "onMarkAllRead must exist in main.ts").not.toBe("");
  // The whole-log derivation, exactly as it read before this slice. It is the bug.
  expect(handler).not.toMatch(/arrivals\.events\(\)/);
  // The narrowing must come off the attention model's own per-item flag.
  expect(handler).toMatch(/mentionsYou/);
  expect(handler).toMatch(/unreadItems/);

  // MINOR 1 (review). The blanket `pendingAttentionThreads.clear()` was correct while the handler
  // swept every arrival; against a narrowed sweep it drops pending state for threads it did NOT
  // mark read. A pending thread is how a reply whose render waited for compositionend gets
  // registered with the visible-read tracker at all, so clearing it means that reply is never
  // watched again for the life of the page -- unread until a reload, because the one thing that
  // would have acknowledged it was thrown away. Only what was just acknowledged may be dropped.
  expect(handler, "a narrowed sweep may not clear pending threads it did not mark read")
    .not.toMatch(/pendingAttentionThreads\.clear\(\)/);
  expect(handler).toMatch(/pendingAttentionThreads\.delete\(/);
});

// ONE DOCK, TWO OCCUPANTS -- and the Margin must not evict a sitting occupant on an ordinary
// repaint. `paintPane` runs on EVERY repaint (a keypress, a peer's arrival, a reaction), and the
// shape this replaced -- `setOccupant(view === null ? null : "margin")` -- says "no thread, so
// no dock" unconditionally. With Changes in the seat that is a lie the reader watches happen:
// the pane opens and the very next repaint closes it. The occupant is only surrendered when
// NOBODY is sitting in it.
// The defect: an ordinary repaint -- a peer's arrival, a keypress -- surrendering the dock
// because it happened to find no thread, evicting a Changes ledger the reader was reading.
//
// THE PIN GOT STRONGER WHEN THE STACK LANDED. It used to say "the eviction is conditional on
// Changes not holding the seat", which is a rule a paint has to remember. Now a paint cannot
// reach `setOccupant` AT ALL -- occupancy moves in exactly one function -- so the property is
// structural rather than remembered, and that is what this asserts.
test("an ordinary repaint cannot change what the dock is showing", () => {
  const main = codeOf(read("main.ts"));
  const paintPane = /const paintPane = [\s\S]*?\n};/.exec(main)?.[0] ?? "";

  expect(paintPane, "paintPane must be findable in main.ts").not.toBe("");
  expect(paintPane, "a repaint must not touch dock occupancy").not.toMatch(/setOccupant/);
  expect(paintPane, "a repaint must not move the stack either").not.toMatch(/setPaneStack/);

  // ...and the one place it DOES move is one place: `setPaneStack` is the only caller of
  // `setOccupant` in the whole module. A second caller is the two-owners defect returning.
  const occupantCalls = [...main.matchAll(/setOccupant\(/g)];
  expect(occupantCalls, "setOccupant must have exactly one call site").toHaveLength(1);
  const driver = /const setPaneStack = [\s\S]*?\n};/.exec(main)?.[0] ?? "";
  expect(driver, "setPaneStack must be findable in main.ts").not.toBe("");
  expect(driver).toMatch(/setOccupant\(rootOf\(paneStack\)\)/);
});

// OPENING A THREAD HAS ONE DOOR, AND `showThread` IS NOT IT.
//
// `showThread` is the PANE's half: push the frame, paint it. The mount owns the other half -- its
// own `activeHandle`, which is what decorates the anchor in the prose. `goToThread` calls the
// mount's opener, which calls back into `showThread`, so both halves happen exactly once.
//
// Call `showThread` directly and you get a thread that is open in the pane and unmarked in the
// document: `goToThread`'s own doc comment has named that failure ("a half-opened thread") since
// before this slice, and the Comments root reproduced it anyway for two commits, because opening
// from a row and opening from the prose are two paths and only one of them was going through the
// door. Clicking the anchor worked. Clicking the row did not.
//
// So this counts the call sites rather than trusting the comment. Two are legitimate: the
// pre-mount fallback inside `goToThread`, and `mountConversation`'s `onOpen`, which is the mount
// telling main.ts a thread was opened. A third is a bypass.
test("showThread is reached only through the mount's opener, never called as one", () => {
  const main = codeOf(read("main.ts"));
  // TWO, and the arrow definition is not one of them: `const showThread = (handle...` carries no
  // `showThread(`, so this counts CALLS and nothing else. (Written as three first, on the
  // assumption the definition would match; it does not, and running it said so.)
  const calls = [...main.matchAll(/showThread\(/g)];
  expect(calls, `showThread is called ${calls.length} times; exactly two call sites are legitimate`)
    .toHaveLength(2);

  const goTo = /const goToThread = \([\s\S]*?\n\};/.exec(main)?.[0] ?? "";
  expect(goTo, "goToThread must be findable in main.ts").not.toBe("");
  expect(goTo, "goToThread's pre-mount fallback must still open the pane").toMatch(/showThread\(handle\)/);
  expect(goTo, "and its live path must go through the mount").toMatch(/openThreadInMount\(handle\)/);

  // The Comments root's rows go through the door, not around it. `paintComments` is now
  // `commentsHandlers` -- the paint became a tree, and what is left of it is the handlers.
  const comments = /const commentsHandlers[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
  expect(comments, "commentsHandlers must be findable in main.ts").not.toBe("");
  expect(comments, "a Comments row must open through goToThread").toMatch(/onOpenThread: \(handle\) => goToThread\(handle\)/);
  expect(comments, "a Comments row must not call the pane half directly").not.toMatch(/showThread/);
});

// The dock's Escape used to belong to whoever was sitting in it, and had to ASK: routing
// `onClose` straight at `closeActiveThread` shut the frame while `changesOpen` stayed true -- a
// pressed glyph over a closed pane and a mounted ledger nobody could see.
//
// There is one thing to close now, at any depth and in any root, so the question disappears
// rather than being answered more carefully. This pins the absence of the branch as well as the
// presence of the close: a reinstated `occupant() === ...` fork here is the old defect's shape.
test("the shell's close closes the pane, without asking what is in it", () => {
  const main = codeOf(read("main.ts"));
  const shell = /createPaneShell\(\{[\s\S]*?\n  \}\);/.exec(main)?.[0] ?? "";

  expect(shell, "createPaneShell must be findable in main.ts").not.toBe("");
  expect(shell).toMatch(/onClose: \(\) => setPaneStack\(closeStack\(\)\)/);
  expect(shell, "closing must not branch on which root is showing").not.toMatch(/onClose:[\s\S]{0,240}occupant\(\)/);
});

// THE HOST MOVED INSIDE. main.ts used to name a host per root -- `renderChangesPane(
// changesPaneHost($("pane")), ...)` -- which made "render into your own host, never into #pane"
// a rule every call site had to keep. There is one call site now, it hands over `#pane` itself,
// and `pane-chrome.tsx` makes the host: the rule became one function's job instead of four
// callers' discipline. What is gated here is that main.ts still does not name a root's renderer
// directly, because doing so is how a second, unmanaged root appears in the frame.
test("main.ts renders the pane through one chrome tree, not one renderer per root", () => {
  const main = codeOf(read("main.ts"));

  expect(main).toMatch(/renderPaneChrome\(paneEl, \{/);
  for (const renderer of ["renderChangesPane", "renderCommentsRoot", "renderAttentionPanel", "renderPaneStackHeader"]) {
    expect(main, `${renderer} is a per-root render path main.ts must no longer hold`)
      .not.toMatch(new RegExp(`${renderer}\\(`));
  }
});

describe("the dock is shared, so the chrome needs a host of its own", () => {
  const dock = (): HTMLElement => {
    const pane = document.createElement("div");
    pane.id = "pane";
    const body = document.createElement("div");
    body.id = "pane-body";
    const composer = document.createElement("div");
    composer.id = "pane-composer";
    pane.append(body, composer);
    document.body.replaceChildren(pane);
    return pane;
  };

  const changesState: ChangesPaneState = {
    groups: groupActs([act("a.json", ["H1"])]),
    readFiles: new Set<string>(),
    scope: null,
    selected: null,
    expanded: new Set<string>(),
    ink: new Map(),
    memberInk: new Map(),
    since: { acts: 0, hands: 0 },
  };
  const handlers = {
    onSelect: () => {},
    onToggleExpand: () => {},
    onClearScope: () => {},
  };
  const chromeHandlers = {
    stack: { onBack: () => {}, onClose: () => {} },
    changes: handlers,
    comments: { onTab: () => {}, onOpenThread: () => {} },
    notifications: { onMarkAllRead: () => {}, onSelect: () => {}, onSelectThread: () => {} },
  };
  const showingChanges = {
    stack: openRoot(CLOSED, "changes"),
    root: { kind: "changes", state: changesState },
  } as const;

  // THE MEASUREMENT THE DEVIATION RESTS ON. Preact treats a container it has not rendered into
  // before as fair game: the parent's existing children are "excess DOM" and one of them is
  // reused for the new tree. Here `#pane-body` -- a div in the right position -- is rebranded,
  // losing its id to the class the pane wanted. That is the thread's body host, eaten.
  //
  // If a preact upgrade ever makes this red, the host below has become unnecessary and
  // `chromeHost`'s doc comment can be rewritten as history. Until then it is the evidence.
  test("rendering straight into #pane claims the thread's own host", () => {
    const pane = dock();
    renderChangesPane(pane, changesState, handlers);

    expect(pane.querySelector("#pane-body")).toBeNull();
    expect(pane.querySelector(".changes")).not.toBeNull();
  });

  test("the chrome renders into its own host and leaves both thread organs standing", () => {
    const pane = dock();
    renderPaneChrome(pane, showingChanges, chromeHandlers);

    expect(pane.querySelector("#pane-body"), "the thread's body host").not.toBeNull();
    expect(pane.querySelector("#pane-composer"), "the composer").not.toBeNull();
    expect(pane.querySelector(`#${PANE_CHROME_HOST_ID} .changes`), "the ledger").not.toBeNull();
  });

  // WHAT REPLACED `clearChangesPane`, AND WHY IT IS A STRONGER GATE. Unmounting used to be a call
  // -- `clearChangesPane(pane)` -- that every site moving the stack had to remember, and the one
  // that forgot left the Threads list mounted under an open thread, taking layout and pushing the
  // composer off the bottom of the pane. Nothing is called now: the root is simply not in the
  // tree, and preact unmounts what it does not render. So this asks the question the way a
  // reader would -- show a different root, is the last one gone? -- rather than checking that a
  // cleanup function did its job.
  test("showing another root unmounts the last one and disturbs nothing else", () => {
    const pane = dock();
    renderPaneChrome(pane, showingChanges, chromeHandlers);
    expect(pane.querySelector(".changes"), "fixture: the ledger must be mounted first").not.toBeNull();

    renderPaneChrome(pane, {
      stack: openRoot(CLOSED, "comments"),
      root: { kind: "comments", state: { open: [], resolved: [], tab: "open", unreadByThread: new Map(), activeHandle: null, viewer: "julian" } },
    }, chromeHandlers);

    expect(pane.querySelector(".changes"), "the ledger is gone without anyone clearing it").toBeNull();
    expect(pane.querySelector("#pane-comments"), "and the root that replaced it is there").not.toBeNull();
    expect(pane.querySelector("#pane-body")).not.toBeNull();
    expect(pane.querySelector("#pane-composer")).not.toBeNull();
    // The host itself stays: it is created once, exactly like the composer.
    expect(pane.querySelector(`#${PANE_CHROME_HOST_ID}`)).not.toBeNull();
  });

  test("closing the stack leaves the pane with no root and no header at all", () => {
    const pane = dock();
    renderPaneChrome(pane, showingChanges, chromeHandlers);
    renderPaneChrome(pane, { stack: CLOSED }, chromeHandlers);

    expect(pane.querySelector(".changes")).toBeNull();
    expect(pane.querySelector("#pane-stack-header"), "the one header goes with the stack").toBeNull();
    expect(pane.querySelector("#pane-body")).not.toBeNull();
    expect(pane.querySelector("#pane-composer")).not.toBeNull();
  });
});

// NOTHING IN THE REPAINT SEAM MAY BE O(history). `changesActs()` is read by the lane's `lit`
// accessor on every scheduled attribution paint, so the memo is not an optimisation -- it is the
// invariant. Gated by CALL COUNT, the way ADR 022's locality gates are, because a bound enforced
// by wall time can hide behind a fast machine.
describe("the ledger memo", () => {
  const envelope = (agent: string, range: string, seq: number): string =>
    JSON.stringify({ tv: 0, agent, range, seq, meta: { origin: "insert" }, ops: [] });

  const spySource = (): ChangesSource & { readonly builds: () => number } => {
    let builds = 0;
    return {
      // A GETTER, so it throws only if READ. No act here has a log index, so the build owes no
      // projection at all -- and the laziness that makes that true is worth pinning, not assuming.
      get doc(): Doc { throw new Error("no act has a log index, so no projection is owed"); },
      // `logKeys` is the first thing every build reads, and it is read exactly once per build.
      logKeys: () => { builds++; return []; },
      docAt: () => { throw new Error("history is for the ink alone, never for a build"); },
      logTxnAt: () => null,
      builds: () => builds,
    };
  };

  const file = (name: string): TxnFileRef => ({ name, json: envelope("julian", "0", 1) });

  test("a local commit grows the file count and rebuilds nothing", () => {
    const ledger = createChangesLedger();
    const source = spySource();
    const arrivals = [{ file: "a.json" }];

    expect(ledger(arrivals, [file("a.json")], source)).toHaveLength(1);
    expect(source.builds()).toBe(1);

    // Every subsequent paint, with the reader typing between them: the client's array grows on
    // each local commit, and the arrival log does not move until the butler echoes.
    ledger(arrivals, [file("a.json"), file("mine.1.json")], source);
    ledger(arrivals, [file("a.json"), file("mine.1.json"), file("mine.2.json")], source);
    ledger(arrivals, [file("a.json"), file("mine.1.json"), file("mine.2.json")], source);

    expect(source.builds(), "a complete build stays complete while the reader types").toBe(1);
  });

  test("a new arrival rebuilds, exactly once", () => {
    const ledger = createChangesLedger();
    const source = spySource();
    const files = [file("a.json"), file("b.json")];

    ledger([{ file: "a.json" }], files, source);
    expect(ledger([{ file: "a.json" }, { file: "b.json" }], files, source)).toHaveLength(2);
    expect(source.builds()).toBe(2);
    ledger([{ file: "a.json" }, { file: "b.json" }], files, source);
    expect(source.builds()).toBe(2);
  });

  // The other half, and the reason the memo is not keyed on arrivals alone: an arrival whose
  // file has not landed yet is SKIPPED, and its landing moves the file count, not the arrival
  // count. A memo that ignored files would keep that hole open for the life of the page.
  test("an arrival whose file has not landed is repaired when it lands", () => {
    const ledger = createChangesLedger();
    const source = spySource();
    const arrivals = [{ file: "late.json" }];

    expect(ledger(arrivals, [], source)).toHaveLength(0);
    expect(ledger(arrivals, [file("late.json")], source)).toHaveLength(1);
    expect(source.builds()).toBe(2);
  });
});

// WHERE THE COST ACTUALLY LIVES, and the gate that keeps it there.
//
// The two memos above bound how OFTEN the ledger is built. This bounds what a build DOES. Measured
// at 800 blocks / 2000 acts, an act costs 27us to build and `footprintOf` is 24.5us of it -- so an
// eager build spent 90% of its time answering "which blocks did this touch" for acts nobody asked
// about. Every arrival pays it, including the butler echoing back the reader's own commit.
//
// Counted through `logTxnAt`, which is `blocksOf`'s first call and therefore an exact count of
// footprint resolutions. Counting `footprintOf` itself would mean stubbing a module the build is
// supposed to really use.
describe("blocks resolve for the acts something asks about, and no others", () => {
  const countingSource = (): ChangesSource & { readonly resolved: () => number } => {
    const head = doc(
      marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),
      marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "first"),
    );
    const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(head, 12, 0, [text(pid("julian", 0), "X")]));
    let resolved = 0;
    return {
      doc: head,
      logKeys: () => [0, 1, 2, 3].map((i) => ({ seq: i + 1, agent: "julian", counter: i })),
      docAt: () => { throw new Error("history is for the ink alone"); },
      logTxnAt: () => { resolved++; return txn; },
      resolved: () => resolved,
    };
  };

  const four = [0, 1, 2, 3].map((i) => ({
    name: `julian.${i}.json`,
    json: JSON.stringify({ tv: 0, agent: "julian", range: String(i), seq: i + 1, meta: { origin: "insert" }, ops: [] }),
  }));

  test("a build resolves nothing until an act is asked about", () => {
    const source = countingSource();
    const acts = buildChangeActs(four, source);

    expect(acts, "a positive control: the build really did produce the acts").toHaveLength(4);
    expect(source.resolved(), "and resolved no footprints doing it").toBe(0);
  });

  test("asking twice costs once", () => {
    const source = countingSource();
    const acts = buildChangeActs(four, source);

    expect(acts[0]!.blocks).toHaveLength(1);
    expect(source.resolved()).toBe(1);
    expect(acts[0]!.blocks).toHaveLength(1);
    expect(source.resolved(), "memoized per act, so the pane paying does not make the lane pay").toBe(1);
  });

  // THE CASE THIS EXISTS FOR. The lane is lit from the UNREAD acts alone, and a reader coming back
  // to a long record has read nearly all of it. The eager form resolved the whole history to answer
  // a question about three arrivals.
  test("the lit set resolves the unread acts only", () => {
    const source = countingSource();
    const acts = buildChangeActs(four, source);
    const read = new Set(acts.slice(1).map((a) => a.file)); // everything but the newest

    const view = changesView(acts, read, null);

    expect(view.lit.size, "a positive control: the newest act really did light a block").toBe(1);
    expect(source.resolved(), "one unread act, one footprint").toBe(1);
  });

  // THE PIN ON THE LAZINESS, without which it would be a correctness bug rather than a saving.
  //
  // `source.doc` moves on every LOCAL COMMIT, and the ledger memo deliberately does not rebuild for
  // those (a reader typing must not re-project the record). So between two builds the live document
  // changes underneath a standing acts array. If the head were read at FIRST TOUCH, one act's
  // blocks would resolve against a different document than its neighbour's, decided by whichever
  // surface happened to look first -- the lane before the pane, or the pane before the lane. The
  // build pins the version; only the resolution is deferred.
  test("an act's blocks resolve against the document the build saw, not the one it is read in", () => {
    const before = doc(
      marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Openings"),
      marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "first"),
    );
    const after = doc(
      marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Rewritten"),
      marker(pid("seed", 20), "paragraph"), text(pid("seed", 21), "first"),
    );
    const txn = tx({ origin: "insert", agent: "julian" }, spliceAt(before, 12, 0, [text(pid("julian", 0), "X")]));
    let live = before;
    const source: ChangesSource = {
      get doc() { return live; },
      logKeys: () => [{ seq: 1, agent: "julian", counter: 0 }],
      docAt: () => { throw new Error("history is for the ink alone"); },
      logTxnAt: () => txn,
    };

    const acts = buildChangeActs([{
      name: "julian.0.json",
      json: JSON.stringify({ tv: 0, agent: "julian", range: "0", seq: 1, meta: { origin: "insert" }, ops: [] }),
    }], source);

    live = after; // the reader retitles the section; no arrival, so no rebuild

    expect(acts[0]!.blocks[0]!.heading, "the heading as it stood when this ledger was built").toBe("Openings");
  });

  // The honest other half, stated so nobody reads the gate above as a promise it does not make:
  // SCOPING is O(acts), because narrowing to one block has to ask every act whether it touched it.
  // That is a click, not a frame, and it is the cost the pane opens with.
  test("scoping to a block asks every act, by design", () => {
    const source = countingSource();
    const acts = buildChangeActs(four, source);

    changesView(acts, new Set(), acts[0]!.blocks[0]!.handle);

    expect(source.resolved()).toBe(4);
  });
});

// THE SECOND HALF OF THE SAME SEAM. The ledger memo above keeps the PROJECTION off the repaint
// path; this keeps the DERIVATION off it. `changesView` filters the ledger and walks every
// surviving act's blocks, and the lane's `lit` accessor runs it once a frame while the reader is
// typing -- so a memo on the acts alone left an O(acts x blocks) walk on the seam whose whole
// invariant is that nothing there is O(history).
//
// Counted through the READ SET, because that is the one input `changesView` touches per act. A
// gate that counted calls to `createChangesView`'s own return value would count the seam, not the
// work behind it -- and the seam is meant to be called constantly.
describe("the view memo", () => {
  /**
   * A `ReadonlySet` that counts its `has` reads and can still grow behind the reader's back --
   * which is exactly what `main.ts`'s live set does when a dwell acknowledges an arrival.
   *
   * DELEGATION, not `Object.create(new Set())`: `size` is an accessor that needs a real Set's
   * internal slots as its receiver, so a prototype trick throws the moment the memo reads its own
   * key. The whole point of the wrapper is that `size` and `has` behave as production's do.
   */
  const counting = (files: readonly string[]) => {
    const inner = new Set(files);
    let reads = 0;
    const set: ReadonlySet<string> = {
      has: (k) => { reads++; return inner.has(k); },
      get size() { return inner.size; },
      keys: () => inner.keys(),
      values: () => inner.values(),
      entries: () => inner.entries(),
      forEach: (cb, thisArg) => { inner.forEach(cb as never, thisArg); },
      [Symbol.iterator]: () => inner[Symbol.iterator](),
    };
    return { set, reads: () => reads, acknowledge: (file: string) => { inner.add(file); } };
  };

  const ledger = [act("c.json", ["H2"]), act("b.json", ["H1"]), act("a.json", ["H1"])];

  test("repainting with nothing changed walks the ledger once, not once a frame", () => {
    const view = createChangesView();
    const { set, reads } = counting([]);

    const first = view(ledger, set, null);
    const afterFirst = reads();
    expect(afterFirst, "a positive control: the first derivation really did read the set").toBeGreaterThan(0);

    // Thirty frames of typing. The lane's accessor and the pane's paint both land here.
    for (let i = 0; i < 30; i++) view(ledger, set, null);

    expect(reads() - afterFirst, "no further walk").toBe(0);
    expect(view(ledger, set, null), "and the same view object, so both readers agree by construction").toBe(first);
  });

  test("acknowledging an arrival re-derives, because the lane must go out", () => {
    const view = createChangesView();
    const { set, reads, acknowledge } = counting([]);

    expect([...view(ledger, set, null).lit].sort()).toEqual(["H1:0", "H2:0"]);
    const afterFirst = reads();

    // The same live object, grown -- no swap, no new array. This is the case a reference-only key
    // would serve a stale lit set for, leaving the lane amber over a block already read.
    acknowledge("b.json");
    acknowledge("a.json");
    const after = view(ledger, set, null);

    expect(reads(), "the read set grew, so the memo let go").toBeGreaterThan(afterFirst);
    expect([...after.lit]).toEqual(["H2:0"]);
  });

  // The swap `main.ts` performs on boot: the pre-ledger set is replaced by IndexedDB's the moment
  // it opens, and the two can hold the same NUMBER of files while naming different ones. Size
  // alone would serve the old answer forever; identity is what sees the handover.
  test("swapping to the durable read set re-derives, even at identical size", () => {
    const view = createChangesView();
    const preLedger = new Set(["c.json"]);
    const durable = new Set(["a.json"]);

    expect([...view(ledger, preLedger, null).lit].sort()).toEqual(["H1:0"]);
    expect([...view(ledger, durable, null).lit].sort()).toEqual(["H1:0", "H2:0"]);
  });

  test("scoping the pane re-derives, because the lit set is scoped with it", () => {
    const view = createChangesView();
    const set = new Set<string>();

    expect(view(ledger, set, null).acts).toHaveLength(3);
    expect(view(ledger, set, "H1").acts.map((a) => a.file)).toEqual(["b.json", "a.json"]);
    expect(view(ledger, set, null).acts, "and widening back is not a cache hit on the scoped answer").toHaveLength(3);
  });

  test("a rebuilt ledger re-derives, whatever its length", () => {
    const view = createChangesView();
    const set = new Set<string>();

    expect(view(ledger, set, null).acts).toHaveLength(3);
    // Same COUNT, different acts -- exactly what a head-relative rebuild can produce.
    const rebuilt = [act("c.json", ["H9"]), act("b.json", ["H9"]), act("a.json", ["H9"])];
    expect([...view(rebuilt, set, null).lit]).toEqual(["H9:0"]);
  });
});

// IMPORTANT 1 (review). THE DOT MUST BE TRUE BEFORE ANYTHING HAPPENS.
//
// `changesControl` is painted once at construction with `{ open: false, unseen: false }`, and the
// only writer of that state is a `paintChanges()` call. `load()` used to make none, so a reader
// returning to a record after being away got a LIT LANE (`paintAttribution()` runs the lit
// accessor as soon as the painter exists) beside a glyph with no dot -- two consumers of one read
// set, disagreeing, until some unrelated frame arrived or a dwell completed.
describe("the masthead dot answers on boot, before anything arrives", () => {
  const seeded = (read: readonly string[]) =>
    changesView([act("old.json", ["H1"]), act("older.json", ["H2"], "kb")], new Set(read), null);

  test("seeded history with nothing read reads as unseen", () => {
    expect(seeded([]).unseen).toBe(true);
  });

  // THE UNSEEN DOT MOVED, WITH ITS TWO TESTS. `changes-control.tsx` is deleted: the Changes
  // glyph is a pane button now, beside the other two, because which pane is showing is one
  // question with one answer. Both properties those tests pinned travelled to
  // `pane-buttons.test.ts` rather than lapsing -- that a dot appears only when someone paints
  // the state in, and that the fact rides in the accessible LABEL and not only in a CSS
  // pseudo-element, which is invisible to assistive technology.
  //
  // What stays here is the pin those two cannot make from over there: that boot actually calls
  // the painter. See below.

  // `main.ts` cannot be imported (fetch/EventSource/location.search run at its module top level),
  // so the CALL is pinned structurally: boot must paint the control after the ledger hydrates and
  // the arrival log is seeded, not merely construct it.
  test("load() paints the changes state once the ledger has hydrated", () => {
    const main = codeOf(read("main.ts"));
    // The anchor is the HYDRATION, not the expression that supplies it: the ledger is opened into
    // a local now and published only after a generation check (a swap during the open must leave
    // nothing behind), so the right-hand side is no longer `attentionReadLedger`. What this gate
    // is about -- that the painter runs after the read set is live -- is unchanged.
    const boot = /attentionReadFiles = \w+\.readFiles;[\s\S]*?paneShell = createPaneShell/.exec(main)?.[0] ?? "";

    expect(boot, "the boot sequence must be findable in main.ts").not.toBe("");
    expect(boot).toMatch(/seedAttentionFromRecord\(/);
    expect(boot).toMatch(/paintChanges\(\)/);
  });
});

// IMPORTANT 2 (review). THE READ SET IS HANDED OUT AS A READONLY VIEW.
//
// The reviewer built `attentionReadFiles.add(file)` inside `paintChanges`'s `onSelect` -- a pane
// render acknowledging an arrival -- and the whole suite passed 17/17 with `tsc -b` clean,
// because every gate here watched the ledger's WRITER and this route never calls it. The set is
// one live object shared by the bell, the pane, the lane and the arrival hook, so that one line
// darkens the row, puts out the lane and drops the bell's count for all of them.
//
// The fix is the TYPE: readers hold `ReadonlySet<string>` and the mutation stops compiling. That
// is proved by `read-set-is-unwritable.papertest.ts`, which `tsc -b` runs and vitest cannot.
// THIS test pins the half a compiler cannot be pointed at -- `main.ts`'s own declaration, and the
// confinement of the one mutable handle. Widen the declaration back and this reds; widen either
// module boundary back and the papertest reds with TS2578.
test("the reader's read set is handed out as a ReadonlySet", () => {
  const main = codeOf(read("main.ts"));

  expect(main).toMatch(/let attentionReadFiles: ReadonlySet<string> = preLedgerReadFiles;/);
  expect(main, "no reader may mutate the shared set").not.toMatch(/attentionReadFiles\.(add|delete|clear)\(/);

  // FIVE sanctioned mentions of the mutable handle, and THE COUNT IS THE GATE: its declaration,
  // the hand-over that types it readonly for everyone else, the two reads/writes inside
  // `markAttentionRead`, which is the only writer, and the hand-BACK in `closeRecord`. A sixth
  // means someone found a second hand.
  //
  // The hand-back is the fifth as of the page/record split (2026-09-01): the page now outlives
  // the record it is showing, so closing a record has to put `attentionReadFiles` back on the
  // pre-ledger set it started on rather than leave it pointing at the closed record's durable
  // one. It is the exact inverse of the hand-over, and it is confined below the same way the
  // writer is -- which is what keeps this a count of SANCTIONED hands rather than a number that
  // gets raised whenever it goes red.
  expect([...main.matchAll(/preLedgerReadFiles/g)].length).toBe(5);
  const writer = /const markAttentionRead = [\s\S]*?\n};/.exec(main)?.[0] ?? "";
  expect(writer, "markAttentionRead must be findable").not.toBe("");
  expect([...writer.matchAll(/preLedgerReadFiles/g)].length).toBe(2);
  const closer = /const closeRecord = \(\): void => \{[\s\S]*?\n};/.exec(main)?.[0] ?? "";
  expect(closer, "closeRecord must be findable").not.toBe("");
  expect([...closer.matchAll(/preLedgerReadFiles/g)].length, "the hand-back, and only the hand-back").toBe(1);
  expect(closer, "the hand-back restores the readonly view; it never mutates the set")
    .toMatch(/attentionReadFiles = preLedgerReadFiles;/);
});

// MINORS 3 + 4 (review). The lane click, which `main.ts` alone can run and no test can import.
test("the lane click hit-tests both edges and refuses to label a block with nothing in it", () => {
  const main = codeOf(read("main.ts"));
  const handler = /\$\("editor"\)\.addEventListener\("click"[\s\S]*?\n\}\);/.exec(main)?.[0] ?? "";

  expect(handler, "the lane click must be findable in main.ts").not.toBe("");

  // MINOR 4. The strip is in the gutter to the LEFT above 760px and moves ABOVE the block under
  // `@media (max-width: 759px)` (newsprint.css). An x-only test discards every click on it below
  // the breakpoint -- silently, because a discarded click looks like nothing at all.
  expect(handler, "the hit test must know the strip moves above the block on a narrow viewport")
    .toMatch(/clientY/);
  expect(handler).toMatch(/clientX/);

  // MINOR 3. `""` is a defined string, so an empty block would sail past the `=== undefined`
  // spread in `paintChanges` and render as "Showing  — 1 act". Absence refuses; it does not
  // substitute a blank.
  expect(handler, "an empty block must produce no label rather than an empty one")
    .toMatch(/=== ""/);
});

// FINDING M1 (final whole-branch review). GATE 5's second half -- "assert the pane opens
// unscoped" -- was gated nowhere. The only test claiming it (`changes-pane.test.ts`, "an
// unscoped pane shows no scope line at all") merely proves that a state with `scope: null`
// renders no line, which is strictly weaker than proving the pane CANNOT come up scoped. The
// reviewer proved the gap by rewriting `openChanges` to remember and restore the last scope
// across opens -- turning `changesScope` back into exactly the persisted mode the spec says
// not having modes deletes -- and got `tsc -b` clean plus the whole suite green.
//
// So this gate does not merely check "the default is spelled `null`" (a mutation can keep that
// spelling and still smuggle a remembered value in afterwards): it asserts `changesScope` is
// assigned EXACTLY ONCE inside `openChanges`, and that the one assignment's right-hand side is
// the bare parameter -- no `??`, no fallback, nothing else in scope it could read from. Any
// mutation that widens the source of truth, however it is spelled, changes that single
// assignment and reds here.
test("openChanges takes its scope from nowhere but its own parameter -- gate 5, second half", () => {
  const main = codeOf(read("main.ts"));

  // The signature itself: the default is the literal `null`, not a variable that could carry a
  // remembered scope forward.
  expect(main).toMatch(/const openChanges = \(scope: string \| null = null, label\?: string\): void => \{/);

  const openBody = /const openChanges = \([\s\S]*?\n\};/.exec(main)?.[0] ?? "";
  expect(openBody, "openChanges must be findable in main.ts").not.toBe("");

  const scopeAssignments = [...openBody.matchAll(/changesScope\s*=[^;]*;/g)].map((m) => m[0]);
  expect(scopeAssignments, "changesScope must be written exactly once in openChanges").toHaveLength(1);
  expect(scopeAssignments[0], "the write must be the parameter, verbatim -- no ??, no fallback")
    .toBe("changesScope = scope;");

  // And the other half of the pin: closing the pane clears the scope back to null, so there is
  // nowhere for a mode to survive between an open and the next one. The clearing moved into
  // `resetChangesScope` when the stack landed -- the scope has to be dropped wherever the Changes
  // root stops being what it was, not only where `closeChanges` is called -- so the pin follows
  // it there and additionally requires `closeChanges` to go through it.
  const closeBody = /const closeChanges = \([\s\S]*?\n\};/.exec(main)?.[0] ?? "";
  expect(closeBody, "closeChanges must be findable in main.ts").not.toBe("");
  expect(closeBody, "closeChanges must clear the scope, not merely shut the pane")
    .toMatch(/resetChangesScope\(\);/);

  const resetBody = /const resetChangesScope = \([\s\S]*?\n\};/.exec(main)?.[0] ?? "";
  expect(resetBody, "resetChangesScope must be findable in main.ts").not.toBe("");
  const closeAssignments = [...resetBody.matchAll(/changesScope\s*=[^;]*;/g)].map((m) => m[0]);
  expect(closeAssignments, "changesScope must be written exactly once in resetChangesScope").toHaveLength(1);
  expect(closeAssignments[0]).toBe("changesScope = null;");
});

// FINDING M2 (final whole-branch review). Task 9's "forgotten repaint" failure class -- a
// consumer of the read set changing without the OTHER consumer repainting -- was gated only at
// boot (`paintChanges()` at the end of `load()`). The two places the read set actually changes
// at runtime, `visibleReadTracker`'s `onRead` and the bell's `onMarkAllRead`, were ungated. The
// reviewer proved it: deleting BOTH `paintChanges()` calls there left `tsc -b` clean and the
// whole suite green, while in the running app "Mark mentions read" would clear the bell but
// leave the pane's rows bold-unread and the masthead dot lit.
//
// GENERALISED rather than pinned to today's two call sites (the shape M2 explicitly asks for):
// this walks every REAL call to `markAttentionRead(` -- the same regex the existing "sole
// caller" gate above already uses to tell a call apart from the definition and from the
// `markOwnArrivalRead(..., markAttentionRead)` handoff -- finds its minimal enclosing `{...}`
// block by brace-balance (no knowledge of the handler's name or shape), and asserts that block
// also calls `paintChanges()`. A third acknowledgement site added later, in a handler this test
// has never heard of, is caught the same way the first two are.
// RE-AIMED WHEN THE RIGHT PANE BECAME ONE TREE. This said `paintChanges()`, because there were
// two repaints -- one for the bell, one for the ledger -- and a handler that ran only the first
// left a block lit against a ledger that said it was read. There is one repaint now, and the call
// that must appear is `paintAttention()`: it is the seam that recomputes the unread-per-thread map
// AND paints the showing root, so a handler that reaches it cannot acknowledge a file while
// leaving any surface holding the old answer. The gate is stricter than the one it replaces --
// `paintChanges()` would no longer refresh the map.
test("every handler that marks the read set also repaints the surfaces that read it", () => {
  const main = codeOf(read("main.ts"));

  // Minimal enclosing `{...}` block containing `source[index]`, found by a plain brace-balance
  // scan: walk backward counting `}`/`{` until the unmatched opening brace, then walk forward
  // from there to its matching close. Deliberately ignorant of function shape (arrow, method,
  // named) -- that is what lets it generalise to a handler this test was not written against.
  const enclosingBlock = (source: string, index: number): string => {
    let depth = 0;
    let start = -1;
    for (let i = index; i >= 0; i--) {
      const ch = source[i];
      if (ch === "}") depth++;
      else if (ch === "{") {
        if (depth === 0) { start = i; break; }
        depth--;
      }
    }
    if (start === -1) throw new Error("no enclosing block found for offset " + index);
    depth = 0;
    for (let i = start; i < source.length; i++) {
      const ch = source[i];
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) return source.slice(start, i + 1);
      }
    }
    throw new Error("unbalanced braces from offset " + start);
  };

  const calls = [...main.matchAll(/markAttentionRead\(/g)];
  // The two known sites are the floor, not the ceiling -- a third is welcome, as long as it too
  // repaints Changes.
  expect(calls.length, "the two known acknowledgement call sites must still exist").toBeGreaterThanOrEqual(2);

  for (const call of calls) {
    const block = enclosingBlock(main, call.index!);
    expect(
      block,
      `the handler around offset ${call.index} calls markAttentionRead( but not paintAttention() -- ` +
      "the bell would move while the pane's rows and the lane disagree with it",
    ).toMatch(/paintAttention\(\)/);
  }

  // ...and `paintAttention` is only worth naming above because it ends at the pane's one paint.
  // Without this, the gate above could be satisfied by a function that recomputed the map and
  // drew nothing.
  const attention = /const paintAttention = [\s\S]*?\n\};/.exec(main)?.[0] ?? "";
  expect(attention, "paintAttention must be findable in main.ts").not.toBe("");
  expect(attention, "the acknowledgement seam must repaint the pane").toMatch(/paintPaneChrome\(\)/);
  expect(attention, "...and recompute the unread-per-thread map the Threads rows wear")
    .toMatch(/cachedUnreadThreadMessages = /);
});

// FINDING L2 (final whole-branch review). A real defect, confirmed by reading `load()`'s own
// ordering rather than by observing it in a browser: `createChangesControl`'s button is
// rendered and `onToggle` is armed both at MODULE scope, synchronously, well before `load()`'s
// first `await`. A click in that window sets `changesOpen = true` and paints the ledger into
// `#pane`, but `paneShell` is not constructed until deep inside `load()` -- so
// `openChanges`'s own `paneShell?.setOccupant("changes")` silently no-ops, and the glyph is
// left reading `aria-pressed=true` / "Close changes" over a closed dock until a second click
// repeats the toggle and this time finds a live shell.
//
// The fix claims the seat the instant `paneShell` comes into existence, catching up on
// whatever state a pre-load click already left behind, rather than trying to move or narrow
// the window in which a click could go unclaimed (which only relocates the same bug).
test("paneShell claims the changes seat immediately if a pre-load click already opened it", () => {
  const main = codeOf(read("main.ts"));
  const boot = /paneShell = createPaneShell\(\{[\s\S]*?\n  \}\);[\s\S]{0,400}/.exec(main)?.[0] ?? "";

  expect(boot, "paneShell's construction must be findable in main.ts").not.toBe("");
  expect(
    boot,
    "the seat must be claimed immediately after paneShell exists, in case a gesture before " +
    "load() already moved the stack while paneShell was still null",
  ).toMatch(/setPaneStack\(paneStack\);/);
});

// FINDING L3 (final whole-branch review). Cosmetic but real: `openChanges` resets
// `changesScope`/`changesScopeLabel` on every call but left `selectedAct` standing. The lane
// click handler (above) calls `openChanges(block.id, ...)` while the pane may already be open
// and scoped elsewhere -- so a selection made under the OLD scope survived into the new one.
// Harmless while the new scope's acts don't happen to reuse that file, but `onClearScope`
// widens back to the whole record without touching `selectedAct` either, which would resurrect
// a stale selection the reader never made against the wider list.
test("openChanges clears the previous selection along with the scope", () => {
  const main = codeOf(read("main.ts"));
  const openBody = /const openChanges = \([\s\S]*?\n\};/.exec(main)?.[0] ?? "";

  expect(openBody, "openChanges must be findable in main.ts").not.toBe("");
  expect(openBody, "selectedAct must be cleared whenever the scope changes")
    .toMatch(/selectedAct = null;/);
});
