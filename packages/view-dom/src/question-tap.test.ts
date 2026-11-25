// @vitest-environment jsdom
//
// Task 6 (question cards): the tap, wired through mount()'s own click handler. Consumes Task
// 5's rendered DOM contract (render.ts's `data-z-option-tap`/`data-z-question`/`data-z-option`)
// and mount's existing `onClick`/`toggleTaskCheckbox` event wiring, copied for the option
// button and extended with the one new host callback, `opts.onOptionTap`. See
// .superpowers/sdd/2026-08-15-question-cards/task-6-brief.md.
import { afterEach, beforeEach, expect, test } from "vitest";
import { addMark, applyOp, doc, marker, offsetOf, pid, text, type Doc, type PositionId } from "@zettel/model";
import { mount, type MountHandle } from "./mount.js";

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

// Ruled shape (docs/question-cards spec): outer list > question list-item (kind=question) >
// nested list > two option list-items. Mirrors question-card.test.ts's own `questionDoc`
// helper, trimmed to what this file's click-wiring gates need (an OPEN question -- neither
// option chosen yet, since the tap is what chooses one).
// Counters are deliberately spaced apart, NOT sequential: `text(pid("s", 2), "Ship it now, or
// wait?")` (22 chars) occupies every counter s:2..s:23 by construction (a text run covers one
// counter per character) -- a nested marker/text minted at s:3..s:7 would collide with THAT
// range and make `offsetOf` resolve the wrong run (array-store's own `offsetOf` returns the
// FIRST run whose id/range covers the target, in document order -- so an id inside an earlier
// text run's range never even reaches the later marker run that also happens to carry it).
const questionDoc = (askerAgent = "asker"): Doc => {
  let d: Doc = doc(
    marker(pid("s", 0), "list"),
    marker(pid(askerAgent, 1), "list-item", {}, pid("s", 0)),
    text(pid("s", 2), "Ship it now, or wait?"),
    marker(pid("s", 30), "list", {}, pid(askerAgent, 1)),
    marker(pid("s", 31), "list-item", {}, pid("s", 30)),
    text(pid("s", 32), "Ship now"),
    marker(pid("s", 40), "list-item", {}, pid("s", 30)),
    text(pid("s", 41), "Wait a week"),
  );
  const qOff = offsetOf(d, pid(askerAgent, 1))!;
  d = applyOp(d, addMark(d, qOff, qOff + 1, "kind", pid("mark", 0), "question"));
  return d;
};

type Captured = { question: { markerId: PositionId; markerOffset: number }; option: { markerId: PositionId; markerOffset: number }; optionText: string };

test("clicking an option's tap button resolves the question's and the chosen option's own markers, and the option's rendered text", () => {
  const d = questionDoc("asker");
  const calls: Captured[] = [];
  handle = mount(root, d, {
    agent: "user",
    onOptionTap: (question, option, optionText) => calls.push({ question, option, optionText }),
  });

  const firstOptionTap = root.querySelectorAll<HTMLButtonElement>('[data-z-option-tap="true"]')[0]!;
  firstOptionTap.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

  expect(calls).toHaveLength(1);
  const call = calls[0]!;
  expect(call.question.markerId).toEqual(pid("asker", 1));
  expect(call.option.markerId).toEqual(pid("s", 31));
  expect(call.question.markerOffset).toBe(offsetOf(handle.getDoc(), pid("asker", 1)));
  expect(call.option.markerOffset).toBe(offsetOf(handle.getDoc(), pid("s", 31)));
  expect(call.optionText).toBe("Ship now");
});

// FIX ROUND 1 (task-7 review, Finding 2): this branch USED to call `e.preventDefault()` and this
// test asserted `event.defaultPrevented === true` -- a jsdom-only claim that never meant what it
// looked like it meant. `render.ts`'s tap button is `btn.type = "button"`, and a
// `<button type=button>` has no activation behavior at all, so there was never anything for
// `preventDefault` to cancel (contrast the checkbox branch just above it in mount.ts's `onClick`,
// where `<input type=checkbox>`'s activation behavior IS the toggle -- that call is real and
// unchanged). jsdom dutifully reported `defaultPrevented: true` regardless, because jsdom marks
// an event prevented on the CALL, not on whether the browser actually had a default action to
// cancel -- exactly the kind of gap a real-Chromium gate (tools/newsprint/e2e/question-card.e2e.ts)
// exists to close, and closing it is what surfaced this test as testing dead code. The call is
// deleted from mount.ts; this test now pins its absence instead of its (never meaningful)
// presence.
test("the tap button's click carries no preventDefault -- there is nothing for it to cancel", () => {
  const d = questionDoc("asker");
  handle = mount(root, d, { agent: "user", onOptionTap: () => {} });
  const btn = root.querySelectorAll<HTMLButtonElement>('[data-z-option-tap="true"]')[0]!;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  btn.dispatchEvent(event);
  // FIX ROUND 2 (review note, no action required but flagged): this is an ABSENCE assertion --
  // it stays green even if the whole dispatch above it were deleted, since nothing here checks
  // that the handler actually ran. It is safe only in this file's company: the test right above
  // ("clicking an option's tap button resolves...") and the reconcile test below it both assert
  // the handler's positive effect (`onOptionTap` fires, with the right markers). If either of
  // those two is ever deleted, this one keeps passing and starts looking like coverage it no
  // longer provides.
  expect(event.defaultPrevented).toBe(false);
});

