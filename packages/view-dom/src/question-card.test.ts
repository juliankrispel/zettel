// @vitest-environment jsdom
//
// Task 5 (question cards): a list-item carrying the mark `kind=question` renders, with its
// nested option list, as a card. Ruled shape (2026-08-17): outer list > question list-item
// (kind=question lives here) > nested list > two option list-items -- two hops. See
// .superpowers/sdd/2026-08-15-question-cards/task-5-brief.md.
import { expect, test } from "vitest";
import { addMark, applyOp, doc, marker, offsetOf, pid, retireMark, spliceAt, text, type Doc, type MarkOp, type PositionId } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "./render.js";
import { reconcile } from "./reconcile.js";

const SKELETON = "s";
const DEFAULT_ASKER = "asker";

interface MarkSpec {
  readonly target: "question" | "option1" | "option2";
  readonly type: string;
  readonly value: unknown;
  readonly agent: string;
}

// THE ONE HELPER every POSITIVE fixture below is built from, so "identical structure" between
// them is a FACT this file enforces by construction, not a claim repeated in each test. Ruled
// shape: outer list > question list-item > nested list > two option list-items. The NEGATIVE
// arm, below, deliberately does NOT use this helper -- see its own comment for why.
//
// `neighborText`, when given, prepends an ORDINARY paragraph before the question -- for the
// fix-round-1 reconcile-survival tests below, which need something to edit that is NOT the
// question subtree, to prove the card survives a reconcile that changes something else in the
// document. It does not touch the card's own shape, so it doesn't compromise the "one helper,
// identical structure" property above -- every existing (no-neighbor) fixture is unaffected.
const questionDoc = (marks: readonly MarkSpec[] = [], askerAgent: string = DEFAULT_ASKER, neighborText?: string): Doc => {
  const neighbor = neighborText === undefined
    ? []
    : [marker(pid(SKELETON, 100), "paragraph"), text(pid(SKELETON, 101), neighborText)];
  let d: Doc = doc(
    ...neighbor,
    marker(pid(SKELETON, 0), "list"),
    marker(pid(askerAgent, 1), "list-item", {}, pid(SKELETON, 0)),
    text(pid(SKELETON, 2), "Ship it now, or wait?"),
    marker(pid(SKELETON, 3), "list", {}, pid(askerAgent, 1)),
    marker(pid(SKELETON, 4), "list-item", {}, pid(SKELETON, 3)),
    text(pid(SKELETON, 5), "Ship now"),
    marker(pid(SKELETON, 6), "list-item", {}, pid(SKELETON, 3)),
    text(pid(SKELETON, 7), "Wait a week"),
  );
  const targetId = (t: MarkSpec["target"]): PositionId =>
    t === "question" ? pid(askerAgent, 1) : t === "option1" ? pid(SKELETON, 4) : pid(SKELETON, 6);
  let n = 0;
  for (const m of marks) {
    const off = offsetOf(d, targetId(m.target));
    if (off === null) throw new Error(`questionDoc: ${m.target} marker not found`);
    d = applyOp(d, addMark(d, off, off + 1, m.type, pid(m.agent, n++), m.value));
  }
  return d;
};

const docWithMark = (type: string, value: unknown): Doc =>
  questionDoc([{ target: "question", type, value, agent: "mark" }]);

const docWithMarks = (pairs: readonly (readonly [string, unknown])[]): Doc =>
  questionDoc(pairs.map(([type, value]) => ({ target: "question" as const, type, value, agent: "mark" })));

const docWithSecondOptionRecommended = (): Doc => questionDoc([
  { target: "question", type: "kind", value: "question", agent: "mark" },
  { target: "option2", type: "recommended", value: true, agent: "mark" },
]);

const docRuledBy = (askerAgent: string, rulerAgent: string): Doc => questionDoc([
  { target: "question", type: "kind", value: "question", agent: "mark" },
  { target: "question", type: "status", value: "decided", agent: "mark" },
  { target: "option1", type: "chosen", value: true, agent: rulerAgent },
], askerAgent);

