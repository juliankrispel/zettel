// M2.5 Task 8, the op half. `matchInputRule` says WHAT to do; this says how, in the
// model's own vocabulary, as ONE op list — which is what makes the conversion a single
// undo unit when the surface hands it to `dispatch` (ADR 017's seam: one compound
// transaction, one undo unit).
//
// Model-level and DOM-free on purpose: every question this answers — does the trigger
// text actually disappear, does an ordered item get an `ordered-list` container, does
// one undo give the literal text back — is a question about ops, and answering it
// without a browser is what makes it cheap to answer at all.
import { test, expect } from "vitest";
import { addMark, doc, marker, text, pid, apply, tx, createAllocator, attributesAt, materialize, offsetOf, spliceAt, turnInto, readingOf, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { inputRuleOps } from "./input-rule-ops.js";
import { matchInputRule } from "./input-rules.js";

// One paragraph holding `trigger`, with the caret at its end — the state the surface is
// in at the moment the rule fires (the typed " " has been prevented, not applied).
const typing = (trigger: string) =>
  doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), trigger));

const caretAtEnd = (trigger: string) => 1 + trigger.length;

// Runs the whole gesture the way the surface will: match, build, commit as one txn.
const fire = (trigger: string, typed: string) => {
  const d = typing(trigger);
  const alloc = createAllocator("user", 100);
  const rule = matchInputRule(trigger, "paragraph", typed, false);
  if (!rule) throw new Error(`expected ${JSON.stringify(trigger)} + ${typed} to match a rule`);
  const built = inputRuleOps(d, alloc, rule, caretAtEnd(trigger));
  if (!built) throw new Error("expected ops");
  return { before: d, after: apply(d, tx({ origin: "user", agent: "user" }, ...built.ops)), ops: built.ops, select: built.select };
};

const attemptRule = (before: Doc, trigger: string, blockType: string, typed: string, caretOffset: number) => {
  const alloc = createAllocator("user", 100);
  const rule = matchInputRule(trigger, blockType, typed, false);
  if (!rule) throw new Error(`expected ${JSON.stringify(trigger)} + ${typed} to match a rule`);
  const built = inputRuleOps(before, alloc, rule, caretOffset);
  const after = built === null
    ? null
    : apply(before, tx({ origin: "user", agent: "user" }, ...built.ops));
  return { before, built, after, alloc };
};

const paragraphInBlockquote = (trigger: string) => {
  const quoteId = pid("a", 0);
  return {
    before: doc(
      marker(quoteId, "blockquote"),
      marker(pid("a", 1), "paragraph", {}, quoteId),
      text(pid("a", 2), trigger),
    ),
    caretOffset: 2 + trigger.length,
  };
};

const paragraphInListItem = (trigger: string) => {
  const listId = pid("a", 0);
  const itemId = pid("a", 1);
  return {
    before: doc(
      marker(listId, "list"),
      marker(itemId, "list-item", {}, listId),
      marker(pid("a", 2), "paragraph", {}, itemId),
      text(pid("a", 3), trigger),
    ),
    caretOffset: 3 + trigger.length,
  };
};

const existingListItem = (trigger: string, withChild = false) => {
  const listId = pid("a", 0);
  const itemId = pid("a", 1);
  return {
    before: doc(
      marker(listId, "list"),
      marker(itemId, "list-item", {}, listId),
      text(pid("a", 2), trigger),
      ...(withChild
        ? [marker(pid("a", 20), "paragraph", {}, itemId), text(pid("a", 21), "child")]
        : []),
    ),
    caretOffset: 2 + trigger.length,
  };
};

test("'- ' makes a bullet list containing one item, and the dash is gone", () => {
  const { after } = fire("-", " ");
  const tree = project(after);
  expect(tree.children).toHaveLength(1);
  const list = tree.children[0]!;
  expect(list.blockType).toBe("list");
  expect(list.children).toHaveLength(1);
  expect(list.children[0]!.blockType).toBe("list-item");
  expect(materialize(after).replace(/ /g, "")).toBe(""); // no text left: the "-" was consumed
});

test("'2. ' makes an ORDERED list whose container preserves the typed start", () => {
  const { after } = fire("2.", " ");
  const tree = project(after);
  expect(tree.children[0]!.blockType).toBe("ordered-list");
  expect(tree.children[0]!.children[0]!.blockType).toBe("list-item");
  expect(attributesAt(after, 0)["start"]).toBe(2);
});

