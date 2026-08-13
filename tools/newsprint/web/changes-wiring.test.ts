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
import { changesView, createChangesLedger, type ChangeAct, type ChangesSource, type TxnFileRef } from "./changes.ts";
import {
  changesPaneHost,
  clearChangesPane,
  renderChangesPane,
  CHANGES_HOST_ID,
} from "./changes-pane.tsx";

const act = (file: string, handles: readonly string[], key = handles[0] ?? "k"): ChangeAct => ({
  file,
  seat: "julian",
  agentShaped: false,
  kind: "revision",
  logIndex: 0,
  blocks: handles.map((handle, i) => ({ key: `${key}:${i}`, handle })),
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
  for (const f of ["changes.ts", "changes-pane.tsx", "changes-control.tsx"]) {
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
  const handler = /onMarkAllRead:[\s\S]{0,600}?\n {6}\}/.exec(main)?.[0] ?? "";

  expect(handler, "onMarkAllRead must exist in main.ts").not.toBe("");
  // The whole-log derivation, exactly as it read before this slice. It is the bug.
  expect(handler).not.toMatch(/arrivals\.events\(\)/);
  // The narrowing must come off the attention model's own per-item flag.
  expect(handler).toMatch(/mentionsYou/);
  expect(handler).toMatch(/unreadItems/);
});

// ONE DOCK, TWO OCCUPANTS -- and the Margin must not evict a sitting occupant on an ordinary
// repaint. `paintPane` runs on EVERY repaint (a keypress, a peer's arrival, a reaction), and the
// shape this replaced -- `setOccupant(view === null ? null : "margin")` -- says "no thread, so
// no dock" unconditionally. With Changes in the seat that is a lie the reader watches happen:
// the pane opens and the very next repaint closes it. The occupant is only surrendered when
// NOBODY is sitting in it.
test("an ordinary repaint with no thread does not evict the changes occupant", () => {
  const main = codeOf(read("main.ts"));
  const paintPane = /const paintPane = [\s\S]*?\n};/.exec(main)?.[0] ?? "";

  expect(paintPane, "paintPane must be findable in main.ts").not.toBe("");
  expect(paintPane).not.toMatch(/setOccupant\(view === null \? null : "margin"\)/);
  // Giving up the seat is conditional on Changes not holding it.
  expect(paintPane).toMatch(/!changesOpen[\s\S]{0,80}setOccupant\(null\)/);
});

// The dock's Escape belongs to whoever is sitting in it. Routing the shell's `onClose` straight
// at `closeActiveThread` would shut the frame while `changesOpen` stayed true: a pressed glyph
// over a closed pane, and a mounted ledger nobody can see.
test("the shell's close asks which occupant is sitting before closing it", () => {
  const main = codeOf(read("main.ts"));
  const shell = /createPaneShell\(\{[\s\S]*?\n  \}\);/.exec(main)?.[0] ?? "";

  expect(shell, "createPaneShell must be findable in main.ts").not.toBe("");
  expect(shell).toMatch(/onClose:[\s\S]{0,240}occupant\(\) === "changes"[\s\S]{0,80}closeChanges\(\)/);
});

// The pane renders into its OWN host, not into `#pane`. See `changesPaneHost`'s doc comment:
// preact claims a bare container's existing children, and `#pane` already holds the Margin's.
test("main.ts renders the ledger into the pane's own host, never into #pane itself", () => {
  const main = codeOf(read("main.ts"));

  expect(main).toMatch(/renderChangesPane\(\s*changesPaneHost\(\$\("pane"\)\)/);
  expect(main).not.toMatch(/renderChangesPane\(\s*\$\("pane"\)/);
});

describe("the dock is shared, so the ledger needs a host of its own", () => {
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

  const state = {
    acts: [act("a.json", ["H1"])],
    readFiles: new Set<string>(),
    scope: null,
    selected: null,
    ink: [],
  };
  const handlers = { onSelect: () => {}, onClearScope: () => {}, onClose: () => {} };

  // THE MEASUREMENT THIS DEVIATION RESTS ON. Preact treats a container it has not rendered into
  // before as fair game: the parent's existing children are "excess DOM" and one of them is
  // reused for the new tree. Here `#pane-body` -- a div in the right position -- is rebranded,
  // losing its id to the class the pane wanted. That is the Margin's host, eaten.
  //
  // If a preact upgrade ever makes this red, the deviation below has become unnecessary and
  // `changesPaneHost`'s doc comment can be rewritten as history. Until then it is the evidence.
  test("rendering straight into #pane claims the Margin's own host", () => {
    const pane = dock();
    renderChangesPane(pane, state, handlers);

    expect(pane.querySelector("#pane-body")).toBeNull();
    expect(pane.querySelector(".changes")).not.toBeNull();
  });

  test("rendering into the pane's own host leaves both Margin organs standing", () => {
    const pane = dock();
    renderChangesPane(changesPaneHost(pane), state, handlers);

    expect(pane.querySelector("#pane-body"), "the Margin's body host").not.toBeNull();
    expect(pane.querySelector("#pane-composer"), "the composer").not.toBeNull();
    expect(pane.querySelector(`#${CHANGES_HOST_ID} .changes`), "the ledger").not.toBeNull();
  });

  // Closing must leave no stale acts mounted behind a hidden pane: the next occupant shares
  // this frame, and an invisible list is still in the accessibility tree.
  test("clearing unmounts the ledger and disturbs nothing else", () => {
    const pane = dock();
    renderChangesPane(changesPaneHost(pane), state, handlers);
    clearChangesPane(pane);

    expect(pane.querySelector(".changes")).toBeNull();
    expect(pane.querySelector("#pane-body")).not.toBeNull();
    expect(pane.querySelector("#pane-composer")).not.toBeNull();
    // The host itself stays: it is created once, exactly like the composer.
    expect(pane.querySelector(`#${CHANGES_HOST_ID}`)).not.toBeNull();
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
      // `logKeys` is the first thing every build reads, and it is read exactly once per build.
      logKeys: () => { builds++; return []; },
      docAt: () => { throw new Error("no act has a log index, so no projection is owed"); },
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