// THE NEGATIVE ARM'S FIXTURE IS NOT A SYNTHETIC NEAR-MISS. Under the ruled shape, "identical
// structure without the mark" is ANY nested list -- so this is what stands between every
// bulleted list in every record and becoming a card. Lifted from a real record in this repo
// (docs/m3-scout-findings.md:20-22, the M3 scout findings doc describing inversion.ts's two
// recovery mechanisms -- content paraphrased plain for a bare text run, but the structure and
// subject are genuinely unrelated to questions/decisions), NOT built by stripping the mark off
// a question fixture, and deliberately NOT sharing `questionDoc` above. A fixture built to be
// a non-question tests the fixture; a list that was never about questions tests the rule. If a
// later "tidy-up" folds this onto `questionDoc`, it silently turns this arm back into a
// fixture-test -- don't.
const ordinaryNestedListFromARealRecord = (): Doc => doc(
  marker(pid(SKELETON, 0), "list"),
  marker(pid(SKELETON, 1), "list-item", {}, pid(SKELETON, 0)),
  text(pid(SKELETON, 2), "inversion.ts -- the two recovery mechanisms:"),
  marker(pid(SKELETON, 3), "list", {}, pid(SKELETON, 1)),
  marker(pid(SKELETON, 4), "list-item", {}, pid(SKELETON, 3)),
  text(
    pid(SKELETON, 5),
    "invertIntent (path A, trusted beforeinput): maps DOM selection to model live offset via " +
    "the block-id anchor to spliceAt. Used outside composition.",
  ),
  marker(pid(SKELETON, 6), "list-item", {}, pid(SKELETON, 3)),
  text(
    pid(SKELETON, 7),
    "reconcileBlock (path B, IME-safe): diffs the block's new DOM text against the model's " +
    "block text and emits a minimal spliceAt. Used during and after composition.",
  ),
);

test("a block marked kind=question renders as a card", () => {
  const d = docWithMark("kind", "question");
  const { root } = render(d, project(d));
  expect(root.querySelector("[data-z-question]")).not.toBeNull();
  expect(root.querySelectorAll("[data-z-option-tap]")).toHaveLength(2);
});

// THE NEGATIVE ARM IS THE WHOLE GATE. Without it this file proves only that lists render.
test("the IDENTICAL structure without the mark renders as ordinary blocks", () => {
  const d = ordinaryNestedListFromARealRecord(); // never was a question
  const { root } = render(d, project(d));
  expect(root.querySelector("[data-z-question]")).toBeNull();
  expect(root.querySelectorAll("[data-z-option-tap]")).toHaveLength(0);
});

test("a question with no status mark renders as open", () => {
  const d = docWithMark("kind", "question"); // no status mark at all
  const { root } = render(d, project(d));
  expect(root.querySelector("[data-z-question]")?.getAttribute("data-z-question")).toBe("open");
});

test("status=decided renders as decided", () => {
  const d = docWithMarks([["kind", "question"], ["status", "decided"]]);
  const { root } = render(d, project(d));
  expect(root.querySelector("[data-z-question]")?.getAttribute("data-z-question")).toBe("decided");
});

test("a recommendation is labeled without changing the author's option order", () => {
  // Marked on the SECOND option in document order: presentation must not silently reorder prose.
  const d = docWithSecondOptionRecommended();
  const { root } = render(d, project(d));
  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  expect(options.map((option) => option.getAttribute("data-z-recommended"))).toEqual([null, "true"]);
  expect(options.map((option) => option.textContent)).toEqual([
    expect.stringContaining("Ship now"),
    expect.stringMatching(/recommended.*wait a week/i),
  ]);
});

test("an open card exposes visible, named choice and Other controls", () => {
  const d = docWithMark("kind", "question");
  const { root } = render(d, project(d));
  const choices = [...root.querySelectorAll<HTMLButtonElement>('[data-z-option-tap="true"]')];
  expect(choices.map((button) => button.textContent)).toEqual(["Choose", "Choose"]);
  expect(choices.map((button) => button.getAttribute("aria-pressed"))).toEqual(["false", "false"]);
  expect(root.querySelector<HTMLButtonElement>('[data-z-question-other="true"]')?.textContent).toBe("Other…");
});

test("a decided card names the winner and offers an explicit re-answer", () => {
  const d = docRuledBy("cc/asker", "julian");
  const { root } = render(d, project(d));
  const choices = [...root.querySelectorAll<HTMLButtonElement>('[data-z-option-tap="true"]')];
  expect(choices.map((button) => button.textContent)).toEqual(["Chosen", "Choose instead"]);
  expect(choices.map((button) => button.getAttribute("aria-pressed"))).toEqual(["true", "false"]);
  expect(choices[0]!.disabled).toBe(true);
  expect(choices[1]!.disabled).toBe(false);
});

