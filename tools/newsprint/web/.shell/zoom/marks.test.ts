// @vitest-environment jsdom
//
// marks.ts had NO test file before the passage-door slice (verified by grep across `.shell`,
// 2026-09-08). What is left in that module after §3A is the record-shaped half: which fragments a
// real conversation grounds, and where a set of handles goes. The geometry it used to own -- the
// door's hit box, `DOOR_HIT` and `doorHit` -- retired with the pseudo-element door; the door is a
// real element now and is tested in `door.test.ts`.
import { readFileSync } from "node:fs";
import { createEditor } from "@zettel/editor";
import { afterEach, expect, test } from "vitest";
import { apply, createAllocator, doc, marker, pid, text, type Doc } from "@zettel/model";
import { buildComment, buildSuggestion, buildReject, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { decorationsFor } from "../../threads.ts";
import { THREAD_CLASS, classFor } from "../../thread-class.ts";
import { mountSuggestionMarks, suggestionDecorations } from "./suggestion-marks.ts";
import { anchorHandles, destinationFor, openConversationsOf, paintConversations } from "./marks.ts";

registerCommentIsland();

afterEach(() => { document.body.replaceChildren(); });

/** A doc with three threads: two on the SAME range, one nested inside them. */
const seeded = () => {
  const nik = createAllocator("nik", 100);
  let current: Doc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "a discussed sentence"));
  const first = buildComment(current, nik.agent, nik, 0, 10);
  current = apply(current, first.txn);
  const second = buildComment(current, nik.agent, nik, 0, 10);
  current = apply(current, second.txn);
  const third = buildComment(current, nik.agent, nik, 2, 8);
  current = apply(current, third.txn);
  return { current, first: first.handle, second: second.handle, third: third.handle };
};

/** The handle-bearing token of `classFor`, without the generic `zthread` that every span carries. */
const token = (handle: string): string => classFor(handle).split(" ")[1]!;

/** A run of mark fragments, in document order, grounded by the REAL painter. */
const markSpans = (current: Doc, classes: readonly string[]) => {
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "editor";
  const spans = classes.map((className) => {
    const span = host.appendChild(document.createElement("span"));
    span.className = className;
    span.append(document.createTextNode("a discussed"));
    return span;
  });
  paintConversations(host, current);
  return { host, spans };
};

/** Which fragments carry the ground's hook, in document order. */
const grounds = (spans: readonly HTMLElement[]): boolean[] =>
  spans.map((span) => span.dataset["conversation"] !== undefined);

test("a span carrying two threads reports both, and the active class is not one of them", () => {
  const { current, first, second } = seeded();
  const { spans } = markSpans(current, [`${classFor(first)} ${token(second)} zthread-active`]);
  expect(anchorHandles(spans[0]!)).toEqual([first, second]);
});

test("destinationFor sends one conversation to Level 2 and two to the passage", () => {
  const { current, first, second } = seeded();
  expect(destinationFor(current, [first])).toEqual({ kind: "conversation", handle: first });
  expect(destinationFor(current, [first, second])).toEqual({ kind: "passage", handle: first });
});

test("destinationFor still drops a handle whose thread is gone", () => {
  const { current, first } = seeded();
  expect(destinationFor(current, ["999.bm9ib2R5"])).toBeNull();
  expect(destinationFor(current, [first])).toEqual({ kind: "conversation", handle: first });
});

test("destinationFor with no handles at all is null, not a throw", () => {
  const { current } = seeded();
  expect(destinationFor(current, [])).toBeNull();
});

// A CONVERSATION GROUNDS EVERY FRAGMENT IT COVERS -- which is the half of the old painter that
// SURVIVED §3A, and the half that is easy to lose while deleting the other. A mark is not one
// element: `packages/projection/src/segment.ts`'s `buildClassAt` merges every covering
// decoration's classes per OFFSET and `render.ts` opens a fresh span each time that merged string
// changes, so a whole-block mark with a narrower mark inside it arrives as THREE spans. The
// retired `data-door` attribute went on the LAST of them; the ground goes on all three, because a
// tint that stopped at a seam would read as two passages where there is one.
test("a covering mark split by a nested one grounds every fragment, not only its last", () => {
  const { current, first, third } = seeded();
  const { spans } = markSpans(current, [
    classFor(first),
    `${classFor(first)} ${token(third)}`,
    classFor(first),
  ]);
  expect(grounds(spans)).toEqual([true, true, true]);
  // AND NOTHING WRITES THE RETIRED MARKER ANY MORE. Asserted rather than assumed: a painter that
  // still set it would leave `zoom.css` a rule with no rule and a reader with no way to tell.
  expect(spans.map((span) => span.dataset["door"])).toEqual([undefined, undefined, undefined]);
});