// mount() built with NO `onOptionTap` at all -- a tap must not throw, just do nothing.
test("with no onOptionTap supplied, a tap does nothing -- no throw", () => {
  const d = questionDoc("asker");
  handle = mount(root, d, { agent: "user" });
  const btn = root.querySelectorAll<HTMLButtonElement>('[data-z-option-tap="true"]')[0]!;
  const before = handle.getDoc();
  expect(() => btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))).not.toThrow();
  expect(handle.getDoc()).toBe(before);
});

test("Other exposes an inline card slot without choosing an option", () => {
  const d = questionDoc("asker");
  const calls: { markerId: PositionId; asker: string; slot: HTMLElement }[] = [];
  handle = mount(root, d, {
    agent: "user",
    onQuestionOther: (question, asker, slot) => calls.push({ markerId: question.markerId, asker, slot }),
  });

  const button = root.querySelector<HTMLButtonElement>('[data-z-question-other="true"]')!;
  button
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));

  expect(button.getAttribute("aria-label")).toBe("Give another answer");
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ markerId: pid("asker", 1), asker: "asker" });
  expect(calls[0]!.slot.closest('[data-z-question="open"]')).not.toBeNull();
  expect(root.querySelector('[data-z-chosen="true"]')).toBeNull();
});

test("an input in the Other slot owns its typing and composition events", () => {
  const d = questionDoc("asker");
  let input: HTMLInputElement | null = null;
  handle = mount(root, d, {
    agent: "user",
    onQuestionOther: (_question, _asker, slot) => {
      input = document.createElement("input");
      slot.append(input);
    },
  });
  root.querySelector<HTMLButtonElement>('[data-z-question-other="true"]')!.click();
  expect(input).not.toBeNull();
  const before = handle.getDoc();
  const typed = new InputEvent("beforeinput", {
    bubbles: true, cancelable: true, inputType: "insertText", data: "x",
  });
  input!.dispatchEvent(typed);
  input!.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "x" }));

  expect(typed.defaultPrevented).toBe(false);
  expect(handle.getDoc()).toBe(before);
  expect(handle.isComposing()).toBe(false);
});

test("the inline Other slot survives a reconcile so its draft is not discarded", () => {
  const d = questionDoc("asker");
  let slot: HTMLElement | null = null;
  const input = document.createElement("input");
  input.value = "unfinished answer";
  handle = mount(root, d, {
    agent: "user",
    onQuestionOther: (_question, _asker, target) => {
      slot = target;
      target.append(input);
    },
  });
  root.querySelector<HTMLButtonElement>('[data-z-question-other="true"]')!.click();
  handle.refresh();

  expect(root.querySelector('[data-z-question-other-slot="true"]')).toBe(slot);
  expect(input.isConnected).toBe(true);
  expect(input.value).toBe("unfinished answer");
});

// THE GLOBAL RECONCILE CONSTRAINT (task-6-brief.md): a rendering gate that never reconciles
// tests the birth, not the life -- Task 5 shipped seven green tests over a card destroyed by
// the first keystroke, and not one caught it because not one reconciled. `handle.refresh()` is
// a reconcile pass over an UNCHANGED doc (no local edit, no external apply); this proves the
// click wiring (and the OffsetMap entries decorateQuestion's tap button and its ancestor
// question element depend on) survives it, not merely the initial render.
test("the tap survives a reconcile pass over an unchanged tree", () => {
  const d = questionDoc("asker");
  const calls: Captured[] = [];
  handle = mount(root, d, {
    agent: "user",
    onOptionTap: (question, option, optionText) => calls.push({ question, option, optionText }),
  });

  handle.refresh(); // reconcile pass, doc unchanged

  const btn = root.querySelectorAll<HTMLButtonElement>('[data-z-option-tap="true"]')[0]!;
  btn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

  expect(calls).toHaveLength(1);
  expect(calls[0]!.question.markerId).toEqual(pid("asker", 1));
  expect(calls[0]!.option.markerId).toEqual(pid("s", 31));
  expect(calls[0]!.optionText).toBe("Ship now");
});
