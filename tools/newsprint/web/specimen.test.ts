// @vitest-environment jsdom
// tools/newsprint/web/specimen.test.ts
//
// THE RECORD'S OWN ORPHAN. Thread 379.anVsaWFu is RESOLVED AND ORPHANED -- a gate that hunts
// it under "orphaned only" fails for the wrong reason. Fixture replica: txns=177 · atoms=12925
// · markOps=158 (a COPY; the live record was never written).
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { Client } from "../../collab-proto/src/client-core.ts";
import { classify, groupLine, ORPHAN_SENTENCE } from "./threads.ts";
import { renderMarginalia } from "./marginalia.ts";
import { renderPane } from "./pane.ts";

// Same registration every other reader in this suite performs (threads.test.ts, pane.test.ts,
// marginalia-visible.test.ts): `readThreads` decodes comment-thread islands through the type
// registry, which is empty until this runs. Without it every thread here reads as replies:[].
registerCommentIsland();

const HANDLE = "379.anVsaWFu";
// Read rather than `import ... with { type: "json" }`: import attributes are a portability bet
// across the loader/vitest/tsc trio, and this fixture is data, not a module.
const WEB_DIR = dirname(fileURLToPath(import.meta.url));
const specimen = JSON.parse(
  readFileSync(join(WEB_DIR, "fixtures/specimen.json"), "utf8"),
) as { base: unknown; txns: { name: string; json: string }[] };

test("the specimen is a resolved orphan — prove the fixture before the property", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const v = classify(c.doc).group.find((x) => x.thread.handle === HANDLE)!;
  expect(v.orphaned).toBe(true);
  expect(v.resolved).toBe(true);
  expect(v.thread.anchor!.to).toBe(v.thread.anchor!.from);
  expect(v.thread.replies.length, "there is a conversation to read").toBeGreaterThan(0);
});

test("it is reachable from the expanded group, and reads end to end", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const railEl = document.createElement("aside");
  const paneEl = document.createElement("div");
  document.body.append(railEl, paneEl);
  const r = classify(c.doc);

  // It is counted in BOTH numbers, and listed once.
  expect(groupLine(r.counts)).toMatch(/ 1 orphaned$/);
  expect(r.group.filter((v) => v.thread.handle === HANDLE).length).toBe(1);

  renderMarginalia({ doc: c.doc, railEl, editorEl: document.createElement("div"), activeHandle: null, onOpen: () => {} });
  const entry = railEl.querySelector<HTMLElement>(`details.rail-group [data-thread="${HANDLE}"]`);
  expect(entry, "the orphan is IN the expanded group, not merely counted").not.toBe(null);

  const view = r.group.find((v) => v.thread.handle === HANDLE)!;
  renderPane({ view, paneEl, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(paneEl.textContent).toContain(ORPHAN_SENTENCE);
  for (const reply of view.thread.replies.filter((x) => !x.deleted)) {
    expect(paneEl.textContent, "every turn of the conversation is readable").toContain(reply.text.slice(0, 24));
  }
  expect(paneEl.textContent).not.toMatch(/detached|dead|lost|broken/);
});

// Fix round 1 gate 1. The specimen's body slot holds three blocks from THREE transactions by
// TWO agents (julian.381-428 seq32 julian, claude-cowork.1639-2467 seq33 claude-cowork,
// julian.429-457 seq34 julian), every one typed REPLY_CONT ("paragraph") because they predate
// the reply/continuation distinction. A reader keyed on marker TYPE alone (this file's first
// merged fix) opens on block 1 and never closes, so blocks 2 and 3 fold into block 1's Reply —
// claude-cowork's paragraph renders under julian's byline. This asserts the three turns stay
// separate, in seq order, each under its own author, through both readThreads (`classify`) and
// the rendered pane's bylines — the two places a reader could still get this wrong independently.
test("gate 1: per-turn authorship is preserved, not folded across a change of author", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const view = classify(c.doc).group.find((x) => x.thread.handle === HANDLE)!;

  expect(view.thread.replies.length, "three transactions, not one folded reply").toBe(3);
  expect(view.thread.replies.map((r) => r.author)).toEqual(["julian", "claude-cowork", "julian"]);
  expect(view.thread.replies[0]!.text).toContain("it's hard to understand what this means exactly");
  expect(view.thread.replies[1]!.text).toContain("Fair");
  expect(view.thread.replies[1]!.text).toContain("physics poetry");
  expect(view.thread.replies[2]!.text).toContain("Yes I like that lets do that");

  const paneEl = document.createElement("div");
  document.body.append(paneEl);
  renderPane({ view, paneEl, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  const bylines = [...paneEl.querySelectorAll<HTMLElement>(".turn-byline")].map((el) => el.textContent);
  expect(bylines, "one .turn per Reply, bylines in seq order").toEqual(["julian", "claude-cowork", "julian"]);
  // Each turn's OWN body must carry its OWN author's words — not just "somewhere on the page".
  const turns = [...paneEl.querySelectorAll<HTMLElement>(".turn")];
  expect(turns[0]!.textContent).toContain("it's hard to understand");
  expect(turns[1]!.textContent).toContain("physics poetry");
  expect(turns[1]!.textContent, "claude-cowork's words must not have landed in julian's turn").not.toContain("Yes I like that lets do that");
  expect(turns[2]!.textContent).toContain("Yes I like that lets do that");
});

// Fix round 2, minor: the fix recovers FOUR legacy threads in this specimen, not just 379 --
// 0.anVsaWFu (4 turns), 133.anVsaWFu (3), 328.anVsaWFu (2), 379.anVsaWFu (3, gated above) --
// twelve conversational turns that were entirely invisible before round 1, including inside
// `zettel summon`'s guest briefing (which quotes readThreads). Only 379 had a dedicated gate;
// this pins the other three so the recovery isn't silently unpinned. Also a fact about the
// corpus, not the code: none of these four threads has two CONSECUTIVE blocks by the same
// agent, which is why the agent-mismatch arm of `opensNewReply` is SUFFICIENT to separate every
// legacy reply here -- a record where two consecutive legacy blocks shared an agent would need
// a different signal (there isn't one; a same-agent multi-paragraph legacy reply would be
// unrecoverable from marker type and agent alone), but this record never does that.
test("the fix recovers three OTHER legacy threads too, not just 379 — counts and author order", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const threads = readThreads(c.doc);
  const authorsOf = (handle: string) => threads.find((t) => t.handle === handle)!.replies.map((r) => r.author);

  expect(authorsOf("0.anVsaWFu")).toEqual(["julian", "advisor/claude", "julian", "claude-cowork"]);
  expect(authorsOf("133.anVsaWFu")).toEqual(["julian", "claude-cowork", "julian"]);
  expect(authorsOf("328.anVsaWFu")).toEqual(["julian", "claude-cowork"]);
});
