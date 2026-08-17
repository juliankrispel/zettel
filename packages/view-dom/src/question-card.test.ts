// @vitest-environment jsdom
//
// Task 5 (question cards): a list-item carrying the mark `kind=question` renders, with its
// nested option list, as a card. Ruled shape (2026-08-17): outer list > question list-item
// (kind=question lives here) > nested list > two option list-items -- two hops. See
// .superpowers/sdd/2026-08-15-question-cards/task-5-brief.md.
import { expect, test } from "vitest";
import { addMark, applyOp, doc, marker, offsetOf, pid, text, type Doc, type PositionId } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "./render.js";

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
const questionDoc = (marks: readonly MarkSpec[] = [], askerAgent: string = DEFAULT_ASKER): Doc => {
  let d: Doc = doc(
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

// "the recommended one first and labeled" -- the spec's card, literally.
test("the recommended option renders first, and says so", () => {
  // Marked on the SECOND option in document order, so passing by luck is impossible.
  const d = docWithSecondOptionRecommended();
  const { root } = render(d, project(d));
  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  expect(options[0]!.getAttribute("data-z-recommended")).toBe("true");
  expect(options[0]!.textContent).toMatch(/recommended/i);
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
