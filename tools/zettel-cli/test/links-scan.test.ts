import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, island, pid, applyOp, addMark } from "@zettel/model";
import { bodyReadings } from "../src/reading.ts";
import { linkMatches, linksInBlock } from "../src/links.ts";

test("linkMatches finds a name and its display extent, brackets included", () => {
  const found = linkMatches("see [[margin]] for more");
  assert.deepEqual(found, [{ name: "margin", from: 4, to: 14 }]);
});

test("linkMatches refuses the empty name rather than yielding a nameless link", () => {
  assert.deepEqual(linkMatches("[[]] and [[   ]]"), []);
});

test("a name may contain a slash, because collided names lengthen", () => {
  assert.deepEqual(linkMatches("[[docs/margin]]").map((m) => m.name), ["docs/margin"]);
});

test("unclosed brackets are not a link; nesting yields the inner name", () => {
  assert.deepEqual(linkMatches("[[open and [[a[[b]]").map((m) => m.name), ["b"]);
});

// The URL `link` MARK (Cmd+K, packages/editor/src/link-door.test.ts) is a different thing and
// they do not interact: the scan reads a block's TEXT, never its marks. Stated as a test so
// nobody unifies them later on the grounds that both are "links".
test("a [[name]] carrying a URL link mark is still exactly one record-link occurrence", () => {
  let d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]] x"));
  d = applyOp(d, addMark(d, 4, 14, "link", pid("base", 90), "https://example.com"));
  const found = linksInBlock(bodyReadings(d)[0]!);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.name, "margin");
});

test("a link in a plain block lands on the brackets in RECORD space", () => {
  const d = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "see [[margin]] x"));
  const block = bodyReadings(d)[0]!;
  const [link] = linksInBlock(block);
  assert.equal(link!.name, "margin");
  assert.equal(link!.site.kind, "block");
  // "see " is 4 chars, "[[margin]]" is 10 — and with no inline object the two spaces coincide.
  assert.deepEqual([link!.site.from, link!.site.to], [4, 14]);
});

// THE OBJECT AXIS. An island displays as a 2-code-unit emoji and occupies ONE record position,
// so a link after it sits at a DIFFERENT record offset than its display index. A scanner that
// skips recordRangeIn is green on every test above and wrong here. Board row 46, rebuilt.
const withIslandThenText = (body: string) =>
  doc(marker(pid("base", 0), "paragraph"), island(pid("isl", 0), "mystery", {}, {}), text(pid("base", 1), body));

test("a link preceded by an inline object lands in record space, not display space", () => {
  const d = withIslandThenText("[[margin]]"); // helper: island, then the literal link text
  const block = bodyReadings(d)[0]!;
  const [link] = linksInBlock(block);

  const displayIndex = block.text.indexOf("[[margin]]");
  assert.ok(displayIndex > 0, "fixture must place the object BEFORE the link");
  assert.notEqual(link!.site.kind === "block" && link!.site.from, displayIndex,
    "record offset must differ from the display index — if these are equal the fixture has no object in it");

  // The island is one record position; the link starts immediately after it.
  assert.deepEqual(
    [link!.site.kind === "block" ? link!.site.from : -1, link!.site.kind === "block" ? link!.site.to : -1],
    [1, 11],
  );
});