// FOUND BY WALKING THE LIVE PAGE, 2026-09-09. `zettel suggest` mints a thread carrying a
// `proposal`, and an accepted one keeps its mark on the record forever. Two of those sat on
// Insulin's Overview paragraph, so `document.css`'s `.zthread` dressed the whole paragraph as one
// enormous conversation when the only conversation on it was three words long. Under §3B that
// dressing is a WASH rather than a line, so the same defect would now tint a paragraph nobody is
// discussing.
test("a proposal is not a conversation: no ground, no destination, no count", () => {
  const { current, first } = seeded();
  const nik = createAllocator("nik", 900);
  const suggestion = buildSuggestion(current, nik.agent, nik, 0, 10, "a DISCUSSED".slice(0, 10));
  const withProposal = apply(current, suggestion.txn);
  // The proposal is genuinely live and genuinely readable -- otherwise every assertion below
  // would hold for a handle that is nowhere at all.
  expect(readThreads(withProposal).map((t) => t.handle)).toContain(suggestion.handle);
  expect(openConversationsOf(withProposal).map((t) => t.handle))
    .not.toContain(suggestion.handle);

  const mixed = markSpans(withProposal, [`${classFor(first)} ${token(suggestion.handle)}`]);
  expect(grounds(mixed.spans), "a real conversation shares the span, so it is grounded")
    .toEqual([true]);
  // ONE conversation on the span, so the door opens it directly rather than stopping at a list.
  expect(destinationFor(withProposal, [first, suggestion.handle]))
    .toEqual({ kind: "conversation", handle: first });

  const alone = markSpans(withProposal, [`${THREAD_CLASS} ${token(suggestion.handle)}`]);
  expect(grounds(alone.spans), "a proposal alone is not grounded").toEqual([false]);
  expect(destinationFor(withProposal, [suggestion.handle])).toBeNull();
});

// CLEAR-THEN-MARK, exactly as `paintOwedAnchors` beside it and for the same reason: the wrappers
// are usually rebuilt on a reconcile, but a span can also SURVIVE one (view-dom's reference-skip
// fast path leaves unchanged blocks alone), so a painter that only ADDED would leave a ground on
// a fragment whose conversation has since gone.
test("a ground from an earlier paint is cleared before the new one is written", () => {
  const { current, first, third } = seeded();
  const { host, spans } = markSpans(current, [classFor(third), classFor(first)]);
  expect(grounds(spans)).toEqual([true, true]);
  spans[0]!.className = "zthread zthread-999.bm9ib2R5";
  paintConversations(host, current);
  expect(grounds(spans)).toEqual([false, true]);
});

test("paintConversations ignores a fragment whose only thread is gone from the record", () => {
  const { current, first } = seeded();
  const { spans } = markSpans(current, [
    `${THREAD_CLASS} zthread-999.bm9ib2R5`,
    classFor(first),
  ]);
  expect(grounds(spans)).toEqual([false, true]);
});


test("a pending proposal keeps its original reading and hides only the proposed atoms, without a card", () => {
  const alloc = createAllocator("julian", 100);
  const base = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const built = buildSuggestion(base, alloc.agent, alloc, 1, 12, "new wording");
  const host = document.body.appendChild(document.createElement("div"));
  host.id = "editor";
  const style = document.body.appendChild(document.createElement("style"));
  style.textContent = readFileSync("tools/newsprint/web/.shell/zoom.css", "utf8");
  const editor = createEditor({ doc: apply(base, built.txn), agent: alloc.agent, alloc, decorations: suggestionDecorations }).mount(host);
  try {
    const old = host.querySelector<HTMLElement>("del.zsuggest")!;
    const replacement = host.querySelector<HTMLElement>("ins.zsuggest")!;
    expect(old.textContent).toBe("old");
    expect(replacement.textContent).toBe("new");
    expect(old.dataset["zSuggestion"]).toBe(built.handle);
    expect(replacement.dataset["zSuggestion"]).toBe(built.handle);
    expect(getComputedStyle(old).textDecoration).toBe("none");
    expect(getComputedStyle(replacement).textDecoration).toBe("none");
    const hidden = replacement.closest<HTMLElement>(".suggestion-pending-insert")!;
    expect(hidden.textContent).toBe("new");
    expect(getComputedStyle(hidden).display).toBe("none");
    expect(host.querySelector(".suggestion-card")).toBeNull();
  } finally { editor.destroy(); }
});


test("polish: open suggestion block hook follows the proposal lifecycle and keeps the conversation door", () => {
  const alloc = createAllocator("julian", 100);
  const base = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const conversation = buildComment(base, alloc.agent, alloc, 1, 12);
  let current = apply(base, conversation.txn);
  const suggestion = buildSuggestion(current, alloc.agent, alloc, 1, 12, "new wording");
  current = apply(current, suggestion.txn);
  const host = document.body.appendChild(document.createElement("div"));
  const editor = createEditor({ doc: current, agent: alloc.agent, alloc, decorations: d => [...decorationsFor(d), ...suggestionDecorations(d)] }).mount(host);
  const marks = mountSuggestionMarks(host, () => current, () => {});
  try {
    marks.refresh();
    expect(host.querySelectorAll("[data-open-suggestion]"), host.innerHTML).toHaveLength(1);
    paintConversations(host, current);
    expect(host.querySelector("[data-open-suggestion] [data-conversation]")).not.toBeNull();
    expect(destinationFor(current, [conversation.handle])).not.toBeNull();
    current = apply(current, buildReject(current, alloc.agent, alloc, suggestion.handle));
    marks.refresh();
    expect(host.querySelector("[data-open-suggestion]")).toBeNull();
  } finally { marks.destroy(); editor.destroy(); }
});
