import { expect, test } from "vitest";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { buildRecordThread, buildReplyRich, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { blocksFromText, composerOwed } from "./compose.ts";

registerCommentIsland();

test("blocksFromText trims and wraps the draft as one paragraph block", () => {
  expect(blocksFromText("  hello there  ", []))
    .toEqual([{ kind: "paragraph", text: "hello there", spans: [] }]);
});

test("blocksFromText turns a known seat's @token into a mention object", () => {
  const [block] = blocksFromText("ping @nik please", ["nik"]);
  expect(block!.text).toBe("ping  please");
  expect(block!.objects).toEqual([{ offset: 5, seat: "nik" }]);
});

test("blocksFromText leaves an unlisted @token as plain text", () => {
  const [block] = blocksFromText("email julian@example.com", ["nik"]);
  expect(block!.objects ?? []).toHaveLength(0);
});

test("composerOwed is null before anyone has spoken", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  expect(composerOwed(current, "julian", opened.handle, () => undefined)).toBeNull();
});

// THE PARTICIPATION TRAP. `julian` never replies in this thread at all -- only nik does, twice --
// so a future mention-only `unansweredFor` (page.ts:12-15) agrees with this test unchanged. The
// point is the SECOND reply: the last turn names nobody, even though the first one did.
test("composerOwed is null when the LAST turn does not mention self, even if an earlier one did", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian a question for you", spans: [] }]));
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "never mind, answered myself", spans: [] }]));
  expect(composerOwed(current, "julian", opened.handle, () => undefined)).toBeNull();
});

test("composerOwed carries the reason sentence when the last turn names self", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian what do you think?", spans: [] }]));
  const lastHandle = readThreads(current).find((t) => t.handle === opened.handle)!.replies.at(-1)!.handle;
  const now = 1_785_000_300_000;
  const owed = composerOwed(
    current, "julian", opened.handle,
    (h) => (h === lastHandle ? now - 2 * 60 * 60 * 1000 : undefined),
    now,
  );
  expect(owed).toEqual({ reason: "nik named you 2h ago" });
});

test("composerOwed is null for a thread that resolves to no row (unknown handle)", () => {
  const nik = createAllocator("nik", 100);
  let current = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(current, nik.agent, nik);
  current = apply(current, opened.txn);
  current = apply(current, buildReplyRich(current, nik.agent, nik, opened.handle,
    [{ text: "@julian ping", spans: [] }]));
  expect(composerOwed(current, "julian", "999.bm9ib2R5", () => undefined)).toBeNull();
});
