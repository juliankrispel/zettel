import { test } from "node:test";
import assert from "node:assert/strict";
import { renderThread } from "../src/reading.ts";

// FIX 3 (2026-08-18), at the surface a reader actually reads.
//
// `--show-deleted` printed "[retracted by julian]" for a thread that Julian's prose delete had
// swept as collateral. Retract is a verb somebody SPEAKS -- they name a thread and withdraw it.
// The reading was minting that speech act out of a tombstone plus an agent name, which is all
// `livenessId` carries. `readThreads` now tells the two apart from the record itself (a splice
// that also removed body text is a delete, not a withdrawal); this is where that distinction
// becomes words.

const thread = (over: Record<string, unknown>) => ({
  handle: "29.anVsaWFu", resolved: false, deleted: false, removedWithText: false,
  anchor: null, anchorText: "", scope: "anchored", reactions: [], replies: [],
  ...over,
}) as never;

test("a spoken retraction still says retracted, and still names who", () => {
  const out = renderThread(thread({ deleted: true, deletedBy: "julian" }));
  assert.match(out, /\[retracted by julian\]/);
});

test("a thread swept by a prose delete says so instead of claiming a retraction", () => {
  const out = renderThread(thread({ deleted: true, deletedBy: "julian", removedWithText: true }));
  assert.match(out, /\[removed with surrounding text by julian\]/);
  assert.doesNotMatch(out, /retracted/, "the reading must not report a speech act nobody performed");
});

test("a live thread carries neither label", () => {
  const out = renderThread(thread({ anchorText: "some anchored prose" }));
  assert.doesNotMatch(out, /retracted|removed with surrounding text/);
});

test("a resolved thread is unaffected by the distinction", () => {
  const out = renderThread(thread({ resolved: true, anchorText: "x" }));
  assert.match(out, /\[resolved\]/);
  assert.doesNotMatch(out, /removed with surrounding text/);
});

test("an unknown actor degrades the same way for both labels", () => {
  assert.match(renderThread(thread({ deleted: true })), /\[retracted by \?\]/);
  assert.match(
    renderThread(thread({ deleted: true, removedWithText: true })),
    /\[removed with surrounding text by \?\]/,
  );
});

test("a retracted REPLY keeps the retraction wording", () => {
  // A reply is spliced inside the thread's own body slot by `retract-reply`, which is always a
  // spoken act -- no prose delete can reach into a slot. The reply label must not drift along
  // with the thread's.
  const out = renderThread(thread({
    replies: [{
      author: "julian", handle: "r", text: "gone", reactions: [], deleted: true, deletedBy: "julian",
      blocks: [{ text: "gone", marks: [], kind: "paragraph" }],
    }],
  }));
  assert.match(out, /\[retracted by julian\] julian: gone/);
});
