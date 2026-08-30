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
import { Client } from "@zettel/collaboration";
import { classify, groupLine, ORPHAN_SENTENCE } from "./threads.ts";
import { partitionThreads, renderCommentsRoot } from "./comments-root.tsx";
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
  const listEl = document.createElement("div");
  const paneEl = document.createElement("div");
  document.body.append(listEl, paneEl);
  const r = classify(c.doc);

  // It is counted in BOTH numbers, and listed once.
  expect(groupLine(r.counts)).toMatch(/ 1 orphaned$/);
  expect(r.group.filter((v) => v.thread.handle === HANDLE).length).toBe(1);

  // REACHABLE FROM THE RESOLVED TAB, which is where the rail's expandable group went. This
  // specimen is a resolved orphan, and the two facts land it in different places under the two
  // partitions: the rail grouped it for being unanchored, the Comments root files it for being
  // RESOLVED. Either way the point is unchanged and is why this test exists -- an orphan must be
  // reachable and readable, not merely counted in a summary line.
  const { resolved } = partitionThreads(r);
  renderCommentsRoot(listEl, {
    open: [], resolved, tab: "resolved", unreadByThread: new Map(), activeHandle: null, viewer: "julian",
  }, { onTab: () => {}, onOpenThread: () => {} });
  const entry = listEl.querySelector<HTMLElement>(`.comments-row[data-thread="${HANDLE}"]`);
  expect(entry, "the orphan is IN the resolved tab, not merely counted").not.toBe(null);
  expect(entry?.textContent, "and it says what happened to its anchor").toContain(ORPHAN_SENTENCE);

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

// Owner's ruling, CONDITION 3: "prove the fixture before the property" at CORPUS scale. The fix
// recovers FOUR legacy threads in this specimen, not just 379 -- 0.anVsaWFu (4 turns),
// 133.anVsaWFu (3), 328.anVsaWFu (2), 379.anVsaWFu (3, gated above) -- twelve conversational
// turns entirely invisible before round 1, including inside `zettel summon`'s guest briefing
// (which quotes readThreads' `anchorText`). Asserting these against HARDCODED author arrays (the
// previous version of this test) only proves the reader matches what a human once observed and
// typed in; it does not prove the reader matches the RECORD. This decodes the ground truth from
// the fixture's own transaction bytes instead -- no import of readThreads, classify, or
// opensNewReply anywhere in the decode below -- so a regression that made both sides of a
// comparison drift together (the failure mode a hardcoded-array test cannot catch) still shows
// up here.
//
// The decode leans on one fact, verified directly against these txn files (not assumed): every
// legacy turn in this corpus is exactly ONE whole transaction file, authored by exactly one
// agent (`env.agent`), that path-splices into the thread island's `body` slot -- e.g. 379's three
// turns are three separate files (julian.381-428, claude-cowork.1639-2467, julian.429-457), never
// one txn whose ops span two agents (an Allocator mints under exactly one agent, so a single txn
// could not do that even if someone tried -- packages/model/src/ids.ts). Ordering by the
// envelope's own Lamport `seq` reproduces the causal order every reader is supposed to agree on.
interface RawEnvelope {
  readonly agent: string;
  readonly seq: number;
  readonly ops: readonly {
    readonly op?: string;
    readonly insert?: unknown;
    readonly path?: readonly { readonly islandId?: { readonly agent?: string; readonly counter?: number }; readonly slotId?: string }[];
  }[];
}

// The author of each turn of thread `<threadCounter>.julian`, in seq order, decoded from the raw
// txn JSON alone -- ground truth this test's OWN reading, independent of every reader under test.
const rawTurnAuthorsOf = (threadCounter: number): string[] => {
  const hits: { seq: number; agent: string }[] = [];
  for (const t of specimen.txns) {
    const env = JSON.parse(t.json) as RawEnvelope;
    for (const op of env.ops) {
      const step = op.path?.[0];
      if (op.op === "splice" && op.insert !== undefined &&
          step?.islandId?.agent === "julian" && step.islandId.counter === threadCounter && step.slotId === "body") {
        hits.push({ seq: env.seq, agent: env.agent });
        break; // one txn contributes at most one turn to any one thread in this corpus
      }
    }
  }
  hits.sort((a, b) => a.seq - b.seq);
  return hits.map((h) => h.agent);
};

const LEGACY_THREADS = [
  { handle: "0.anVsaWFu", counter: 0 },
  { handle: "133.anVsaWFu", counter: 133 },
  { handle: "328.anVsaWFu", counter: 328 },
  { handle: "379.anVsaWFu", counter: 379 },
];

test("corpus: readThreads' bylines agree with the RAW TXN AUTHORS on all four legacy threads", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const threads = readThreads(c.doc);
  const readAuthorsOf = (handle: string) => threads.find((t) => t.handle === handle)!.replies.map((r) => r.author);

  let total = 0;
  for (const { handle, counter } of LEGACY_THREADS) {
    const raw = rawTurnAuthorsOf(counter);
    expect(raw.length, `fixture: thread ${handle} decodes to at least one raw turn`).toBeGreaterThan(0);
    expect(readAuthorsOf(handle), `${handle}: readThreads agrees with the raw txn authors, in order`).toEqual(raw);
    total += raw.length;
  }
  expect(total, "twelve conversational turns across the four legacy threads").toBe(12);
});

// A fact about THIS corpus, not a guarantee the code enforces: none of the four legacy threads
// above has two CONSECUTIVE turns by the same agent (every one alternates author turn by turn).
// That is why `opensNewReply`'s agent-mismatch arm is SUFFICIENT to separate every legacy reply
// in this specific record, not merely an improvement -- a legacy multi-paragraph reply from a
// single agent would be unrecoverable from marker type and agent alone (nothing would distinguish
// its continuation blocks from a second reply by the same author arriving right after), and this
// record happens never to do that. Checked directly against the raw decode above, not asserted
// as a property the reader verifies -- a different corpus could violate it and would need a
// different signal.
test("fact about the corpus: no legacy thread has two consecutive turns by the same agent", () => {
  for (const { counter } of LEGACY_THREADS) {
    const authors = rawTurnAuthorsOf(counter);
    for (let i = 1; i < authors.length; i++) {
      expect(authors[i], `thread ${counter}.julian: turns ${i - 1} and ${i} are both ${authors[i]!}`).not.toBe(authors[i - 1]);
    }
  }
});
