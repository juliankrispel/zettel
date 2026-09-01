import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { loadDoc } from "@zettel/collaboration";
import { groupsIn } from "../src/arrangement.ts";

/** A doc built from alternating markers and text, the shape every fixture here needs. */
const docOf = (blocks: readonly { readonly type: string; readonly text: string }[]) => {
  const nodes = blocks.flatMap((b, i) => [
    marker(pid("julian", i * 2), b.type),
    text(pid("julian", i * 2 + 1), b.text),
  ]);
  return loadDoc(serialize(doc(...nodes)), []);
};

test("a heading opens a group and the links beneath it are its members", () => {
  const d = docOf([
    { type: "heading", text: "Margins & threads" },
    { type: "paragraph", text: "· [[margin]] · [[question-cards]]" },
  ]);

  assert.deepEqual(groupsIn(d), [
    { title: "Margins & threads", level: 1, note: "", members: ["margin", "question-cards"] },
  ]);
});

test("heading depth is the group's depth, and three is as deep as it goes", () => {
  const d = docOf([
    { type: "heading", text: "The shelf" },
    { type: "heading-2", text: "Anchors" },
    { type: "paragraph", text: "[[comment-anchor-resolution]]" },
    { type: "heading-3", text: "Deeper" },
    { type: "paragraph", text: "[[margin]]" },
  ]);
  assert.deepEqual(groupsIn(d).map((g) => [g.title, g.level]), [
    ["The shelf", 1], ["Anchors", 2], ["Deeper", 3],
  ]);
});

test("the first link-free paragraph under a heading is the group's note", () => {
  const d = docOf([
    { type: "heading", text: "Margins & threads" },
    { type: "paragraph", text: "Everything about the panel beside the text." },
    { type: "paragraph", text: "[[margin]]" },
    { type: "paragraph", text: "A second sentence the shelf does not show." },
  ]);
  const [group] = groupsIn(d);
  assert.equal(group!.note, "Everything about the panel beside the text.");
  assert.deepEqual(group!.members, ["margin"]);
});

test("a member named twice in one group is one member", () => {
  const d = docOf([
    { type: "heading", text: "Margins" },
    { type: "paragraph", text: "[[margin]] and again [[margin]]" },
  ]);
  assert.deepEqual(groupsIn(d)[0]!.members, ["margin"]);
});

// A RECORD CAN BE IN TWO GROUPS. This is the property that makes the arrangement a tree AND
// tags at once, so it is pinned rather than left to emerge.
test("a member in two groups appears in both", () => {
  const d = docOf([
    { type: "heading", text: "Margins" },
    { type: "paragraph", text: "[[margin]]" },
    { type: "heading", text: "Sync" },
    { type: "paragraph", text: "[[margin]]" },
  ]);
  assert.deepEqual(groupsIn(d).map((g) => g.members), [["margin"], ["margin"]]);
});

test("a link above the first heading is not a member of anything", () => {
  const d = docOf([
    { type: "paragraph", text: "[[margin]] — an orphan" },
    { type: "heading", text: "Margins" },
    { type: "paragraph", text: "[[question-cards]]" },
  ]);
  assert.deepEqual(groupsIn(d), [
    { title: "Margins", level: 1, note: "", members: ["question-cards"] },
  ]);
});

test("a document with no headings arranges nothing, and does not throw", () => {
  const d = docOf([{ type: "paragraph", text: "Just prose, with a [[margin]] in it." }]);
  assert.deepEqual(groupsIn(d), []);
});
