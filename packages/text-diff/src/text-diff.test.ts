import { describe, test, expect } from "vitest";
import { textDiffHunks } from "./index.js";

describe("textDiffHunks", () => {
  test("identical strings produce no hunks", () => {
    expect(textDiffHunks("hello", "hello")).toEqual([]);
  });

  test("a pure insertion is one hunk that deletes nothing", () => {
    expect(textDiffHunks("Say ", "Say hi")).toEqual([
      { oldStart: 4, deleteCount: 0, insertText: "hi" },
    ]);
  });

  test("a pure deletion is one hunk that inserts nothing", () => {
    expect(textDiffHunks("hello", "helo")).toEqual([
      { oldStart: 3, deleteCount: 1, insertText: "" },
    ]);
  });

  // THE AUTHORSHIP PROPERTY -- the reason this is LCS and not a prefix/suffix trim.
  // An unchanged middle span must survive as its own untouched region, so a caller
  // splicing these hunks leaves that span's original authorship in place.
  test("an unchanged middle span is NOT swept into one big hunk", () => {
    const hunks = textDiffHunks("alpha beta gamma", "ALPHA beta GAMMA");
    expect(hunks.length).toBeGreaterThan(1);
    // No hunk may span the untouched " beta " region.
    for (const h of hunks) {
      const covers = h.oldStart <= 6 && h.oldStart + h.deleteCount >= 11;
      expect(covers).toBe(false);
    }
  });

  test("hunks are ordered and non-overlapping", () => {
    const hunks = textDiffHunks("aXbXc", "aYbYc");
    let end = -1;
    for (const h of hunks) {
      expect(h.oldStart).toBeGreaterThanOrEqual(end);
      end = h.oldStart + h.deleteCount;
    }
  });
});

// Word mode still addresses the record in UTF-16, including astral punctuation and combining marks.
test("word tokens preserve whitespace runs, punctuation, and unchanged Unicode words", () => {
  expect(textDiffHunks("éclair  café 🙂 stays.", "éclair\tcafé 🙃 stays!", "word")).toEqual([
    { oldStart: 6, deleteCount: 7, insertText: "\tcafé" },
    { oldStart: 14, deleteCount: 2, insertText: "🙃" },
    { oldStart: 22, deleteCount: 1, insertText: "!" },
  ]);
  expect(textDiffHunks("", "a word", "word")).toEqual([{ oldStart: 0, deleteCount: 0, insertText: "a word" }]);
  expect(textDiffHunks("a word", "", "word")).toEqual([{ oldStart: 0, deleteCount: 6, insertText: "" }]);
});