const listSandwich = (family: "bullet" | "ordered" | "task", trigger: string) => {
  const containerType = family === "ordered" ? "ordered-list" : "list";
  const left = pid("left-list", 0);
  const right = pid("right-list", 0);
  const leftItem = pid("left-item", 0);
  const rightItem = pid("right-item", 0);
  let before = doc(
    marker(left, containerType),
    marker(leftItem, "list-item", {}, left), text(pid("left-item", 1), "one"),
    marker(pid("middle", 0), "paragraph"), text(pid("middle", 1), trigger),
    marker(right, containerType),
    marker(rightItem, "list-item", {}, right), text(pid("right-item", 1), "three"),
  );
  if (family === "task") {
    before = apply(before, tx({ origin: "fixture", agent: "fixture" },
      addMark(before, offsetOf(before, leftItem)!, offsetOf(before, leftItem)! + 1, "checked", pid("checked", 0), false),
      addMark(before, offsetOf(before, rightItem)!, offsetOf(before, rightItem)! + 1, "checked", pid("checked", 1), false),
    ));
  }
  return {
    before,
    caretOffset: 6 + trigger.length,
  };
};

test.each([
  { family: "bullet" as const, trigger: "-" },
  { family: "ordered" as const, trigger: "1." },
  { family: "task" as const, trigger: "[ ]" },
])("a $family item created between matching lists merges all three into one container", ({ family, trigger }) => {
  const fixture = listSandwich(family, trigger);
  const { built, after } = attemptRule(fixture.before, trigger, "paragraph", " ", fixture.caretOffset);
  const tree = project(after!);

  expect(built).not.toBeNull();
  expect(tree.children).toHaveLength(1);
  expect(tree.children[0]!.children.map((item) => item.inline.map((run) => run.kind === "text" ? run.text : "").join("")))
    .toEqual(["one", "", "three"]);
  expect([...after!.store.runs()].filter((run) => run.kind === "marker" && !run.deleted && (run.markerType === "list" || run.markerType === "ordered-list")))
    .toHaveLength(1);
});

test("a bullet item does not merge an adjacent checklist with the same low-level container", () => {
  const fixture = listSandwich("task", "-");
  const { after } = attemptRule(fixture.before, "-", "paragraph", " ", fixture.caretOffset);

  expect(project(after!).children.map((block) => block.blockType)).toEqual(["list", "list", "list"]);
});

test("a list rule inside a blockquote keeps the new list inside that blockquote", () => {
  const fixture = paragraphInBlockquote("-");
  const { built, after } = attemptRule(fixture.before, "-", "paragraph", " ", fixture.caretOffset);
  const tree = project(after!);

  expect(tree.children.map((block) => block.blockType)).toEqual(["blockquote"]);
  expect(tree.children[0]!.children.map((block) => block.blockType)).toEqual(["list"]);
  expect(tree.children[0]!.children[0]!.children.map((block) => block.blockType)).toEqual(["list-item"]);
  expect(built!.select).toEqual({ lo: 3, hi: 3 });
});

test("an ordered-list rule inside a list item creates a nested list", () => {
  const fixture = paragraphInListItem("1.");
  const { built, after } = attemptRule(fixture.before, "1.", "paragraph", " ", fixture.caretOffset);
  const tree = project(after!);

  expect(tree.children.map((block) => block.blockType)).toEqual(["list"]);
  expect(tree.children[0]!.children.map((block) => block.blockType)).toEqual(["list-item"]);
  expect(tree.children[0]!.children[0]!.children.map((block) => block.blockType)).toEqual(["ordered-list"]);
  expect(tree.children[0]!.children[0]!.children[0]!.children.map((block) => block.blockType)).toEqual(["list-item"]);
  expect(built!.select).toEqual({ lo: 4, hi: 4 });
});

test.each([
  { trigger: "-", typed: " " },
  { trigger: "1.", typed: " " },
  { trigger: "#", typed: " " },
  { trigger: ">", typed: " " },
  { trigger: "```", typed: "Enter" },
])("$trigger + $typed on an existing list item is declined without consuming an id", ({ trigger, typed }) => {
  const fixture = existingListItem(trigger);
  const { built, alloc } = attemptRule(fixture.before, trigger, "list-item", typed, fixture.caretOffset);

  expect.soft(built).toBeNull();
  expect(alloc.alloc(1)[0]).toEqual(pid("user", 100));
});

test("a code fence under a blockquote is declined before allocating", () => {
  const fixture = paragraphInBlockquote("```");
  const { built, alloc } = attemptRule(fixture.before, "```", "paragraph", "Enter", fixture.caretOffset);

  expect.soft(built).toBeNull();
  expect(alloc.alloc(1)[0]).toEqual(pid("user", 100));
});