// THE HANDS. Both are read from ids in the record, never from anything ambient.
test("the card shows the asker's hand, and once decided the choosing hand", () => {
  const d = docRuledBy("cc/asker", "julian");
  const { root } = render(d, project(d));
  expect(root.querySelector("[data-z-question-asked]")?.textContent).toContain("cc/asker");
  expect(root.querySelector("[data-z-question-ruled]")?.textContent).toContain("julian");
});

// An open question has no ruling to show, and must not invent one.
test("an open card shows no ruled hand at all", () => {
  const d = docWithMark("kind", "question");
  const { root } = render(d, project(d));
  expect(root.querySelector("[data-z-question-ruled]")).toBeNull();
});

// ---- Fix round 1, Finding 1: THE RECONCILE GATE ----------------------------------------
//
// Rendering alone was never the whole story: `renderBlock` was the ONLY call site, so the
// FIRST reconcile after a fresh render destroyed the card (nothing rebuilt it, and
// partitionChildren swept its nodes as ordinary stale inline content). These two tests use
// `reconcile()` directly -- exactly the entry point mount.ts calls on every edit -- and assert
// the card's full contract (taps, hands, label, authored ordering) survives, first
// across a reconcile where NOTHING changed, then across one where something else did.

// A fully-decorated fixture -- kind=question, status=decided, option1 chosen by a distinct
// ruler, option2 recommended -- so ONE reconcile pass can be checked for every piece of the
// card's contract at once, not just data-z-question.
const fullyDecoratedQuestionDoc = (askerAgent: string, rulerAgent: string, neighborText?: string): Doc => questionDoc([
  { target: "question", type: "kind", value: "question", agent: "mark" },
  { target: "question", type: "status", value: "decided", agent: "mark" },
  { target: "option1", type: "chosen", value: true, agent: rulerAgent },
  { target: "option2", type: "recommended", value: true, agent: "mark" },
], askerAgent, neighborText);

const assertCardWhole = (root: HTMLElement, askerAgent: string, rulerAgent: string): void => {
  expect(root.querySelector("[data-z-question]")?.getAttribute("data-z-question")).toBe("decided");
  expect(root.querySelectorAll("[data-z-option-tap]")).toHaveLength(2);
  expect(root.querySelector("[data-z-question-asked]")?.textContent).toContain(askerAgent);
  expect(root.querySelector("[data-z-question-ruled]")?.textContent).toContain(rulerAgent);
  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  expect(options).toHaveLength(2);
  expect(options[1]!.getAttribute("data-z-recommended")).toBe("true");
  expect(options[1]!.textContent).toMatch(/recommended/i);
};

// THE ESCAPE-BRANCH PROOF. `assertCardWhole`'s end-state checks (text/attributes present)
// cannot by themselves distinguish "the option's own text node survived reconcile" from "the
// option's own text node was silently swapped for the recommended-label's, and decorateQuestion
// papered over it by rebuilding a fresh label anyway" -- both look identical by textContent.
// Without partitionChildren's CARD_PART_ATTR escape branch, the recommended-label's "Recommended"
// text node gets swept as ordinary inline content and its text node HANDED to captureInline to
// reuse POSITIONALLY as the option's own text -- so this option's ACTUAL "Wait a week" text node
// (held here, before the second reconcile) gets orphaned/removed instead of reused. A live
// caret/Selection anchored in it would be silently dropped; this is the failure class that
// escape branch exists to prevent, made observable via reference identity rather than content.
test("an unchanged option's own text node is the SAME node after reconcile, not silently swapped for the recommended-label's", () => {
  const d = fullyDecoratedQuestionDoc("cc/asker", "julian");
  const root = document.createElement("div");
  const gen1 = reconcile(root, project(d), undefined, d);
  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  const recommendedOption = options[1]!;
  expect(recommendedOption.textContent).toBe("RecommendedWait a weekChoose instead");
  const ownTextNode = [...recommendedOption.childNodes].find(
    (n) => n.nodeType === Node.TEXT_NODE && n.textContent === "Wait a week",
  );
  if (ownTextNode === undefined) throw new Error("option's own text node not found");

  reconcile(root, project(d), gen1.nodeMap, d); // unchanged tree

  const optionsAfter = [...root.querySelectorAll('[data-z-option="true"]')];
  const recommendedAfter = optionsAfter[1]!;
  expect(recommendedAfter.textContent).toBe("RecommendedWait a weekChoose instead"); // still reads correctly...
  // ...AND it is the SAME Text node instance, not a repurposed one -- a live caret anchored in
  // it (selection.ts resolves through exactly this kind of node reference) survives.
  expect(recommendedAfter.contains(ownTextNode)).toBe(true);
});

