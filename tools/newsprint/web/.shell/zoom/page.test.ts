// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { footSentence, goneThreads, mountFoot, owedState, passageGone } from "./page.ts";

// WITHOUT THIS EVERY ASSERTION BELOW PASSES WHILE MEASURING NOTHING. `readThreads` decodes
// comment-thread islands through a registry that is empty until this runs, and an unregistered
// read does not throw -- every thread comes back with `replies: []`. The last test in this file
// asserts a non-zero reply count precisely so that omitting this cannot go quiet.
registerCommentIsland();

const PROSE = "Insulin is a peptide hormone produced by the beta cells of the pancreas.";

/** An unresolved conversation whose passage was deleted: the shape the foot exists to count. */
const withLostPassage = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const kept = client.comment(1, 8, "test", 1_785_000_000_000).handle;   // "Insulin"
  const lost = client.comment(14, 21, "test", 1_785_000_000_001).handle; // "peptide"
  client.deleteRange(14, 7, "test", 1_785_000_000_002);
  return { client, base, kept, lost };
};

test("the fixture really loses a passage — prove the fixture before trusting a count", () => {
  const { client, kept, lost } = withLostPassage();
  const threads = new Map([...goneThreads(client.doc)].map((t) => [t.handle, t]));
  expect(threads.has(lost), "the deleted passage's thread must read as gone").toBe(true);
  expect(threads.has(kept), "the surviving passage's thread must not").toBe(false);
  const gone = threads.get(lost)!;
  // An orphan is ZERO-WIDTH, not null: the anchor collapses to a point rather than vanishing.
  expect(gone.anchor).not.toBeNull();
  expect(gone.anchor!.to).toBe(gone.anchor!.from);
  expect(passageGone(gone)).toBe(true);
});

test("the foot counts an unresolved lost passage, and names the first", () => {
  const { client, lost } = withLostPassage();
  const gone = goneThreads(client.doc);
  expect(gone).toHaveLength(1);
  expect(gone[0]!.handle).toBe(lost);
  expect(footSentence(gone.length)).toBe("1 conversation whose passage is gone ›");
  expect(footSentence(3)).toBe("3 conversations whose passage is gone ›");
});

// RESOLVED WINS THE TIEBREAK, and this is the fixture that proves it rather than a comment
// claiming it. A thread that is both resolved and gone belongs in neither list: the foot is a
// door to unfinished business, and this conversation is finished.
test("a resolved-and-gone conversation is not counted as gone", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const both = client.comment(14, 21, "test", 1_785_000_000_000).handle;
  client.resolve(both, "test", 1_785_000_000_001);
  client.deleteRange(14, 7, "test", 1_785_000_000_002);

  const threads = goneThreads(client.doc);
  expect(threads).toHaveLength(0);
});

// THE SPECIMEN'S ONLY ORPHAN IS ALSO RESOLVED -- specimen.test.ts:4-6 warns that a gate hunting
// it under "orphaned only" fails for the wrong reason. So the real record's honest answer here is
// ZERO, and a reader who expected 1 would "fix" a correct number. This pins that, and the test
// above pins that the count is reachable at all; neither alone can fail correctly.
test("the committed specimen's foot is 0, because its one orphan is resolved", () => {
  const web = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
  const specimen = JSON.parse(readFileSync(join(web, "fixtures/specimen.json"), "utf8")) as {
    base: unknown; txns: { name: string; json: string }[];
  };
  const client = new Client("cc/zoom", JSON.stringify(specimen.base), specimen.txns);

  expect(goneThreads(client.doc)).toHaveLength(0);

  // ...and the registry really is live, so the zero above is a measurement and not the silence
  // of an unregistered reader. Some thread in a 177-txn record has replies.
  const replies = readThreads(client.doc).reduce((n, t) => n + t.replies.length, 0);
  expect(replies, "registerCommentIsland() did not take effect").toBeGreaterThan(0);
});

// The state dot's whole derivation. DELIBERATELY SHAPE-ONLY: `unansweredFor`'s definition of
// "owed" is about to become mention-only, so this asserts a count and a first handle and says
// nothing about WHY a thread qualifies -- it must stay green across that change. It does need a
// non-zero case, though: a gate that only ever sees zero cannot tell a working reader from one
// hardwired to none.
test("owed state is a length and a first handle, and nothing about why", () => {
  const { client, base, kept } = withLostPassage();

  // Nothing owed yet -- nobody has spoken.
  expect(owedState(client.doc, "julian")).toEqual({ count: 0, first: null });

  // Somebody else speaks, and names julian. Now one thing waits.
  const nik = new Client("nik", base, client.files());
  nik.replyMarkdown(kept, "What does @julian think?", "test", 1_785_000_000_010, ["julian"]);
  const after = new Client("julian", base, nik.files());

  const owed = owedState(after.doc, "julian");
  expect(owed.count).toBe(1);
  expect(owed.first).toBe(kept);

  // ...and it is not owed to the seat that spoke it.
  expect(owedState(after.doc, "nik").count).toBe(0);
});

test("the foot renders a door at one or more, and nothing at zero", () => {
  const { client, lost } = withLostPassage();
  const host = document.createElement("div");
  document.body.append(host);
  const opened: string[] = [];
  const foot = mountFoot(host, (thread) => opened.push(thread));
  try {
    foot.render(client.doc);
    const door = host.querySelector<HTMLButtonElement>(".zoom-foot-door")!;
    expect(door.textContent).toBe("1 conversation whose passage is gone ›");
    door.click();
    expect(opened).toEqual([lost]);

    // A record with nothing lost gets no line and no rule under its last paragraph.
    const clean = new Client("julian", serialize(doc(
      marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE),
    )));
    foot.render(clean.doc);
    expect(host.childElementCount).toBe(0);
  } finally {
    foot.destroy();
    host.remove();
  }
});