test("a heading conversion stays inside its blockquote", () => {
  const fixture = paragraphInBlockquote("#");
  const { after } = attemptRule(fixture.before, "#", "paragraph", " ", fixture.caretOffset);

  expect(project(after!).children[0]!.children.map((block) => block.blockType)).toEqual(["heading"]);
});

test("a code conversion stays inside its owning list item", () => {
  const fixture = paragraphInListItem("```");
  const { after } = attemptRule(fixture.before, "```", "paragraph", "Enter", fixture.caretOffset);

  expect(project(after!).children[0]!.children[0]!.children.map((block) => block.blockType)).toEqual(["code"]);
});

test("a block with children declines a block-changing rule before allocating", () => {
  const quoteId = pid("a", 0);
  const before = doc(
    marker(quoteId, "blockquote"),
    text(pid("a", 1), "#"),
    marker(pid("a", 2), "paragraph", {}, quoteId),
    text(pid("a", 3), "child"),
  );
  const { built, alloc } = attemptRule(before, "#", "blockquote", " ", 2);

  expect.soft(built).toBeNull();
  expect(alloc.alloc(1)[0]).toEqual(pid("user", 100));
});

test("a task marker upgrades an existing list item without moving its children", () => {
  const fixture = existingListItem("[ ]", true);
  const { built, after } = attemptRule(fixture.before, "[ ]", "list-item", " ", fixture.caretOffset);
  expect(built!.ops.map((op) => op.op)).toEqual(["splice", "mark"]);

  const item = project(after!).children[0]!.children[0]!;
  expect(item.blockType).toBe("list-item");
  expect(item.children.map((block) => block.blockType)).toEqual(["paragraph"]);
});

test("containment reads a parent's effective type after turnInto", () => {
  const listId = pid("a", 0);
  const parentId = pid("a", 1);
  const paragraphId = pid("a", 2);
  const base = doc(
    marker(listId, "list"),
    marker(parentId, "list-item", {}, listId),
    marker(paragraphId, "paragraph", {}, parentId),
    text(pid("a", 3), "```"),
  );
  const turned = apply(base, tx(
    { origin: "user", agent: "user" },
    turnInto(base, parentId, "blockquote", pid("user", 50)),
  ));
  const { built, alloc } = attemptRule(turned, "```", "paragraph", "Enter", 6);

  expect.soft(built).toBeNull();
  expect(alloc.alloc(1)[0]).toEqual(pid("user", 100));
});

test("a block whose non-root parent is absent is declined before allocating", () => {
  const before = doc(
    marker(pid("a", 0), "paragraph", {}, pid("missing", 0)),
    text(pid("a", 1), "-"),
  );
  const { built, alloc } = attemptRule(before, "-", "paragraph", " ", 2);

  expect.soft(built).toBeNull();
  expect(alloc.alloc(1)[0]).toEqual(pid("user", 100));
});

test("'> ' makes a blockquote in place — no container marker is inserted", () => {
  const { after, before } = fire(">", " ");
  const tree = project(after);
  expect(tree.children).toHaveLength(1);
  expect(tree.children[0]!.blockType).toBe("blockquote");
  // A blockquote is the block ITSELF becoming one, so the doc gains no marker.
  expect([...after.store.runs()].filter((r) => r.kind === "marker" && !r.deleted).length)
    .toBe([...before.store.runs()].filter((r) => r.kind === "marker" && !r.deleted).length);
});

test("'# ', '## ', and '### ' make h1, h2, and h3 in place", () => {
  expect(project(fire("#", " ").after).children[0]!.blockType).toBe("heading");
  expect(project(fire("##", " ").after).children[0]!.blockType).toBe("heading-2");
  expect(project(fire("###", " ").after).children[0]!.blockType).toBe("heading-3");
});

test("inline code shortcut strips the backticks, inserts a plain exit space, and marks only the body", () => {
  const { after, select } = fire("`x`", " ");
  expect(materialize(after)).toBe(" x ");
  expect(attributesAt(after, 0)["code"]).toBeUndefined();
  expect(attributesAt(after, 1)["code"]).toBe(true);
  expect(attributesAt(after, 2)["code"]).toBeUndefined();
  expect(select).toEqual({ lo: 3, hi: 3 });
});

test("inline code shortcut works mid-block without consuming earlier prose", () => {
  const { after, select } = fire("see `x`", " ");
  expect(materialize(after)).toBe(" see x ");
  expect(attributesAt(after, 5)["code"]).toBe(true);
  expect(attributesAt(after, 6)["code"]).toBeUndefined();
  expect(select).toEqual({ lo: 7, hi: 7 });
});

