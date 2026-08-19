import { test, expect, beforeAll } from "vitest";
import { doc, marker, text, createAllocator, apply, addMark, spliceAt, tx, positionCount, serializePositionId } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { registerGlossIsland, glossIsland } from "@zettel/island-gloss";
import { buildComment } from "./index.js";
import { readMarginalia, readGlosses, affordances } from "./annotations.js";

// Doc-level unit tests for the unified annotation reader (comments + glosses) and the
// affordance-matrix helper. Mirrors marginalia.test.ts's seed() pattern: a hand-built Doc +
// a bare createAllocator, no Client, no tools/homepage — proving the package works standalone.

beforeAll(() => {
  registerCommentIsland();
  registerGlossIsland();
});

const GLOSS_MARK = "gloss"; // mirrors the local mark-type constant annotations.ts defines

// A tiny seeded doc: one paragraph block "hello world" (marker at position 0, text at
// positions 1..11), with a comment filed over "hello" (1..6) AND a gloss filed over "world" (7..12).
const seed = () => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));

  const { txn: commentTxn, handle: commentHandle } = buildComment(base, "julian", alloc, 1, 6); // "hello"
  const afterComment = apply(base, commentTxn);

  const gid = alloc.alloc(1)[0]!;
  const glossHandle = serializePositionId(gid);
  const gbodyText = "a gloss body";
  // mirrors gloss-command.ts's own `glossBody`: [marker(paragraph), ...text] -- a real gloss
  // body always has a leading block marker, so the fixture should too (exercises
  // glossBodyText's marker-skip branch below, not just the all-text case).
  const gbody = doc(marker(alloc.alloc(1)[0]!, "paragraph"), text(alloc.alloc(gbodyText.length)[0]!, gbodyText));
  const gislandRun = glossIsland(gid, gbody, "gloss");
  // Insert the gloss island FIRST, as its own transaction, before computing the anchor mark's
  // offsets. `buildComment` no longer occupies any position (spec §1.2 -- an unplaced island is
  // outside the store entirely), so `afterComment`'s positionCount is back to the bare "hello
  // world" doc's 12, exactly the gloss mark's own `to` offset. Computing the mark against
  // `afterComment` and applying the island insert in the SAME transaction would resolve `to`'s
  // default (expanding) end-bias to a floating `doc-end` anchor (anchor.ts: offset >=
  // positionCount ⇒ `{ref:"doc-end"}`), which then swallows the newly-inserted island run at
  // read time -- the mark would silently grow to cover it. Anchoring against the POST-insert
  // doc instead pins `to` to a REAL position (the island's own id, endBias "before"), the same
  // way the old placed `buildComment` padding used to do by accident.
  const afterIsland = apply(afterComment, tx({ origin: "gloss", agent: "julian" }, spliceAt(afterComment, positionCount(afterComment), 0, [gislandRun])));
  const glossMark = addMark(afterIsland, 7, 12, GLOSS_MARK, alloc.alloc(1)[0]!, glossHandle); // "world"
  const after = apply(afterIsland, tx({ origin: "gloss", agent: "julian" }, glossMark));

  return { doc: after, alloc, commentHandle, glossHandle };
};

test("readMarginalia returns both a comment and a gloss with correct type + affordances", () => {
  const { doc: d, commentHandle, glossHandle } = seed();
  const entries = readMarginalia(d);
  expect(entries.length).toBe(2);

  const comment = entries.find((e) => e.type === "comment");
  expect(comment).toBeTruthy();
  expect(comment!.handle).toBe(commentHandle);
  expect(comment!.affordances).toEqual({ reply: true, react: true, resolve: true, retract: true, editBody: false });

  const gloss = entries.find((e) => e.type === "gloss");
  expect(gloss).toBeTruthy();
  expect(gloss!.handle).toBe(glossHandle);
  expect(gloss!.affordances).toEqual({ reply: false, react: false, resolve: false, retract: true, editBody: true });
});

test("readGlosses finds the gloss with its anchor + bodyText", () => {
  const { doc: d, glossHandle } = seed();
  const glosses = readGlosses(d);
  expect(glosses.length).toBe(1);
  expect(glosses[0]!.handle).toBe(glossHandle);
  expect(glosses[0]!.variant).toBe("gloss");
  expect(glosses[0]!.anchor).toEqual({ from: 7, to: 12 });
  expect(glosses[0]!.anchorText).toBe("world");
  expect(glosses[0]!.bodyText).toBe("a gloss body");
  expect(glosses[0]!.deleted).toBe(false);
});

test("affordances() is a literal, exact matrix for both annotation types", () => {
  expect(affordances("comment")).toEqual({ reply: true, react: true, resolve: true, retract: true, editBody: false });
  expect(affordances("gloss")).toEqual({ reply: false, react: false, resolve: false, retract: true, editBody: true });
});
