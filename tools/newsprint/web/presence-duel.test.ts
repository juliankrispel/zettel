// @vitest-environment jsdom
//
// THE PRESENCE DUEL: two seats, one record, real gestures, real DOM. Both members reproduce a
// field finding from Julian's live two-window walk (ADR 022's field findings), and both were RED
// against the offset-carrying wire format this file's fix replaced -- measured, not assumed; the
// numbers each one produced under the old code are recorded in the comments below.
//
// WHY THIS IS A SECOND FIXTURE AND NOT AN EXTENSION. `packages/fuzz/src/concurrency-fixture.ts`
// asks its second consumer to extend it rather than birth a rival, and that instruction is
// obeyed everywhere it applies. It does not apply here: that fixture scripts TRANSACTION
// interleavings between two seats with no DOM and no editor, and everything these two gates
// discriminate lives in the gap between the Store's head and the pixels -- a deferred render, a
// caret measured off a real Selection, a decoration that did or did not reach a text node.
// There is nothing there to inherit. The transactions these seats exchange are produced by real
// gestures precisely so that the SENDER'S post-gesture state (its caret after a backspace, its
// selection after an undo) is observed rather than invented, which is where the first two
// attempts at reproducing the ghost went wrong.
import { test, expect } from "vitest";
import { apply, doc, marker, materialize, pid, text, tx, type Doc, type Transaction } from "@zettel/model";
import { mount, type MountHandle } from "@zettel/view-dom";
import { mountConversation } from "./boot.ts";
import { createLiveSync } from "./live-sync.ts";
import { parseRemoteSelections, remoteSelectionDecorations, selectionFrame, type RemoteSelection } from "./selection-presence.ts";

const threeBlocks = (): Doc => doc(
  marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "alpha"),
  marker(pid("julian", 10), "paragraph"), text(pid("julian", 11), "bravo"),
  marker(pid("julian", 20), "paragraph"), text(pid("julian", 21), "charlie"),
);

// The butler's selection channel, at the fidelity that matters here: the LATEST FRAME PER SEAT,
// nothing older retained, a disconnecting seat's frame dropped. The transport is a Map because
// the transport is not what is under test -- `tools/butler/test/butler.test.ts` owns the wire.
const channel = () => {
  const frames = new Map<string, RemoteSelection>();
  return {
    // Deliberately round-trips through JSON and `parseRemoteSelections`, so a frame that cannot
    // survive the wire fails HERE rather than in a browser.
    post: (seat: string, frame: { from: unknown; to: unknown }): void => {
      const parsed = parseRemoteSelections(JSON.parse(JSON.stringify([{ seat, ...frame, since: 1 }])));
      if (parsed.length !== 1) throw new Error(`frame for ${seat} did not survive the wire`);
      frames.set(seat, parsed[0]!);
    },
    disconnect: (seat: string): void => { frames.delete(seat); },
    latest: (): readonly RemoteSelection[] => [...frames.values()],
  };
};

const blockOf = (host: HTMLElement, selector: string): number =>
  [...host.querySelectorAll("p")].findIndex((p) => p.querySelector(selector) !== null);

const painted = (host: HTMLElement): string[] =>
  [...host.querySelectorAll(".remote-selection")].map((e) => e.textContent ?? "");

// A decorated run is wrapped in a <span>, so a block's first child is not reliably its text --
// which is itself worth stating: the presence layer changes the shape of the DOM a gesture has
// to aim at, and a fixture that assumes otherwise silently aims at the wrong node.
const firstTextNode = (el: Element): Text => {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const node = walker.nextNode();
  if (node === null) throw new Error(`no text node under <${el.tagName.toLowerCase()}>`);
  return node as Text;
};

