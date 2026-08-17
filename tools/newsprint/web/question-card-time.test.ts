// @vitest-environment jsdom
// tools/newsprint/web/question-card-time.test.ts
//
// Task 6, part 3: the card's TIME, decorated by newsprint. `packages/view-dom` renders the
// HAND (from ids in the Doc); it cannot render the TIME (Doc/MarkOp carry none). This file
// gates `applyQuestionCardTimes` (attribution.ts): it decorates `[data-z-question-asked]`
// (and `[data-z-question-ruled]`, once the question is decided) with the SAME claimed time
// `blockCaptions` already reports for the respective block -- one more consumer of the
// existing `AttributionIndex`, no new derivation. See task-6-brief.md's part (3).
import { expect, test } from "vitest";
import { addMark, applyOp, doc, marker, offsetOf, pid, text, type Doc } from "@zettel/model";
import { mount, type MountHandle } from "@zettel/view-dom";
import { applyQuestionCardTimes, blockCaptions, buildAttributionIndex, idKey } from "./attribution.ts";

// Ruled shape, decided: outer list > question list-item (kind=question, status=decided) >
// nested list > two option list-items, the first CHOSEN. Mirrors question-card.test.ts's own
// `docRuledBy` fixture in packages/view-dom.
//
// Counters are deliberately spaced apart, NOT sequential: a text run covers one counter per
// character, so `text(pid("s", 2), "Ship it now, or wait?")` (22 chars) occupies every counter
// s:2..s:23 by construction. A nested marker/text minted inside that range would collide with
// it -- array-store's own `offsetOf`/character-fold walks return the FIRST run whose id/range
// covers a target counter, in document order, so a colliding id resolves against the EARLIER
// text run instead of the marker actually minted with it. option1's own marker/text therefore
// starts at s:30, well past the question text's s:2..s:23.
const rulingDoc = (): Doc => {
  let d: Doc = doc(
    marker(pid("s", 0), "list"),
    marker(pid("asker", 1), "list-item", {}, pid("s", 0)),
    text(pid("s", 2), "Ship it now, or wait?"),
    marker(pid("s", 30), "list", {}, pid("asker", 1)),
    marker(pid("s", 31), "list-item", {}, pid("s", 30)),
    text(pid("s", 32), "Ship now"),
    marker(pid("s", 40), "list-item", {}, pid("s", 30)),
    text(pid("s", 41), "Wait a week"),
  );
  const qOff = offsetOf(d, pid("asker", 1))!;
  d = applyOp(d, addMark(d, qOff, qOff + 1, "kind", pid("mark", 0), "question"));
  d = applyOp(d, addMark(d, qOff, qOff + 1, "status", pid("mark", 1), "decided"));
  const optOff = offsetOf(d, pid("s", 31))!;
  d = applyOp(d, addMark(d, optOff, optOff + 1, "chosen", pid("ruler", 0), true));
  return d;
};

const ASKED_TIME = 1_785_000_000_000;
const RULED_TIME = 1_785_100_000_000;

// The question's own TEXT run is `pid("s", 2)`; the chosen option's is `pid("s", 32)` --
// `blockCaptions` derives a block's time from its TEXT runs' claims, never from the marker's
// own id (a marker run never updates `current.time` in that fold -- see attribution.ts).
const indexWithTimes = () => buildAttributionIndex([
  { agent: "s", range: "2-2", time: ASKED_TIME },
  { agent: "s", range: "32-32", time: RULED_TIME },
]);

