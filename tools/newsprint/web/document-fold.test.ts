import { describe, expect, test } from "vitest";
import { addMark, applyOp, doc, marker, offsetOf, pid, text, type Doc, type PositionId } from "@zettel/model";
import { documentFoldBlocks, planDocumentFold, type FoldBlock } from "./document-fold.ts";

const block = (
  counter: number,
  type: string,
  title: string,
  important = false,
  descendants: readonly string[] = [`a:${counter}`],
): FoldBlock => {
  const id: PositionId = { agent: "a", counter };
  return {
    id,
    key: `a:${counter}`,
    handle: `${counter}.YQ`,
    type,
    title,
    important,
    descendants: new Set(descendants),
  };
};

describe("the document fold policy", () => {
  test("keeps headings, one lede per section, questions, and changed blocks", () => {
    const blocks = [
      block(0, "heading", "First"),
      block(1, "paragraph", "The lede"),
      block(2, "paragraph", "Detail"),
      block(3, "list", "A question", true, ["a:3", "a:30"]),
      block(4, "paragraph", "Changed", true),
      block(5, "paragraph", "More detail"),
      block(6, "heading-2", "Second"),
      block(7, "list", "Question lede", true, ["a:7", "a:70"]),
      block(8, "paragraph", "Tail"),
    ];

    const plan = planDocumentFold(blocks);

    expect([...plan.hidden]).toEqual(["a:2", "a:5", "a:8"]);
    expect(plan.sections.map((section) => ({
      id: section.id,
      anchor: section.anchor.key,
      hidden: section.hidden.map((hidden) => hidden.key),
    }))).toEqual([
      { id: "a:0", anchor: "a:1", hidden: ["a:2", "a:5"] },
      // The question is the lede and appears once; it is not duplicated as a separate landmark.
      { id: "a:6", anchor: "a:7", hidden: ["a:8"] },
    ]);
    expect(plan.sectionByBlock.get("a:70")).toBe("a:6");
  });

  test("a headingless document keeps its first block and important landmarks", () => {
    const plan = planDocumentFold([
      block(0, "paragraph", "First"),
      block(1, "paragraph", "Detail"),
      block(2, "paragraph", "Unread", true),
      block(3, "paragraph", "Tail"),
    ]);

    expect([...plan.hidden]).toEqual(["a:1", "a:3"]);
    expect(plan.sections[0]?.anchor.key).toBe("a:0");
  });

  test("expanding one section leaves neighbouring sections condensed", () => {
    const blocks = [
      block(0, "heading", "One"), block(1, "paragraph", "Lede"), block(2, "paragraph", "Detail"),
      block(3, "heading", "Two"), block(4, "paragraph", "Lede"), block(5, "paragraph", "Detail"),
    ];
    expect([...planDocumentFold(blocks, new Set(["a:0"])).hidden]).toEqual(["a:5"]);
  });
});

const questionDocument = (): Doc => {
  let d = doc(
    marker(pid("a", 0), "heading"), text(pid("a", 1), "Decision"),
    marker(pid("a", 20), "paragraph"), text(pid("a", 21), "The lede"),
    marker(pid("a", 40), "paragraph"), text(pid("a", 41), "Detail"),
    marker(pid("a", 60), "list"),
    marker(pid("a", 61), "list-item", {}, pid("a", 60)), text(pid("a", 62), "Choose"),
  );
  const at = offsetOf(d, pid("a", 61))!;
  d = applyOp(d, addMark(d, at, at + 1, "kind", pid("mark", 0), "question"));
  return d;
};

test("model reduction promotes a nested question and a nested lit block to their root container", () => {
  const d = questionDocument();
  const blocks = documentFoldBlocks(d, new Set(["a:61"]));
  const list = blocks.find((candidate) => candidate.key === "a:60")!;

  expect(list.important).toBe(true);
  expect([...list.descendants]).toEqual(["a:60", "a:61"]);
  expect(planDocumentFold(blocks).hidden).not.toContain("a:60");
});