// ---------------------------------------------------------------------------------------
// Finding 1 -- the clairvoyant cursor.
//
// SHAPE AND FIXTURE, in the name and again here because ADR 022's amendment asks for both: ONE
// remote seat, typing a single character at the END OF A BLOCK, while the reader's render is
// held behind an OPEN COMPOSITION by the real `createPeerRenderBoundary` (not a stubbed flag).
// End-of-block is the shape that discriminates: an insert mid-paragraph moves the caret past a
// character the reader has already rendered, so a positional frame is merely off by one and the
// caret stays in the right block. At the end of a block the next position is the FOLLOWING
// BLOCK'S MARKER, so the same off-by-one crosses a block boundary and becomes visible.
// MEASURED under the old offset wire, with the boundary genuinely pending: sender doc
// " alpha! bravo charlie", reader's screen " alpha bravo charlie", sender caret offset 7,
// decoration `{from:7,to:8}` -- painted onto the "b" of "bravo", block index 1. The caret was
// not off by one; it was in the wrong block, a whole version ahead of the text it belongs to.
test("clairvoyant cursor: with the render deferred mid-composition, a peer's post-insert caret must resolve against the BOUNDARY SNAPSHOT, not the Store head (fixture: 2 seats, 1-char insert at end of block 1)", () => {
  const aHost = document.createElement("div");
  const bHost = document.createElement("div");
  const bRail = document.createElement("aside");
  document.body.append(aHost, bHost, bRail);

  const d0 = threeBlocks();
  const a: MountHandle = mount(aHost, d0, { agent: "seat-a" });
  const wire = channel();
  let selections: readonly RemoteSelection[] = [];

  const b = mountConversation({
    agent: "seat-b", doc: d0, editorHost: bHost, railEl: bRail,
    extraDecorations: (dd) => remoteSelectionDecorations(dd, selections, "seat-b"),
  });

  // The Store's head -- ADR 023: a peer transaction is folded UNCONDITIONALLY. Only the render
  // waits. `storeDoc` is that head; `b.doc` is what the screen is showing.
  let storeDoc = d0;
  let composing = true;
  const liveSync = createLiveSync({
    editor: { isComposing: () => composing, setDoc: (d) => b.setDoc(d) },
    client: { get doc() { return storeDoc; } },
    scheduler: { pendingCount: () => 0, flush: () => {} },
  });
  a.onCommit(() => { storeDoc = a.getDoc(); liveSync.boundary.peerArrived(); });

  // A presence frame repaints decorations; it never advances the doc on screen.
  const publishA = (): void => {
    const range = a.selectionOffsets();
    if (range === null) { wire.disconnect("seat-a"); } else {
      wire.post("seat-a", selectionFrame(a.getDoc(), range.from, range.to));
    }
    selections = wire.latest();
    b.refresh();
  };

  try {
    // A puts its caret at the end of "alpha" and types "!".
    const textNode = aHost.querySelector("p")!.firstChild!;
    const range = document.createRange();
    range.setStart(textNode, 5);
    range.collapse(true);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(range);
    aHost.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "!", cancelable: true, bubbles: true }));
    publishA();

    // The fixture is genuinely in the deferred state -- asserted, not assumed. Without this a
    // later change to the boundary could quietly turn this into a converged-state test, which is
    // the "fixture cannot produce the failure" trap ADR 022's qualifier names.
    expect(liveSync.boundary.pending(), "the render must still be owed for this gate to mean anything").toBe(true);
    expect(materialize(a.getDoc()), "the sender has typed").toBe(" alpha! bravo charlie");
    expect(materialize(b.doc), "the reader's SCREEN has not").toBe(" alpha bravo charlie");

    // THE LAW: presence resolves by name, against the doc the screen currently shows. The last
    // rendered position of the sender's block is offset 6 (marker + "alpha"); the caret may rest
    // there and nowhere beyond it.
    const decos = remoteSelectionDecorations(b.doc, selections, "seat-b");
    expect(decos).toHaveLength(1);
    expect(decos[0]!.from, "a caret past the last rendered character is clairvoyance").toBeLessThanOrEqual(6);
    expect(blockOf(bHost, ".remote-caret"), "the caret must not appear in a block the sender is not in").not.toBe(1);

    // And the caret is not merely suppressed forever: when the composition ends, the boundary
    // drains, the Store's transaction reaches the screen, and the SAME name resolves to the
    // position it always meant. Without this half the gate would pass on a resolver that
    // returned nothing at all.
    composing = false;
    liveSync.compositionEnded();
    expect(materialize(b.doc), "the boundary drained").toBe(" alpha! bravo charlie");
    const after = remoteSelectionDecorations(b.doc, selections, "seat-b");
    expect(after).toHaveLength(1);
    expect(after[0]!.from, "the caret now names the boundary after the '!' it belongs to").toBe(7);
  } finally {
    a.destroy(); b.destroy();
    aHost.remove(); bHost.remove(); bRail.remove();
  }
});

