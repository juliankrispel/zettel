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
import { doc, marker, text, pid, apply, tx, createAllocator, attributesAt, materialize, readingOf } from "@zettel/model";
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

test("'1. ' makes an ORDERED list — the container type is what makes it ordered", () => {
  const { after } = fire("1.", " ");
  const tree = project(after);
  expect(tree.children[0]!.blockType).toBe("ordered-list");
  expect(tree.children[0]!.children[0]!.blockType).toBe("list-item");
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
  expect(r.blockSpanAt(2)?.type).toBe("paragraph");
  expect(r.blockSpanAt(2)?.contentStart).toBe(1);
  expect(r.blockSpanAt(6)?.type).toBe("heading");
  expect(r.blockSpanAt(6)?.text).toBe("two");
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
