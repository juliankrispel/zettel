import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, materialize, offsetOf, pid, serialize, text } from "@zettel/model";
import { project, type ChildNode } from "@zettel/projection";
import { Client } from "../src/client-core.ts";

// REVISE MUST NOT MINT A PARENTAGE THE READING CANNOT HONOUR.
//
// `append --before/--after` computes the live parent type and refuses when `canContain` says the
// parent cannot hold the new child ("not a valid sibling placement"). `revise` never asked. It
// happily wrote a blockquote as the child of a `list`, and the projection then did the only thing
// it could with an impossible parentage: re-homed the orphan to root, where it reads AFTER the list
// instead of inside it. The author sees their block jump to the end of the document.
//
// WHAT IS AND IS NOT DAMAGED, because this cost three rounds of confusion to establish. The RECORD
// is fine: measured 2026-08-12, the raw materialization after such a revise is `alpha QUOTED gamma`
// -- the replacement sits exactly where the old block was. Only the READING moves it. So these
// gates assert the READING, and one of them pins the record as a control. A gate written against
// materialize() alone would have passed on the day the bug was live.
//
// The fix is not a new policy. It is `revise` calling the policy its sibling verb already calls.

const spanOf = (client: Client, id: ReturnType<typeof pid>, body: string) => {
  const markerOffset = offsetOf(client.doc, id);
  assert.notEqual(markerOffset, null, "the fixture's marker must be live");
  return { markerOffset: markerOffset!, contentStart: markerOffset! + 1, contentEnd: markerOffset! + 1 + body.length };
};

// COUNTERS ARE SPACED BY TEN because `text(id, "alpha")` consumes ONE COUNTER PER CHARACTER.
// Packed densely, the marker after a five-letter word takes that word's third letter's id, and the
// fixture materializes as garbage that reads exactly like a failing guard.
const listDoc = () => doc(
  marker(pid("seed", 0), "list"),
  marker(pid("seed", 1), "list-item", {}, pid("seed", 0)),
  text(pid("seed", 10), "alpha"),
  marker(pid("seed", 20), "list-item", {}, pid("seed", 0)),
  text(pid("seed", 30), "beta"),
  marker(pid("seed", 40), "list-item", {}, pid("seed", 0)),
  text(pid("seed", 50), "gamma"),
);

// The reading, flattened to its text in document order -- what a person actually sees.
const readingOrder = (client: Client): string => {
  const out: string[] = [];
  const walk = (nodes: readonly ChildNode[]): void => {
    for (const n of nodes) {
      if (n.kind === "block") {
        const t = n.inline.map((i) => (i.kind === "text" ? i.text : "")).join("");
        if (t.length > 0) out.push(t);
      }
      walk(n.children);
    }
  };
  walk(project(client.doc).children);
  return out.join("|");
};

test("revise refuses a replacement the target's live container cannot hold", () => {
  const client = new Client("agent/editor", serialize(listDoc()));
  const s = spanOf(client, pid("seed", 20), "beta");
  const before = materialize(client.doc);

  assert.throws(
    () => client.replaceBlockMarkdown(
      s.markerOffset, s.contentStart, s.contentEnd, "list-item", pid("seed", 0), "beta", "> QUOTED", "test",
    ),
    /cannot contain/,
    "a blockquote cannot live inside a list, so the write must refuse",
  );
  assert.equal(materialize(client.doc), before, "a refused revise writes nothing at all");
});

test("the reading keeps the block among its siblings", () => {
  // THE GATE THAT MATTERS. Today this reads "alpha|gamma|QUOTED": the block the author edited has
  // left its list and landed at the end of the document.
  const client = new Client("agent/editor", serialize(listDoc()));
  const s = spanOf(client, pid("seed", 20), "beta");
  try {
    client.replaceBlockMarkdown(
      s.markerOffset, s.contentStart, s.contentEnd, "list-item", pid("seed", 0), "beta", "> QUOTED", "test",
    );
  } catch { /* the refusal itself is asserted above; here only the reading is on trial */ }
  assert.equal(readingOrder(client), "alpha|beta|gamma", "no block may leave its container");
});

test("list markdown for a contained item refuses rather than ejecting it", () => {
  // The CLI PRINTS a list item as `  - beta`, so this is what a reader copying the reading types
  // back. Turning that into a block that reads at the end of the document was the worst available
  // answer; a loud no is the floor.
  const client = new Client("agent/editor", serialize(listDoc()));
  const s = spanOf(client, pid("seed", 20), "beta");
  const before = materialize(client.doc);
  assert.throws(
    () => client.replaceBlockMarkdown(
      s.markerOffset, s.contentStart, s.contentEnd, "list-item", pid("seed", 0), "beta", "- BETA", "test",
    ),
    /cannot contain/,
  );
  assert.equal(materialize(client.doc), before, "nothing written");
});

test("the record was never the victim -- control", () => {
  // Pins the finding so nobody later "hardens" this by rewriting record placement. Before the
  // guard existed the RECORD already held the replacement in the right place; only the projection
  // moved it. If this ever fails, the defect being described has changed shape.
  const client = new Client("agent/editor", serialize(listDoc()));
  assert.match(materialize(client.doc).replace(/￼/g, ""), /alpha.*beta.*gamma/s);
});

test("a top-level structural revise is untouched by the guard", () => {
  // The guard must be CONTAINMENT-shaped, not "structural revises are dangerous". A root-level
  // paragraph becoming a heading was always correct and must stay allowed.
  const base = doc(
    marker(pid("seed", 0), "paragraph"),
    text(pid("seed", 10), "first"),
    marker(pid("seed", 20), "paragraph"),
    text(pid("seed", 30), "second"),
  );
  const client = new Client("agent/editor", serialize(base));
  const s = spanOf(client, pid("seed", 20), "second");
  const result = client.replaceBlockMarkdown(s.markerOffset, s.contentStart, s.contentEnd, "paragraph", undefined, "second", "## SECOND", "test");
  assert.equal(result.insertedBlocks, 1);
  assert.equal(readingOrder(client), "first|SECOND");
});