// ---------------------------------------------------------------------------------------
// Finding 2 -- the ghost selection.
//
// JULIAN'S SEQUENCE, in the reader's own window: a three-block selection, backspace, undo. The
// peer holds one unchanged frame throughout -- it named "charlie", and it still names "charlie".
//
// SHAPE AND FIXTURE: the reader types three characters into block 1 BEFORE the destructive
// gesture. That insert is the whole discriminator and it is not decoration. Without it, delete
// and undo return the document to a byte-identical state, so a positional frame lands back on
// its original text by coincidence and the gate passes while the bug is present -- exactly the
// "gate whose fixture cannot produce the failure" case. With it, every position after block 1
// has moved by 3, and the peer's stale integers name the WRONG CHARACTERS in every state that
// follows.
//
// MEASURED under the old offset wire, at each step of this exact sequence:
//   after the 3-char insert : ["vo", "char"]  -- already wrong, and already in the middle block
//   after the backspace     : ["e"]           -- five surviving selected characters, one painted
//   after the undo          : ["vo", "char"]  -- decorated block index 1, THE MIDDLE BLOCK
// The last line is Julian's report verbatim: the revived middle block wearing a highlight while
// the seat that owns it had "charlie" selected the whole time and never said otherwise.
test("ghost selection: after the reader's own three-block backspace and undo, each seat's decoration is exactly what its LATEST frame names -- no revived highlight (fixture: 1 idle peer frame, a 3-char insert ahead of it, then delete+undo)", () => {
  const bHost = document.createElement("div");
  const bRail = document.createElement("aside");
  document.body.append(bHost, bRail);

  const d0 = threeBlocks();
  const wire = channel();
  let selections: readonly RemoteSelection[] = [];
  const b = mountConversation({
    agent: "seat-b", doc: d0, editorHost: bHost, railEl: bRail,
    extraDecorations: (dd) => remoteSelectionDecorations(dd, selections, "seat-b"),
  });

  // The peer selected "charlie" and then went idle. This one frame is the ONLY thing that may
  // ever justify a mark on this screen, at every step below.
  wire.post("seat-a", selectionFrame(d0, 13, 20));
  selections = wire.latest();
  b.refresh();

  const caretAt = (host: HTMLElement): number => host.querySelectorAll(".remote-caret").length;

  try {
    expect(painted(bHost), "the peer's frame names 'charlie'").toEqual(["charlie"]);

    // The reader types "XYZ" into block 1. Everything after it shifts by three.
    const firstText = firstTextNode(bHost.querySelector("p")!);
    const place = (node: Node, offset: number, endNode?: Node, endOffset?: number): void => {
      const r = document.createRange();
      r.setStart(node, offset);
      if (endNode === undefined) r.collapse(true); else r.setEnd(endNode, endOffset!);
      const s = window.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
    };
    place(firstText, 5);
    for (const ch of "XYZ") {
      bHost.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: ch, cancelable: true, bubbles: true }));
    }
    b.refresh();
    expect(materialize(b.doc)).toBe(" alphaXYZ bravo charlie");
    expect(painted(bHost), "an insert BEFORE the peer's selection must not move it").toEqual(["charlie"]);

    // The reader selects across all three blocks and backspaces.
    const ps = [...bHost.querySelectorAll("p")];
    place(firstTextNode(ps[0]!), 3, firstTextNode(ps[2]!), 2);
    bHost.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true, bubbles: true }));
    b.refresh();
    expect(materialize(b.doc), "the middle block and part of the peer's selection are gone").toBe(" alparlie");
    // The backspace destroyed "ch" and left "arlie". A named selection tracks its own survivors
    // exactly: five of the seven characters the peer selected are still on screen, so five are
    // highlighted -- not the block-1 text ("al") that merged in beside them, which the peer never
    // selected and which a positional frame cannot tell apart from the text it did.
    expect(painted(bHost), "a partly-deleted selection covers its survivors and nothing else")
      .toEqual(["arlie"]);

    // Undo. The blocks come back; the peer has still said nothing new.
    b.undo();
    b.refresh();
    expect(materialize(b.doc), "the revive restored the text").toBe(" alphaXYZ bravo charlie");
    expect(painted(bHost), "the revived blocks carry exactly what the latest frame names, and nothing else")
      .toEqual(["charlie"]);
    expect(blockOf(bHost, ".remote-selection"), "the middle block carries no presence decoration").toBe(2);

    // One step further (the same class, at the seat's own lifetime): the peer disconnects. Its
    // presence leaves with it, everywhere, on the next paint -- there is no per-block state for
    // it to survive in.
    wire.disconnect("seat-a");
    selections = wire.latest();
    b.refresh();
    expect(painted(bHost), "a disconnected seat leaves no presence behind").toEqual([]);
    expect(caretAt(bHost)).toBe(0);
  } finally {
    b.destroy();
    bHost.remove(); bRail.remove();
  }
});