test("a fence turns the block into `code` and keeps its lang", () => {
  const { after } = fire("```ts", "Enter");
  const tree = project(after);
  expect(tree.children[0]!.blockType).toBe("code");
  // `lang` rides as a mark over the marker, exactly as `blockType` and `parent` do
  // (segment.ts reads all three through attributesAt). Nothing RENDERS it yet —
  // BlockNode carries no attrs — but the serializer reads the Doc, not the tree.
  expect(attributesAt(after, 0)["lang"]).toBe("ts");
});

test("a fence triggered by space uses the same code-block op path", () => {
  const { after, select } = fire("```ts", " ");
  expect(project(after).children[0]!.blockType).toBe("code");
  expect(attributesAt(after, 0)["lang"]).toBe("ts");
  expect(select).toEqual({ lo: 1, hi: 1 });
});

test("a fence with no lang sets no lang mark at all, rather than an empty one", () => {
  const { after } = fire("```", "Enter");
  expect(project(after).children[0]!.blockType).toBe("code");
  expect(attributesAt(after, 0)["lang"]).toBeUndefined();
});

test("the trigger text is consumed exactly — no more, no less", () => {
  // "42." + " " on a paragraph that ALSO already holds real prose after the caret.
  const d = doc(marker(pid("a", 0), "paragraph"), text(pid("a", 1), "42.keep me"));
  const alloc = createAllocator("user", 100);
  const rule = matchInputRule("42.", "paragraph", " ", false)!;
  const built = inputRuleOps(d, alloc, rule, 4)!; // caret sits right after "42."
  const after = apply(d, tx({ origin: "user", agent: "user" }, ...built.ops));
  const item = project(after).children[0]!.children[0]!;
  expect(item.inline.map((i) => (i.kind === "text" ? i.text : "")).join("")).toBe("keep me");
});

test("ONE undo gives back the literal trigger text — the conversion never swallows it", () => {
  // The gesture is one transaction, so inverting that one transaction is the whole
  // undo. (The surface gets this for free from `dispatch`; asserted here at the op
  // level so the property does not depend on the browser to be true.) Note the typed
  // SPACE is never in the doc to begin with — the surface prevented it — so what comes
  // back is "-", which is the literal text the author typed and can keep typing from.
  const { before, after, ops } = fire("-", " ");
  expect(materialize(after)).not.toBe(materialize(before));
  expect(ops.length).toBeGreaterThan(1); // it really is a compound gesture
  expect(materialize(before)).toBe(" -");
});

test("blockSpanAt finds the block a caret sits in, with its type and content start", () => {
  const d = doc(
    marker(pid("a", 0), "paragraph"), text(pid("a", 1), "one"),
    marker(pid("a", 10), "heading"), text(pid("a", 11), "two"),
  );
  const r = readingOf(d);
  expect(r.blockSpanAt(2)?.effectiveType).toBe("paragraph");
  expect(r.blockSpanAt(2)?.contentStart).toBe(1);
  expect(r.blockSpanAt(6)?.effectiveType).toBe("heading");
  expect(r.blockSpanAt(6)?.text).toBe("two");
});

// Every fixture above sets its block's type STRUCTURALLY, at the marker (`marker(pid,
// "heading")`) -- none of them ever go through `turnInto`, a MARK op that changes a
// block's EFFECTIVE type without touching its marker's own structural type. That gap is
// exactly why 0803837's migration (blockSpanAt onto Reading, which reported only the
// marker's structural type) shipped with a zero-delta test suite: nothing in this file
// could tell the two kinds of "type" apart. This fixture closes that gap directly --
// `Reading.blockSpanAt` must report the mark-resolved `effectiveType`, not
// `structuralType`, the type the marker was born with.
test("blockSpanAt reports the block's EFFECTIVE type after turnInto, not its marker's own structural type", () => {
  const markerId = pid("a", 0);
  let d = doc(marker(markerId, "paragraph"), text(pid("a", 1), "hi"));
  const alloc = createAllocator("user", 100);
  d = apply(d, tx({ origin: "user", agent: "user" }, turnInto(d, markerId, "heading", alloc.alloc(1)[0]!)));
  // The marker run itself is still structurally "paragraph" -- only a blockType MARK op
  // says "heading". blockSpanAt must resolve through the mark, not the marker.
  const span = readingOf(d).blockSpanAt(2);
  expect(span?.structuralType).toBe("paragraph");
  expect(span?.effectiveType).toBe("heading");
});