test("the card shows the asked and ruled times, equal to what blockCaptions reports for the same blocks", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const handle: MountHandle = mount(root, rulingDoc(), { agent: "user" });
  const index = indexWithTimes();

  applyQuestionCardTimes(root, handle.getDoc(), index);

  const captions = blockCaptions(handle.getDoc(), index);
  const questionCaption = captions.find((c) => c.blockId === idKey(pid("asker", 1)))!;
  const optionCaption = captions.find((c) => c.blockId === idKey(pid("s", 31)))!;
  expect(questionCaption.time).toBe(ASKED_TIME);
  expect(optionCaption.time).toBe(RULED_TIME);

  const asked = root.querySelector<HTMLElement>("[data-z-question-asked]")!;
  const ruled = root.querySelector<HTMLElement>("[data-z-question-ruled]")!;
  // The card's own decoration must equal blockCaptions' report for the SAME block -- compared
  // via the `exact` (ISO) reading, which is time-of-day-independent (unlike the relative "Xm
  // ago" text, which is only stable if `now` is pinned -- see the second assertion below).
  expect(asked.getAttribute("title")).toBe(new Date(questionCaption.time!).toISOString());
  expect(ruled.getAttribute("title")).toBe(new Date(optionCaption.time!).toISOString());

  // And the coarse text agrees with `formatClaimedTime` at a PINNED `now`, so the assertion is
  // deterministic rather than racing the wall clock.
  const now = ASKED_TIME + 60_000; // one minute after the question was asked
  applyQuestionCardTimes(root, handle.getDoc(), index, now);
  expect(root.querySelector<HTMLElement>("[data-z-question-asked]")!.getAttribute("data-attribution-time")).toBe("1m ago");

  handle.destroy();
});

// An OPEN question has no ruling to show: `[data-z-question-ruled]` does not exist at all
// (decorateQuestion's own guard), so `applyQuestionCardTimes` must not throw or fabricate one.
test("an open question has no ruled span to decorate, and the asker's time still shows", () => {
  let d: Doc = doc(
    marker(pid("s", 0), "list"),
    marker(pid("asker", 1), "list-item", {}, pid("s", 0)),
    text(pid("s", 2), "Ship it now, or wait?"),
    marker(pid("s", 30), "list", {}, pid("asker", 1)),
    marker(pid("s", 31), "list-item", {}, pid("s", 30)),
    text(pid("s", 32), "Ship now"),
  );
  const qOff = offsetOf(d, pid("asker", 1))!;
  d = applyOp(d, addMark(d, qOff, qOff + 1, "kind", pid("mark", 0), "question"));

  const root = document.createElement("div");
  document.body.append(root);
  const handle: MountHandle = mount(root, d, { agent: "user" });
  const index = indexWithTimes();

  expect(() => applyQuestionCardTimes(root, handle.getDoc(), index)).not.toThrow();
  expect(root.querySelector("[data-z-question-ruled]")).toBeNull();
  expect(root.querySelector<HTMLElement>("[data-z-question-asked]")!.getAttribute("title"))
    .toBe(new Date(ASKED_TIME).toISOString());

  handle.destroy();
});

// THE GLOBAL RECONCILE CONSTRAINT (task-6-brief.md): `decorateQuestion` rebuilds the asked/
// ruled spans FROM SCRATCH on every reconcile pass, so a time decoration applied once at
// initial mount would not survive the next repaint. Prove it survives a reconcile of an
// UNCHANGED tree, mirroring how newsprint actually drives this (`paintNow` re-calls
// `applyQuestionCardTimes` on every paint, including `editor.subscribe`'s post-reconcile fire).
test("the time decoration survives a reconcile pass over an unchanged tree", () => {
  const root = document.createElement("div");
  document.body.append(root);
  const handle: MountHandle = mount(root, rulingDoc(), { agent: "user" });
  const index = indexWithTimes();

  applyQuestionCardTimes(root, handle.getDoc(), index);
  handle.refresh(); // reconcile pass, doc unchanged -- decorateQuestion rebuilds asked/ruled fresh
  // A real surface re-decorates on every paint; do the same here rather than asserting the
  // stale decoration from before refresh() survived by accident.
  applyQuestionCardTimes(root, handle.getDoc(), index);

  const asked = root.querySelector<HTMLElement>("[data-z-question-asked]")!;
  const ruled = root.querySelector<HTMLElement>("[data-z-question-ruled]")!;
  expect(asked.getAttribute("title")).toBe(new Date(ASKED_TIME).toISOString());
  expect(ruled.getAttribute("title")).toBe(new Date(RULED_TIME).toISOString());

  handle.destroy();
});
