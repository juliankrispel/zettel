import { describe, expect, test } from "vitest";
import { serializePositionId } from "@zettel/model";
import { classifyTxnActivity } from "./activity.ts";

// G10 (spec unplaced-islands §9): the changes pane's classifier read ops STRUCTURALLY, not
// through the model's Op union, precisely so an off-the-wire shape it does not recognize
// degrades to "revision" rather than throwing (activity.ts's own file comment). An `island-file`
// is exactly such a shape until this file's classifier is taught it: a NEW op kind, not a splice,
// carrying its island directly rather than inside `insert.content`. Before the fix, the pane was
// BLIND to it -- an unplaced filing read as a plain revision, and a reader's first comment on the
// record vanished from the "comments" count.
//
// The positive control is the placed-form twin: production no longer mints a placed filing
// (spec §4, "no code path that can file a NEW placed thread"), so the twin below is a vendored
// op-array literal, not something copied off a real transaction the way activity.test.ts's
// fixtures are -- but it uses the SAME thread id as the unplaced fixture, so the assertion is
// exact equality of the classification, not merely "both non-undefined".

const id = (agent: string, counter: number) => ({ agent, counter });

const THREAD_ID = id("cc/t", 0);
const THREAD_HANDLE = serializePositionId(THREAD_ID);

// The placed form: an inserted comment-thread island, sitting inside a splice's insert.content --
// the shape `threadFromInsert` already recognized before this task.
const placedFiling = {
  op: "splice",
  deleteIds: [],
  insert: {
    after: id("cc/codex", 18858),
    content: [{
      id: THREAD_ID,
      islandType: "comment-thread",
      kind: "island",
      props: {},
      slots: { body: { markOps: [], runs: [] } },
    }],
  },
};

// The unplaced form: the SAME island, filed directly by `island-file` rather than spliced into
// the body -- spec §1.2/§4. A real filing transaction also carries the anchoring comment mark
// beside it (packages/marginalia/src/comments.ts's `buildComment`), so the fixture does too.
const unplacedFiling = {
  op: "island-file",
  island: {
    id: THREAD_ID,
    islandType: "comment-thread",
    kind: "island",
    props: {},
    slots: { body: { markOps: [], runs: [] } },
  },
};

const anchorMark = {
  op: "mark",
  markOp: {
    action: "add",
    id: id("cc/t", 1),
    start: { bias: "before", ref: id("cc/codex", 9) },
    end: { bias: "after", ref: id("cc/codex", 9) },
    type: "comment",
    value: THREAD_HANDLE,
  },
};

describe("G10: the classifier learns island-file", () => {
  test("an island-file classifies IDENTICALLY to its placed-form twin -- same kind, same handle", () => {
    const placed = classifyTxnActivity([placedFiling]);
    const unplaced = classifyTxnActivity([unplacedFiling, anchorMark]);
    expect(unplaced).toEqual(placed);
    expect(unplaced).toEqual({ kind: "comment", thread: THREAD_HANDLE });
  });

  test("island-file precedence matches insert: it wins over a body edit in the same transaction", () => {
    const bodyEdit = {
      op: "mark",
      markOp: {
        action: "add",
        id: id("julian-krispel", 4604),
        start: { bias: "before", ref: id("cc/codex", 9) },
        end: { bias: "after", ref: id("cc/codex", 9) },
        type: "blockType",
        value: "heading",
      },
    };
    expect(classifyTxnActivity([bodyEdit, unplacedFiling]).kind).toBe("comment");
    expect(classifyTxnActivity([unplacedFiling, bodyEdit]).kind).toBe("comment");
  });

  test("a malformed island-file degrades to a revision rather than throwing", () => {
    expect(classifyTxnActivity([{ op: "island-file" }])).toEqual({ kind: "revision" });
    expect(classifyTxnActivity([{ op: "island-file", island: null }])).toEqual({ kind: "revision" });
    expect(classifyTxnActivity([{ op: "island-file", island: { islandType: "table" } }]))
      .toEqual({ kind: "revision" });
  });
});