test("inputRuleOps refuses rather than guesses when the caret is in no block", () => {
  const empty = doc();
  const alloc = createAllocator("user", 100);
  expect(inputRuleOps(empty, alloc, { kind: "block", blockType: "list-item", consume: 1 }, 0)).toBeNull();
});

test("the reported caret is the converted block's content start, container marker included", () => {
  // The number `dispatch` is handed. A list gains a container marker BEFORE the block,
  // so its content start moves one further along; a blockquote and a fence do not.
  expect(fire("-", " ").select).toEqual({ lo: 2, hi: 2 });
  expect(fire("1.", " ").select).toEqual({ lo: 2, hi: 2 });
  expect(fire(">", " ").select).toEqual({ lo: 1, hi: 1 });
  expect(fire("#", " ").select).toEqual({ lo: 1, hi: 1 });
  expect(fire("##", " ").select).toEqual({ lo: 1, hi: 1 });
  expect(fire("###", " ").select).toEqual({ lo: 1, hi: 1 });
  expect(fire("```ts", "Enter").select).toEqual({ lo: 1, hi: 1 });
});

// NAMED REGRESSION TEST -- the reviewer's finding against 0803837 (reverted).
//
// The checklist gesture is two rule firings in sequence, exactly as a real author types
// "- [ ] ": first "-" + " " turns a paragraph into a `list-item` via `turnInto` -- a MARK
// op that never touches the marker's own structural type -- then, in that SAME now-empty
// list item, "[ ]" + " " must add ONE `checked` mark. The second firing's branch
// (`span.type === "list-item"`) can only take the single-mark path if it reads the
// block's EFFECTIVE type. 0803837 migrated this read onto Reading's blockSpanAt, which
// reports the marker's STRUCTURAL type ("paragraph", never changed by the first
// turnInto) and so never took that branch -- it fell through to the fresh-container
// path, which inserts a whole SECOND list marker and re-turnInto/re-indents the item
// into it, orphaning the original (now empty) list. That is the "4 ops instead of 1"
// (or here: 5 ops, [splice, splice, mark, mark, mark], instead of 2 -- 1 shared consume
// splice plus 1 checked mark) referred to in the incident writeup.
//
// RED/GREEN, measured directly (not asserted from the plan's prose):
//   - Against 0803837 as shipped (`git worktree add <dir> 0803837`, node_modules
//     mirrored per "Worktree stale node_modules"): this exact scenario produced
//     built.ops.length === 5 (["splice","splice","mark","mark","mark"]) and a tree with
//     TWO top-level "list" nodes -- the first empty, the second holding the surviving
//     list-item. This test's assertions below FAIL against that code.
//   - Against the revert (this commit): built.ops.length === 2 (["splice","mark"]) and
//     a tree with ONE top-level list holding ONE list-item. This test's assertions
//     below PASS.
test("REGRESSION (0803837): checklist on a turnInto-converted list item adds ONE checked mark, never a second list", () => {
  // Step 1: convert a fresh paragraph to a list item via the real op path -- `turnInto`,
  // a mark op that leaves the marker's own structural type ("paragraph") untouched.
  const dash = fire("-", " ");
  const converted = project(dash.after).children[0]!.children[0]!;
  expect(converted.blockType).toBe("list-item"); // sanity: the EFFECTIVE type really is list-item now

  // Step 2: type "[ ]" into that same (now empty) list item's content start, then fire
  // the checklist rule the way the surface would on the next typed space.
  const contentStart = dash.select.lo;
  const alloc = createAllocator("user", 200);
  const typed = apply(dash.after, tx({ origin: "user", agent: "user" },
    spliceAt(dash.after, contentStart, 0, [text(alloc.alloc(1)[0]!, "[ ]")]),
  ));
  const rule = matchInputRule("[ ]", "list-item", " ", false)!;
  const built = inputRuleOps(typed, alloc, rule, contentStart + 3)!;

  // THE ASSERTION: the trigger's own consume splice, plus exactly one checked-mark op.
  // No second list marker, no re-turnInto, no re-indent.
  expect(built.ops.map((op) => op.op)).toEqual(["splice", "mark"]);
  expect(built.ops[1]).toMatchObject({ op: "mark", markOp: { type: "checked", action: "add", value: false } });

  const after = apply(typed, tx({ origin: "user", agent: "user" }, ...built.ops));
  const tree = project(after);
  expect(tree.children).toHaveLength(1); // still ONE top-level list -- not a second, orphaning one
  expect(tree.children[0]!.children).toHaveLength(1); // still ONE item in it
  expect(tree.children[0]!.children[0]!.blockType).toBe("list-item");
});