// ---------------------------------------------------------------------------------------
// Row 36 -- the composition seam. B1 (the echo gate wired to `sameSelectionFrames`, tested
// above `main.ts`'s SSE `selection` handler) narrows the refresh trigger; it does not remove
// it: a GENUINE peer selection change (one that changed) still repainted unconditionally, and a
// repaint mid-IME-composition is the hazard class that once minted a duplicate `PositionId`
// (war-stories.md, 2026-08-04). The fix routes that repaint through the SAME
// `PeerRenderBoundary` `peerArrived`/`writeArrived` already share, under a new name
// (`presenceArrived`) on the same `owed` state.
//
// This drives a REAL composition -- compositionstart, then the browser's own uncontrolled DOM
// mutation spliced in by hand (mount deliberately does not intercept composing input; jsdom
// does not simulate an IME -- this is `mount.composition.test.ts`'s own recipe, G-A1/G-A2/G-A3,
// reused here rather than invented) -- delivers a genuine (changed) presence frame through
// `liveSync.boundary.presenceArrived()`, the exact call `main.ts`'s SSE handler now makes, and
// checks the three things row 36 actually requires: the composition survives untouched, the
// owed repaint DRAINS (not drops) at compositionend, and the doc that results carries no
// duplicate PositionId in either seat.
test("row 36: a presence frame arriving mid-composition defers to the boundary, drains at compositionend, and mints no duplicate id", () => {
  const aHost = document.createElement("div");
  const bHost = document.createElement("div");
  const bRail = document.createElement("aside");
  document.body.append(aHost, bHost, bRail);

  const d0 = threeBlocks();
  const a: MountHandle = mount(aHost, d0, { agent: "seat-a" });
  const wire = channel();
  let selections: readonly RemoteSelection[] = [];
  let renderCount = 0;
  let storeDoc = d0;

  const b = mountConversation({
    agent: "seat-b", doc: d0, editorHost: bHost, railEl: bRail,
    extraDecorations: (dd) => remoteSelectionDecorations(dd, selections, "seat-b"),
  });

  // A minimal stand-in for main.ts's commit-scheduler: both `storeDoc` (the Store head) and
  // `pendingTxns` (seat B's own uncommitted-to-the-Store edits) are advanced by REPLAYING each
  // committed Transaction via `apply()` -- the same "integrate the specific op" shape
  // `client.commitLocal` uses in production -- rather than by substituting `a.getDoc()` or
  // `b.doc` wholesale. That distinction is load-bearing here (fix round 1, Important 2): a
  // whole-doc substitution from ONE seat's local view would silently discard whatever the
  // OTHER seat already landed, which is exactly the concurrency this test needs to survive
  // (seat A's real edit lands in the Store WHILE seat B is composing; both must still be
  // present after the drain).
  let pendingTxns: Transaction[] = [];
  b.onCommit((txn) => { pendingTxns.push(txn); });

  // The real assembly `main.ts` builds (live-sync.ts), not a stub: `b.isComposing()` is mount's
  // own composition gate (the ONE composition authority), and `presenceArrived` below is the
  // exact entry point main.ts's SSE `selection` handler now calls.
  const liveSync = createLiveSync({
    editor: { isComposing: () => b.isComposing(), setDoc: (d) => { renderCount++; b.setDoc(d); } },
    client: { get doc() { return storeDoc; } },
    scheduler: {
      pendingCount: () => pendingTxns.length,
      flush: () => { for (const t of pendingTxns) storeDoc = apply(storeDoc, t); pendingTxns = []; },
    },
  });
  a.onCommit((txn) => { storeDoc = apply(storeDoc, txn); liveSync.boundary.peerArrived(); });

  const putCaret = (node: Node, at: number): void => {
    const r = document.createRange();
    r.setStart(node, at);
    r.collapse(true);
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  };

  try {
    // Seat B starts a REAL composition in block 1 ("alpha"), caret after "al".
    const textNode = firstTextNode(bHost.querySelectorAll("p")[0]!);
    putCaret(textNode, 2);
    bHost.dispatchEvent(new Event("compositionstart"));
    expect(b.isComposing(), "compositionstart must flip the ONE composition authority").toBe(true);

    // The browser writes the composed glyphs into the DOM itself -- mount deliberately does
    // not intercept composing input (onInput bails on isComposition); jsdom does not simulate
    // an IME, so this is spliced in by hand, exactly as mount.composition.test.ts's G-A1 does.
    textNode.textContent = "alPQpha";
    putCaret(textNode, 4);

    // A REAL peer transaction lands in the Store WHILE seat B is composing (correctly deferred
    // by the untouched `peerArrived` path -- already covered by "clairvoyant cursor" above --
    // so `renderCount` stays 0 here too). This is what gives the render below actual content to
    // reconcile: `storeDoc` now genuinely differs from what seat B's screen shows. Without this,
    // `client.doc` would still be the SAME doc reference seat B was mounted with, and `setDoc`
    // on an unchanged reference is a proven no-op regardless of the composition gate (probed by
    // hand in packages/view-dom/src/refresh-selection-safe.test.ts's "clean setDoc" case) --
    // which is exactly why the ORIGINAL version of this test could not tell a correctly-deferred
    // repaint from one that would have been a no-op anyway.
    const charlieText = aHost.querySelectorAll("p")[2]!.firstChild!;
    const rangeA = document.createRange();
    rangeA.setStart(charlieText, 7); // end of "charlie"
    rangeA.collapse(true);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(rangeA);
    aHost.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "!", cancelable: true, bubbles: true }));
    expect(materialize(a.getDoc()), "seat A's own edit committed").toBe(" alpha bravo charlie!");
    expect(renderCount, "a genuine peer txn arriving mid-composition must also defer").toBe(0);

    // Move the shared jsdom Selection back onto seat B's own composed run -- seat A's insert
    // above moved it away, and seat B's own compositionend (below) needs it back at the
    // composed run's end to resolve correctly, exactly as a real browser would leave it.
    putCaret(textNode, 4);

    // A genuine peer presence frame: seat-a selects "bravo" -- a frame seat-b has never seen,
    // so `sameSelectionFrames` (main.ts's echo gate, upstream of this call) would already have
    // let it through as a real change.
    wire.post("seat-a", selectionFrame(a.getDoc(), 7, 12));
    selections = wire.latest();
    liveSync.boundary.presenceArrived();

    // REQUIREMENT 1 -- the composition SURVIVES. No repaint fired; one is owed instead. And,
    // concretely rather than only by callback count: the live, uncommitted glyphs the "browser"
    // wrote are still exactly where they were. A repaint reconciles every block against the
    // model (which has no idea the glyphs exist yet, but DOES now know about seat A's "!") and
    // would have erased them -- this is no longer a vacuous claim (fix round 1, Important 2):
    // `storeDoc` genuinely differs from seat B's screen at this point, so an unconditional
    // repaint has real content to reconcile against, and really would stomp the composed glyphs.
    expect(renderCount, "a presence frame repainted under an open composition").toBe(0);
    expect(liveSync.boundary.pending(), "a render must be owed, not silently skipped").toBe(true);
    expect(
      firstTextNode(bHost.querySelectorAll("p")[0]!).textContent,
      "the reconcile must not stomp the live IME session",
    ).toBe("alPQpha");

    // compositionend: the browser reports the final composed string, mount commits it as one
    // transaction. In production, `main.ts`'s own listener calls `scheduler.setComposing(false)`
    // FIRST -- which is what actually flushes the composed run into the Store -- THEN
    // `liveSync.compositionEnded()` drains any owed render. This fixture has no such scheduler
    // (its `flush` is the `pendingTxns`/`apply()` stand-in above, invoked from INSIDE
    // `compositionEnded()`'s own `drain()`), so it reaches the same end state -- composed run
    // folded before the render -- by a different, but equally legal, route: not a no-op, a
    // different mechanism for the same ordering guarantee.
    bHost.dispatchEvent(new CompositionEvent("compositionend", { data: "PQ" }));
    liveSync.compositionEnded();

    // REQUIREMENT 2 -- the deferred repaint is DRAINED, not dropped, and shows BOTH edits: seat
    // B's own just-composed run (flushed into the Store first, per `drain()`'s existing
    // pendingLocalEdits()/flush() contract) and seat A's earlier "!" (already in `storeDoc`).
    expect(renderCount, "the owed repaint must fire exactly once at compositionend").toBe(1);
    expect(liveSync.boundary.pending()).toBe(false);
    expect(materialize(b.doc), "both the composed run and the peer's edit reached the model").toBe(" alPQpha bravo charlie!");
    expect(painted(bHost), "the deferred presence frame is now on screen").toEqual(["bravo"]);

    // REQUIREMENT 3 -- row 36's actual damage is a duplicate PositionId, not a visual glitch.
    // `materialize` (packages/model/src/doc.ts) only ever returns text; the ids live on the
    // runs themselves (`doc.store.runs()`), which is what `zettel stat` reports on structurally.
    // A `TextRun` carries one `startId` for its WHOLE run (packages/model/src/runs.ts) -- each
    // character's id is `startId.counter + i` (the same derivation `ops.ts`/`sumtree.ts` use
    // internally) -- so a per-run id would silently miss a duplicate hiding inside a run; expand
    // to one id per character to check the same granularity `PositionId` itself is minted at.
    // RECURSES into an `IslandRun`'s slot Docs (each slot is itself a full Doc, e.g. a
    // comment-thread's body) so a duplicate minted inside a slot is not missed either --
    // `threeBlocks()` has no islands, so this fixture cannot exercise that branch, but the
    // helper's own claim ("no duplicate PositionId anywhere in the doc") should not be narrower
    // than what it actually checks.
    const ids = (d: Doc): string[] => {
      const out: string[] = [];
      for (const r of d.store.runs()) {
        if (r.kind === "text") {
          for (let i = 0; i < r.text.length; i++) out.push(`${r.startId.agent}:${r.startId.counter + i}`);
        } else {
          out.push(`${r.id.agent}:${r.id.counter}`);
          if (r.kind === "island") for (const slot of Object.values(r.slots)) out.push(...ids(slot));
        }
      }
      return out;
    };
    expect(new Set(ids(b.doc)).size, "no duplicate PositionId in the seat that composed").toBe(ids(b.doc).length);
    expect(new Set(ids(a.getDoc())).size, "no duplicate PositionId in the peer seat either").toBe(ids(a.getDoc()).length);
  } finally {
    a.destroy(); b.destroy();
    aHost.remove(); bHost.remove(); bRail.remove();
  }
});
