import { describe, expect, test } from "vitest";
import {
  apply,
  attributesAt,
  createDoc,
  createSchema,
  defineBlock,
  defineMark,
  marker,
  materialize,
  pid,
  positionCount,
  spliceAt,
  sumTree,
  text,
  tx,
} from "@zettel/model";
import { createSession } from "./session.js";
import { markAt, toggleMark, split, insertText } from "./commands.js";

const para = defineBlock("text");
const strong = defineMark("strong", { expands: true });
const schema = createSchema({ name: "core-test", version: 1, textBlock: "text", use: [para, strong] });

const emptyDoc = (peer = "a") => createDoc(sumTree([marker(pid(peer, 0), "text")]));

describe("EditingSession (DOM-free headless core)", () => {
  test("type, selectAll, toggleMark, undo, redo all work headlessly with zero DOM", () => {
    const s = createSession({ doc: emptyDoc("a"), schema, peer: "a" });
    s.type("hello");
    expect(materialize(s.getDoc())).toBe(" hello");
    expect(s.selectionOffsets()).toEqual({ from: 6, to: 6 });

    s.selectAll();
    expect(s.selectionOffsets()).toEqual({ from: 1, to: 6 });
    expect(s.run(toggleMark(strong))).toBe(true);
    expect(attributesAt(s.getDoc(), 2)["strong"]).toBe(true);

    // Undo un-bolds and restores the [1, 6) selection
    expect(s.undo()).toBe(true);
    expect(attributesAt(s.getDoc(), 2)["strong"]).toBeUndefined();
    expect(s.selectionOffsets()).toEqual({ from: 1, to: 6 });

    // Redo re-applies bold and restores [1, 6)
    expect(s.redo()).toBe(true);
    expect(attributesAt(s.getDoc(), 2)["strong"]).toBe(true);
    expect(s.selectionOffsets()).toEqual({ from: 1, to: 6 });
  });

  test("pending marks arm at cursor, apply to next typed text, and clear when selection moves", () => {
    const s = createSession({ doc: emptyDoc("a"), schema, peer: "a" });
    s.type("hi ");
    expect(s.run(toggleMark(strong))).toBe(true);
    expect(markAt(s.state()!, strong)).toBe(true);

    s.type("there");
    expect(materialize(s.getDoc())).toBe(" hi there");
    expect(attributesAt(s.getDoc(), 2)["strong"]).toBeUndefined(); // 'i'
    expect(attributesAt(s.getDoc(), 5)["strong"]).toBe(true);      // 'h' in "there"

    // Disarm at cursor and verify typed text does not inherit strong
    expect(s.run(toggleMark(strong))).toBe(true);
    expect(markAt(s.state()!, strong)).toBe(false);
    s.type("!");
    expect(attributesAt(s.getDoc(), 9)["strong"]).toBeUndefined();
  });

  test("anchor-backed undo selection shifts cleanly across concurrent remote inserts (no raw-offset drift)", () => {
    const base = createDoc(sumTree([marker(pid("seed", 0), "text"), text(pid("seed", 1), "ab world")]));
    const a = createSession({ doc: base, schema, peer: "a" });

    // Peer A selects "wor" [4, 7) and replaces it with "X"
    a.setSel({ lo: 4, hi: 7 });
    a.type("X");
    expect(materialize(a.getDoc())).toBe(" ab Xld");
    expect(a.selectionOffsets()).toEqual({ from: 5, to: 5 });

    // Peer B concurrently inserts "PREFIX " (+7 positions) at offset 1 (before "ab", strictly before A's edit)
    const remoteTxn = tx(
      { origin: "user", peer: "b", clock: 1 },
      spliceAt(base, 1, 0, [text(pid("b", 10), "PREFIX ")]),
    );
    expect(a.applyExternal(remoteTxn)).toBe(true);
    expect(materialize(a.getDoc())).toBe(" PREFIX ab Xld");
    // Live caret followed its anchor past "PREFIX "
    expect(a.selectionOffsets()).toEqual({ from: 12, to: 12 });

    // Peer A undoes its "wor" -> "X" replacement.
    // Because undo selection is anchor-backed (not raw offsets [4, 7)), it resolves to [11, 14) ("wor")!
    expect(a.undo()).toBe(true);
    expect(materialize(a.getDoc())).toBe(" PREFIX ab world");
    expect(a.selectionOffsets()).toEqual({ from: 11, to: 14 });

    // Peer A redoes: caret resolves to offset 12 (right after "X"), NOT stale offset 5!
    expect(a.redo()).toBe(true);
    expect(materialize(a.getDoc())).toBe(" PREFIX ab Xld");
    expect(a.selectionOffsets()).toEqual({ from: 12, to: 12 });
  });

  test("markAt() reads cursor mark inheritance without allocating live PositionIds", () => {
    const s = createSession({ doc: emptyDoc("a"), schema, peer: "a" });
    s.type("abc");
    const nextBefore = s.alloc.alloc(1)[0]!.counter;
    const state = s.state()!;
    for (let i = 0; i < 50; i++) {
      expect(markAt(state, strong)).toBe(false);
    }
    const nextAfter = s.alloc.alloc(1)[0]!.counter;
    // Exactly 1 step between the two manual alloc() calls — 50 markAt() calls burned 0 ids!
    expect(nextAfter).toBe(nextBefore + 1);
  });

  test("split, select, dispatch, and onCommit/subscribe work headlessly", () => {
    const s = createSession({ doc: emptyDoc("a"), schema, peer: "a" });
    const commits: string[] = [];
    let notifies = 0;
    const unCommit = s.onCommit((_txn, meta) => commits.push(meta.origin));
    const unSub = s.subscribe(() => { notifies++; });

    s.type("ab");
    s.setSel({ lo: 2, hi: 2 });
    expect(s.run((st) => split(st))).toBe(true);
    expect(materialize(s.getDoc())).toBe(" a b");
    expect(commits).toEqual(["edit", "edit"]);
    expect(notifies).toBe(2);

    const st = s.state()!;
    expect(s.run((cur) => cur.selection.kind === "cursor" ? insertText(cur, cur.selection.block, 0, "!") : null)).toBe(true);
    expect(materialize(s.getDoc())).toBe(" a !b");

    // dispatch commits as its own undo unit
    s.dispatch(spliceAt(s.getDoc(), positionCount(s.getDoc()), 0, [text(pid("ext", 1), "Z")]), { select: { lo: positionCount(s.getDoc()) + 1, hi: positionCount(s.getDoc()) + 1 } });
    expect(materialize(s.getDoc())).toBe(" a !bZ");
    expect(commits.at(-1)).toBe("dispatch");

    s.undo();
    expect(materialize(s.getDoc())).toBe(" a !b");
    expect(commits.at(-1)).toBe("undo");

    // Peer sync convergence check
    const peerDoc = apply(emptyDoc("a"), tx({ origin: "user", peer: "c", clock: 1 }, spliceAt(emptyDoc("a"), 1, 0, [text(pid("c", 1), "hi")])));
    expect(positionCount(peerDoc)).toBe(3);

    unCommit();
    unSub();
    expect(st.selection.kind).toBe("cursor");
  });
});
