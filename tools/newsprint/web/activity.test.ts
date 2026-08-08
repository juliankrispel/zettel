import { describe, expect, test } from "vitest";
import { activityNoun, classifyTxnActivity } from "./activity.ts";

// Every op literal below is copied from a real transaction in docs/roadmap.zettel, not invented
// from the type definitions. That matters: the classifier reads ops structurally, so a fixture
// that drifts from the wire format would pass while the feature is broken on the live record.

const id = (agent: string, counter: number) => ({ agent, counter });

const openThread = {
  op: "splice",
  deleteIds: [],
  insert: {
    after: id("cc/codex", 18858),
    content: [{
      id: id("julian-krispel", 3385),
      islandType: "comment-thread",
      kind: "island",
      props: {},
      slots: { body: { markOps: [], runs: [] } },
    }],
  },
};

const replyInThread = {
  op: "splice",
  path: [{ islandId: id("advisor/claude", 0), slotId: "body" }],
  deleteIds: [],
  insert: {
    after: id("cc/codex", 3690),
    content: [{ attrs: {}, id: id("julian-krispel", 275), kind: "marker", markerType: "reply" }],
  },
};

const editedMultiParagraphReply = {
  op: "splice",
  path: [{ islandId: id("advisor/claude", 0), slotId: "body" }],
  deleteIds: [id("julian-krispel", 276)],
  insert: {
    after: id("julian-krispel", 275),
    content: [
      { attrs: {}, id: id("julian-krispel", 500), kind: "text", text: "rewritten" },
      { attrs: {}, id: id("julian-krispel", 510), kind: "marker", markerType: "paragraph" },
      { attrs: {}, id: id("julian-krispel", 511), kind: "text", text: "second paragraph" },
    ],
  },
};

const resolveThread = {
  op: "island",
  islandId: id("julian-krispel", 3385),
  change: { id: id("julian-krispel", 4248), kind: "setResolved", value: true },
};

const bodyInsert = {
  op: "splice",
  deleteIds: [],
  insert: {
    after: id("cc/codex", 900),
    content: [{ attrs: {}, id: id("julian-krispel", 4000), kind: "marker", markerType: "paragraph" }],
  },
};

const bodyDelete = {
  op: "splice",
  livenessId: id("julian-krispel", 4745),
  deleteIds: [id("cc/codex", 13904), id("cc/codex", 13905)],
};

const bodyMark = {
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

describe("classifying what a transaction was", () => {
  test("an inserted comment-thread island is a comment, and its id is the thread handle", () => {
    // 3385 + base64url("julian-krispel") -- the ADR-014 handle form threads are addressed by.
    expect(classifyTxnActivity([openThread]))
      .toEqual({ kind: "comment", thread: "3385.anVsaWFuLWtyaXNwZWw" });
  });

  test("a path-scoped write is a reply, and path[0].islandId names the thread", () => {
    expect(classifyTxnActivity([replyInThread]))
      .toEqual({
        kind: "reply",
        thread: "0.YWR2aXNvci9jbGF1ZGU",
        reply: "275.anVsaWFuLWtyaXNwZWw",
      });
  });

  test("editing a multi-paragraph reply does not mistake a continuation marker for its handle", () => {
    expect(classifyTxnActivity([editedMultiParagraphReply]))
      .toEqual({ kind: "reply", thread: "0.YWR2aXNvci9jbGF1ZGU" });
  });

  test("an island change is a resolve, addressed by islandId", () => {
    expect(classifyTxnActivity([resolveThread]))
      .toEqual({ kind: "resolve", thread: "3385.anVsaWFuLWtyaXNwZWw" });
  });

  test("a plain body write is a revision, anchored to what it inserted", () => {
    expect(classifyTxnActivity([bodyInsert])).toEqual({ kind: "revision", anchor: "julian-krispel:4000" });
  });

  test("a deletion anchors to what it removed, so it still has somewhere to point", () => {
    expect(classifyTxnActivity([bodyDelete])).toEqual({ kind: "revision", anchor: "cc/codex:13904" });
  });

  test("a mark anchors to the range it covers", () => {
    expect(classifyTxnActivity([bodyMark])).toEqual({ kind: "revision", anchor: "cc/codex:9" });
  });

  // Opening a comment ALSO writes a comment mark across the body range it points at, so the
  // transaction genuinely contains a body edit. Calling that a revision would be technically
  // defensible and completely useless to a reader.
  test("opening a thread reads as a comment even though it also edits the body", () => {
    expect(classifyTxnActivity([bodyMark, openThread]).kind).toBe("comment");
    expect(classifyTxnActivity([openThread, bodyMark]).kind).toBe("comment");
  });

  test("a reply outranks a body edit in the same transaction", () => {
    expect(classifyTxnActivity([bodyInsert, replyInThread]).kind).toBe("reply");
  });
});

describe("the classifier degrades instead of throwing", () => {
  // A transaction off the wire is untrusted input. A feed that crashes on one odd shape is
  // worse than a feed that calls it by the wrong noun.
  test("unknown, empty, and malformed ops fall back to a revision", () => {
    expect(classifyTxnActivity([])).toEqual({ kind: "revision" });
    expect(classifyTxnActivity([{ op: "who-knows" }])).toEqual({ kind: "revision" });
    expect(classifyTxnActivity([null, 42, "nonsense", undefined])).toEqual({ kind: "revision" });
  });

  test("a malformed island id costs the link, not the classification", () => {
    // An empty agent makes serializePositionId throw; the op is still recognisably an island
    // change, so it stays a resolve-shaped event that simply cannot be linked.
    const broken = { op: "island", islandId: { agent: "", counter: 1 }, change: {} };
    expect(classifyTxnActivity([broken])).toEqual({ kind: "revision" });
  });

  test("a path with no islandId does not invent a thread", () => {
    expect(classifyTxnActivity([{ op: "splice", path: [{ slotId: "body" }], deleteIds: [] }]))
      .toEqual({ kind: "revision" });
  });
});

describe("the noun a burst reads as", () => {
  test("singular and plural per kind", () => {
    expect(activityNoun("comment", 1)).toBe("comment");
    expect(activityNoun("comment", 3)).toBe("comments");
    expect(activityNoun("reply", 1)).toBe("reply");
    expect(activityNoun("reply", 2)).toBe("replies");
    expect(activityNoun("resolve", 1)).toBe("thread resolved");
    expect(activityNoun("resolve", 2)).toBe("threads resolved");
    expect(activityNoun("revision", 1)).toBe("revision");
    expect(activityNoun("revision", 9)).toBe("revisions");
  });
});