test("the card survives a reconcile of an UNCHANGED tree -- taps, hands, label, and authored ordering all intact", () => {
  const d = fullyDecoratedQuestionDoc("cc/asker", "julian");
  const root = document.createElement("div");
  const gen1 = reconcile(root, project(d), undefined, d);
  expect(gen1.touched).toBeGreaterThan(0);
  assertCardWhole(root, "cc/asker", "julian"); // sanity: whole right after the first reconcile

  // Reconcile AGAIN against the SAME doc -- nothing changed anywhere.
  reconcile(root, project(d), gen1.nodeMap, d);

  assertCardWhole(root, "cc/asker", "julian"); // THE GATE: still whole, not a half-card.
});

test("the card survives a reconcile after a text edit to a NEIGHBOURING block", () => {
  const d1 = fullyDecoratedQuestionDoc("cc/asker", "julian", "neighbor text");
  const root = document.createElement("div");
  const gen1 = reconcile(root, project(d1), undefined, d1);
  assertCardWhole(root, "cc/asker", "julian");

  // Edit the NEIGHBOUR paragraph's own text -- one character deleted. The question subtree's
  // ops (marker, marks, options) are completely untouched by this edit.
  const neighborOff = offsetOf(d1, pid(SKELETON, 101));
  if (neighborOff === null) throw new Error("neighbor text not found");
  const d2 = applyOp(d1, spliceAt(d1, neighborOff, 1, undefined, undefined, undefined, pid("edit", 1)));
  expect(root.textContent).toContain("neighbor text"); // sanity: edit target exists pre-edit

  reconcile(root, project(d2), gen1.nodeMap, d2);

  assertCardWhole(root, "cc/asker", "julian"); // THE GATE, again -- an unrelated edit doesn't half-card it.
  expect(root.textContent).toContain("eighbor text"); // the neighbour's own edit actually landed
});

// ---- Fix round 1, Finding 3: THE REMOVAL PATH -------------------------------------------
//
// syncOrderedListStart's precedent carries an explicit `else { el.removeAttribute("start") }`
// branch; decorateQuestion needs the same, because reconcile.ts REUSES a list-item's element
// across a mark change (blockType doesn't change, so no fresh element is ever created). This
// retires the LIVE `kind=question` claim (ADR 019: a `remove` naming the op it retires) and
// reconciles -- the card's attributes and every node it added must be gone, not just idle.
test("retiring kind=question, then reconciling, clears the card's attributes and every node it added", () => {
  const d1 = fullyDecoratedQuestionDoc("cc/asker", "julian");
  const root = document.createElement("div");
  const gen1 = reconcile(root, project(d1), undefined, d1);
  assertCardWhole(root, "cc/asker", "julian");

  const kindOp = d1.markOps.find((op: MarkOp) => op.type === "kind" && op.action === "add");
  if (kindOp === undefined) throw new Error("kind op not found in fixture");
  const d2 = applyOp(d1, retireMark(kindOp, pid("retire", 0)));

  reconcile(root, project(d2), gen1.nodeMap, d2);

  expect(root.querySelector("[data-z-question]")).toBeNull();
  expect(root.querySelector(".z-question-card")).toBeNull();
  expect(root.querySelector("[data-z-question-asked]")).toBeNull();
  expect(root.querySelector("[data-z-question-ruled]")).toBeNull();
  expect(root.querySelectorAll("[data-z-option]")).toHaveLength(0);
  expect(root.querySelectorAll("[data-z-option-tap]")).toHaveLength(0);
  expect(root.querySelectorAll("[data-z-recommended]")).toHaveLength(0);
  expect(root.querySelectorAll("[data-z-chosen]")).toHaveLength(0);
  // The record's own text survives untouched -- only the CARD's added nodes/attrs are gone.
  expect(root.textContent).toContain("Ship it now, or wait?");
  expect(root.textContent).toContain("Ship now");
  expect(root.textContent).toContain("Wait a week");
});

// ---- fix round 1's amendment: THE CONCURRENT CASE, at the card ---------------------------
//
// "Singular is a property of the READING, not of the record" (docs/superpowers/specs/
// 2026-08-15-question-cards-design.md). Two live `chosen` claims on DIFFERENT sibling options,
// from DIFFERENT agents, NEITHER retiring the other -- exactly what a union merge of two
// concurrent rulings legitimately produces (packages/marginalia/src/question-ruling.test.ts's
// own "CONCURRENT" test proves `buildQuestionRuling` really produces this shape when neither
// writer can see the other). The card must resolve to ONE winner (`pidCompare`-max across the
// two claims, via `resolveAmongSiblings`), never show both as chosen, and say plainly that two
// hands ruled.
const docWithConcurrentRuling = (): Doc => questionDoc([
  { target: "question", type: "kind", value: "question", agent: "mark" },
  { target: "question", type: "status", value: "decided", agent: "mark" },
  { target: "option1", type: "chosen", value: true, agent: "aaa" },
  { target: "option2", type: "chosen", value: true, agent: "zzz" },
]);

test("CONCURRENT: two live chosen claims on different siblings render as exactly ONE resolved winner", () => {
  const d = docWithConcurrentRuling();
  const { root } = render(d, project(d));

  // NEVER BOTH -- the old shape (`optAttrs["chosen"] === true` set per-option, independently)
  // would show two.
  expect(root.querySelectorAll('[data-z-chosen="true"]')).toHaveLength(1);

  // "zzz" sorts ABOVE "aaa" by pidCompare (agent name first), so option2 (zzz's claim) is the
  // resolved winner -- regardless of which option is FIRST in document/DOM order (option1 is
  // first here, and must NOT win merely by arriving first).
  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  expect(options[0]!.hasAttribute("data-z-chosen"), "option1 (aaa's claim) must not win").toBe(false);
  expect(options[1]!.getAttribute("data-z-chosen"), "option2 (zzz's claim) must be the resolved winner").toBe("true");

  // THE CARD SAYS SO. Never silently pick one and hide the concurrency.
  expect(root.querySelector("[data-z-question]")?.getAttribute("data-z-question-contested")).toBe("true");
  const ruled = root.querySelector("[data-z-question-ruled]");
  expect(ruled?.textContent).toContain("zzz");
  expect(ruled?.textContent, "the card must say two hands ruled, not present a single quiet winner").toMatch(/concurrent/i);
});

// PROVES IT REDS AGAINST DOM/ARRIVAL ORDER: the exact same two claims, minted in the OPPOSITE
// order (option2's claim built first this time). A resolution that picked "whichever comes
// first" (DOM order wearing a truth costume, per the spec's own words) would flip its answer;
// `pidCompare`-max must not.
test("CONCURRENT: the resolved winner does not depend on which sibling's claim was minted first", () => {
  const reversedMintOrder = questionDoc([
    { target: "question", type: "kind", value: "question", agent: "mark" },
    { target: "question", type: "status", value: "decided", agent: "mark" },
    { target: "option2", type: "chosen", value: true, agent: "zzz" }, // minted FIRST this time
    { target: "option1", type: "chosen", value: true, agent: "aaa" },
  ]);
  const { root } = render(reversedMintOrder, project(reversedMintOrder));
  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  expect(options[1]!.getAttribute("data-z-chosen"), "STILL option2/zzz, unchanged by mint order").toBe("true");
  expect(options[0]!.hasAttribute("data-z-chosen")).toBe(false);
});

// THE GLOBAL RECONCILE CONSTRAINT, for the concurrent card too: a resolution computed once at
// initial render and never revisited would go stale the instant anything else in the document
// changes. `decorateQuestion` re-resolves on every reconcile pass (it has no memo of its own),
// so this proves the single-winner property survives a reconcile of an otherwise UNCHANGED tree.
test("CONCURRENT: the single resolved winner survives a reconcile of an unchanged tree", () => {
  const d = docWithConcurrentRuling();
  const root = document.createElement("div");
  const gen1 = reconcile(root, project(d), undefined, d);
  expect(root.querySelectorAll('[data-z-chosen="true"]')).toHaveLength(1);

  reconcile(root, project(d), gen1.nodeMap, d); // UNCHANGED tree

  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  expect(root.querySelectorAll('[data-z-chosen="true"]')).toHaveLength(1);
  expect(options[1]!.getAttribute("data-z-chosen")).toBe("true");
  expect(root.querySelector("[data-z-question]")?.getAttribute("data-z-question-contested")).toBe("true");
});
