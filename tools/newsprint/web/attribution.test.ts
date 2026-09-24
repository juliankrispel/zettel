// @vitest-environment jsdom
import { describe, expect, test } from "vitest";
import {
  apply,
  doc,
  marker,
  pid,
  serialize,
  spliceAt,
  text,
  tx,
} from "@zettel/model";
import { project } from "@zettel/projection";
import { txnToJson, txnToJsonV1, envelopeOf } from "@zettel/collaboration";
import { loadDoc } from "@zettel/collaboration";
import {
  agentShaped,
  applyBlockCaptions,
  blockCaptions,
  claimsFromFiles,
  laneMarkText,
  buildAttributionIndex,
  captionText,
  createAttributionPainter,
  createAttributionIndexCache,
  formatClaimedTime,
  mastheadAttribution,
  renderMastheadAttribution,
  syncHoverCaption,
  syncCaretCaption,
  timestampedCommitLocal,
} from "./attribution.ts";

const claims = (...items: { agent: string; range: string; time?: number }[]) => buildAttributionIndex(items);

test("G-4: agent italic is grammar, not registry", () => {
  expect(agentShaped("julian")).toBe(false);
  expect(agentShaped("advisor/claude")).toBe(true);
  expect(agentShaped("cc/confident-pasteur-d734d6")).toBe(true);
});

test("G-1: mixed block requires +N and equal counts break lexicographically", () => {
  const d = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("bob", 0), "bb"),
    text(pid("alice", 0), "aa"),
  );
  const index = claims(
    { agent: "bob", range: "0-1", time: 10 },
    { agent: "alice", range: "0-1", time: 20 },
  );

  const first = blockCaptions(d, index);
  const second = blockCaptions(d, index);

  expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  expect(first).toHaveLength(1);
  expect(first[0]!.seat).toBe("alice");
  expect(first[0]!.others).toBe(1);
  expect(captionText(first[0]!, 20)).toContain("alice +1");
});

test("G-1: a majority hand in a mixed block is still not a bare name", () => {
  const d = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("julian", 0), "abc"),
    text(pid("claude", 0), "d"),
  );
  const [caption] = blockCaptions(d, claims({ agent: "julian", range: "0-2" }, { agent: "claude", range: "0" }));
  expect(caption).toMatchObject({ seat: "julian", others: 1 });
  expect(captionText(caption!)).toContain("julian +1");
  expect(laneMarkText(caption!)).toBe("J+1");
});

test("G-2: undated renders visibly in masthead and caption", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), text(pid("julian", 0), "hello"));
  const index = claims({ agent: "m", range: "0" }, { agent: "julian", range: "0-4" });
  const host = document.createElement("header");
  renderMastheadAttribution(host, mastheadAttribution(d, index));
  const [caption] = blockCaptions(d, index);

  expect(host.textContent).toContain("revised time unclaimed");
  expect(formatClaimedTime(undefined).text).toBe("time unclaimed");
  expect(captionText(caption!)).toContain("time unclaimed");
});

test("L0: delete-only txns move revised time but do not add a seat", () => {
  const yesterday = 100;
  const today = 200;
  const base = doc(
    marker(pid("julian", 0), "paragraph"),
    text(pid("julian", 1), "keep"),
    marker(pid("julian", 5), "paragraph"),
    text(pid("julian", 6), "drop"),
  );
  const deleted = apply(base, tx(
    { origin: "delete", agent: "claude" },
    { op: "splice", deleteIds: [pid("julian", 5), pid("julian", 6), pid("julian", 7), pid("julian", 8), pid("julian", 9)], livenessId: pid("claude", 0) },
  ));
  const masthead = mastheadAttribution(deleted, claims(
    { agent: "julian", range: "0-9", time: yesterday },
    { agent: "claude", range: "0", time: today },
  ));

  expect(masthead.seats.map((s) => s.seat)).toEqual(["julian"]);
  expect(masthead.revisedTime).toBe(today);
});

test("L0: marker-only seats do not enter the byline", () => {
  const d = doc(marker(pid("outline", 0), "paragraph"), text(pid("julian", 0), "words"));
  const masthead = mastheadAttribution(d, claims(
    { agent: "outline", range: "0", time: 100 },
    { agent: "julian", range: "0-4", time: 100 },
  ));
  expect(masthead.seats.map((s) => s.seat)).toEqual(["julian"]);
});

test("L1 named limit: deleting another hand leaves caption live-only", () => {
  const base = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("julian", 0), "old"),
    text(pid("claude", 0), "new"),
  );
  const trimmed = apply(base, tx(
    { origin: "delete", agent: "claude" },
    { op: "splice", deleteIds: [pid("claude", 0), pid("claude", 1), pid("claude", 2)], livenessId: pid("claude", 3) },
  ));
  const [caption] = blockCaptions(trimmed, claims(
    { agent: "m", range: "0" },
    { agent: "julian", range: "0-2", time: 100 },
    { agent: "claude", range: "0-3", time: 200 },
  ));

  expect(caption).toMatchObject({ seat: "julian", others: 0, time: 100 });
  expect(captionText(caption!, 100)).toContain("julian · just now");
});

test("claims survive a signed (tv:1) envelope file", () => {
  // A signed record's files are tv:1 (key + sig alongside the tv:0 fields). The masthead's
  // claims walk must speak both dialects, or opening any signed record throws before mount.
  const base = doc(marker(pid("base", 0), "paragraph"));
  const t1 = tx({ origin: "insert", agent: "alice" }, spliceAt(base, 1, 0, [text(pid("alice", 0), "a")]));
  const signed = { name: "alice.0.json", json: txnToJsonV1({ ...envelopeOf(t1, "0", "test", { seq: 1, time: 1_000 }), key: "MCowTESTKEY" }) };

  expect(claimsFromFiles([signed])).toEqual([{ agent: "alice", range: "0", time: 1_000 }]);
});

test("G-3: meta.time never reorders replay or projection", () => {
  const base = serialize(doc(marker(pid("base", 0), "paragraph")));
  const t1 = tx({ origin: "insert", agent: "alice" }, spliceAt(doc(marker(pid("base", 0), "paragraph")), 1, 0, [text(pid("alice", 0), "a")]));
  const d1 = apply(doc(marker(pid("base", 0), "paragraph")), t1);
  const t2 = tx({ origin: "insert", agent: "bob" }, spliceAt(d1, 2, 0, [text(pid("bob", 0), "b")]));
  const timed = [
    { name: "alice.0.json", json: txnToJson(envelopeOf(t1, "0", "test", { seq: 1, time: 1_000 })) },
    { name: "bob.0.json", json: txnToJson(envelopeOf(t2, "0", "test", { seq: 2, time: 2_000 })) },
  ];
  const untimed = [
    { name: "alice.0.json", json: txnToJson(envelopeOf(t1, "0", "test", { seq: 1 })) },
    { name: "bob.0.json", json: txnToJson(envelopeOf(t2, "0", "test", { seq: 2 })) },
  ];
  const timedDoc = loadDoc(base, timed, () => {}, () => {});
  const untimedDoc = loadDoc(base, untimed, () => {}, () => {});

  expect(serialize(timedDoc)).toBe(serialize(untimedDoc));
  expect(JSON.stringify(project(timedDoc))).toBe(JSON.stringify(project(untimedDoc)));
});

test("keypress repaint attribution cache rebuilds only when the ledger grows", () => {
  const base = doc(marker(pid("base", 0), "paragraph"));
  const t1 = tx({ origin: "insert", agent: "alice" }, spliceAt(base, 1, 0, [text(pid("alice", 0), "a")]));
  const d1 = apply(base, t1);
  const t2 = tx({ origin: "insert", agent: "bob" }, spliceAt(d1, 2, 0, [text(pid("bob", 0), "b")]));
  const files = [
    { json: txnToJson(envelopeOf(t1, "0", "test", { seq: 1, time: 1_000 })) },
    { json: txnToJson(envelopeOf(t2, "0", "test", { seq: 2, time: 2_000 })) },
  ];
  let builds = 0;
  const cache = createAttributionIndexCache((claims) => {
    builds++;
    return buildAttributionIndex(claims);
  });

  expect(cache(files)).toBe(cache(files));
  expect(builds).toBe(1);

  files.push({ json: txnToJson(envelopeOf(tx({ origin: "noop", agent: "carol" }), "0", "test", { seq: 3, time: 3_000 })) });

  cache(files);
  // ONE cold build, then an APPEND -- not a second whole-history rebuild. This assertion used to
  // read `toBe(2)`, encoding the rebuild-per-keystroke behaviour as correct; it was the thing that
  // made typing cost O(entire history) per character. See createAttributionIndexCache.
  expect(builds).toBe(1);
});

test("an appended transaction parses ONLY the new file, not the whole log", () => {
  const base = doc(marker(pid("base", 0), "paragraph"));
  const mk = (agent: string, seq: number) =>
    txnToJson(envelopeOf(tx({ origin: "insert", agent }, spliceAt(base, 1, 0, [text(pid(agent, 0), "a")])), "0", "test", { seq, time: seq * 1_000 }));
  // `json` is a GETTER, so every parse of a file is counted -- the cost is measured, not inferred.
  let reads = 0;
  const file = (agent: string, seq: number) => { const j = mk(agent, seq); return { get json() { reads++; return j; } }; };
  const files = [file("alice", 1), file("bob", 2), file("carol", 3)];
  const cache = createAttributionIndexCache();

  cache(files);
  const afterCold = reads;
  // Cold: every file parsed once, plus one read to remember the prefix boundary.
  expect(afterCold).toBe(4);

  files.push(file("dave", 4));
  cache(files);
  // THE HEADLINE: an appended transaction costs TWO reads -- ONE of them a parse of the new file,
  // the other re-reading the new boundary. Four files in, the whole-log rebuild would read four
  // and parse four; on the real board it parsed two thousand, every keystroke.
  expect(reads - afterCold).toBe(2);
});

test("the incremental index is identical to a whole-history rebuild", () => {
  const base = doc(marker(pid("base", 0), "paragraph"));
  const mk = (agent: string, seq: number, range = "0") =>
    ({ json: txnToJson(envelopeOf(tx({ origin: "insert", agent }, spliceAt(base, 1, 0, [text(pid(agent, 0), "a")])), range, "test", { seq, time: seq * 1_000 })) });
  const files = [mk("alice", 1), mk("bob", 2), mk("alice", 3, "1-4"), mk("carol", 4)];
  const cache = createAttributionIndexCache();
  // grown one file at a time, the way a keystroke grows it
  let incremental = cache(files.slice(0, 1));
  for (let n = 2; n <= files.length; n++) incremental = cache(files.slice(0, n));
  const whole = buildAttributionIndex(claimsFromFiles(files));
  expect([...incremental.byId.entries()].sort()).toEqual([...whole.byId.entries()].sort());
  expect(incremental.newestRecordTime).toBe(whole.newestRecordTime);
});

test("a changed prefix (a different record) rebuilds rather than folding onto the wrong index", () => {
  const base = doc(marker(pid("base", 0), "paragraph"));
  const mk = (agent: string, seq: number) =>
    ({ json: txnToJson(envelopeOf(tx({ origin: "insert", agent }, spliceAt(base, 1, 0, [text(pid(agent, 0), "a")])), "0", "test", { seq, time: seq * 1_000 })) });
  const cache = createAttributionIndexCache();
  const first = cache([mk("alice", 1), mk("bob", 2)]);
  expect(first.byId.has("alice:0")).toBe(true);
  // a DIFFERENT record that happens to be longer: nothing of the old one may survive
  const other = cache([mk("dave", 5), mk("erin", 6), mk("frank", 7)]);
  expect(other.byId.has("alice:0")).toBe(false);
  expect(other.byId.has("dave:0")).toBe(true);
});

test("keypress repaint attribution paint is deferred and coalesced", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), text(pid("julian", 0), "hello"));
  const editorEl = document.createElement("div");
  const block = document.createElement("p");
  block.dataset["z"] = "m:0";
  editorEl.append(block);
  const mastheadEl = document.createElement("header");
  const deferred: (() => void)[] = [];
  const painter = createAttributionPainter({
    editorEl,
    mastheadEl,
    doc: () => d,
    index: () => claims({ agent: "julian", range: "0-4", time: 1_000 }),
    defer: (fn) => { deferred.push(fn); },
  });

  painter.schedule();
  painter.schedule();

  expect(deferred).toHaveLength(1);
  expect(block.hasAttribute("data-attribution-caption")).toBe(false);

  deferred[0]!();

  expect(block.getAttribute("data-attribution-caption")).toContain("julian");
  expect(mastheadEl.textContent).toContain("julian");
});

test("block captions scan runs once instead of asking live offsets per block", () => {
  const d = doc(
    marker(pid("m", 0), "paragraph"),
    text(pid("julian", 0), "hello"),
    marker(pid("m", 1), "paragraph"),
    text(pid("alex", 0), "world"),
  );
  const guardedDoc = {
    ...d,
    store: new Proxy(d.store, {
      get(target, prop, receiver) {
        if (prop === "positionIdAt") return () => { throw new Error("positionIdAt must not run during block captions"); };
        return Reflect.get(target, prop, receiver);
      },
    }),
  };

  expect(blockCaptions(guardedDoc, claims(
    { agent: "julian", range: "0-4", time: 1_000 },
    { agent: "alex", range: "0-4", time: 2_000 },
  ))).toEqual([
    { blockId: "m:0", seat: "julian", others: 0, time: 1_000 },
    { blockId: "m:1", seat: "alex", others: 0, time: 2_000 },
  ]);
});

test("DOM: masthead italicizes agent-shaped seats and block captions skip empty blocks", () => {
  const mastheadHost = document.createElement("header");
  renderMastheadAttribution(mastheadHost, {
    seats: [
      { seat: "julian", liveCount: 4, agentShaped: false },
      { seat: "advisor/claude", liveCount: 2, agentShaped: true },
    ],
    revisedTime: 1_000,
  }, 1_000);
  expect(mastheadHost.textContent).toContain("julian, advisor/claude · revised just now");
  expect(mastheadHost.querySelector("em")?.textContent).toBe("advisor/claude");

  const editorEl = document.createElement("div");
  const p = document.createElement("p");
  p.dataset["z"] = "m:0";
  const empty = document.createElement("p");
  empty.dataset["z"] = "m:1";
  editorEl.append(p, empty);
  applyBlockCaptions(editorEl, [{ blockId: "m:0", seat: "julian", others: 0 }], undefined, new Set(["m:0"]));
  expect(p.getAttribute("data-attribution-caption")).toContain("julian");
  expect(p.getAttribute("data-lane-mark")).toBe("J");
  expect(p.style.getPropertyValue("--zattrib-color")).not.toBe("");
  expect(empty.hasAttribute("data-attribution-caption")).toBe(false);
});

test("DOM: only the hovered block gets an attribution class", () => {
  const editorEl = document.createElement("div");
  document.body.append(editorEl);
  const p = document.createElement("p");
  p.dataset["z"] = "m:0";
  p.setAttribute("data-attribution-caption", "julian · time unclaimed");
  p.setAttribute("data-lane-mark", "J");
  p.append(document.createTextNode("hello"));
  const child = document.createElement("span");
  child.textContent = "child";
  const nested = document.createElement("span");
  nested.dataset["z"] = "m:1";
  nested.setAttribute("data-attribution-caption", "claude · time unclaimed");
  nested.setAttribute("data-lane-mark", "C");
  nested.append(child);
  p.append(nested);
  editorEl.append(p);

  syncHoverCaption(editorEl);
  child.dispatchEvent(new Event("pointermove", { bubbles: true }));

  expect(nested.classList.contains("zattrib-hover")).toBe(true);
  expect(p.classList.contains("zattrib-hover")).toBe(false);

  p.dispatchEvent(new Event("pointermove", { bubbles: true }));
  expect(p.classList.contains("zattrib-hover")).toBe(true);
  expect(nested.classList.contains("zattrib-hover")).toBe(false);

  syncCaretCaption(editorEl);
  expect(p.classList.contains("zattrib-caret")).toBe(false);
});

test("generic newsprint typing adapter stamps a fresh meta.time claim", () => {
  const txn = tx({ origin: "edit", agent: "julian" });
  const seen: number[] = [];
  const commit = timestampedCommitLocal((_txn, _door, time) => {
    seen.push(time);
    return { name: "julian.1.json", json: "{}" };
  }, () => 1234);

  expect(commit(txn, "test")).toEqual({ name: "julian.1.json", json: "{}" });
  expect(seen).toEqual([1234]);
});

// A DEFERRED PAINT THAT LANDS AFTER THE EDITOR IS GONE (the reachability round, defect E).
//
// `schedule()` defers, and the editor can be legitimately absent -- before boot's first mount
// completes, or between an `editor.destroy()` and the next mount, for any future remount. So a
// paint scheduled just before that window opens can run with `editor === null`, and main.ts's
// accessor -- `() => editor!.doc`, a non-null assertion over a variable that is legitimately
// null -- threw `TypeError: Cannot read properties of null (reading 'doc')`. (The original way
// this was discovered was the time machine's scrub mode tearing the live editor down for the
// whole of a scrub session; Task 8 retired scrub, but the absence it exposed is a property of
// the mount lifecycle, not of scrub.) The type is `() => Doc | null` now: absence refuses rather
// than being asserted away, and the honest paint for "there is no document mounted" is no paint
// at all.
test("a paint scheduled before the editor was torn down skips rather than throwing", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), text(pid("julian", 0), "hello"));
  const editorEl = document.createElement("div");
  const block = document.createElement("p");
  block.dataset["z"] = "m:0";
  editorEl.append(block);
  const mastheadEl = document.createElement("header");
  const deferred: (() => void)[] = [];
  // The mount is real when the paint is SCHEDULED and gone by the time it FIRES -- the exact
  // sequence a teardown-before-remount produces (the time machine's now-retired scrub entry was
  // the original way to hit it), rather than a painter that was born without a document.
  let mounted = true;
  const painter = createAttributionPainter({
    editorEl,
    mastheadEl,
    doc: () => (mounted ? d : null),
    index: () => claims({ agent: "julian", range: "0-4", time: 1_000 }),
    defer: (fn) => { deferred.push(fn); },
  });

  painter.schedule();
  mounted = false;                       // torn down: editor gone, no doc to attribute against
  expect(() => deferred[0]!()).not.toThrow();
  expect(block.hasAttribute("data-attribution-caption")).toBe(false);
  expect(mastheadEl.textContent).toBe("");

  // And the skip is not a latch: the paint that follows the remount still lands. `pending` is
  // cleared before the absence check precisely so an editor-absent window cannot swallow the
  // first real repaint after the editor comes back.
  mounted = true;
  painter.schedule();
  expect(deferred).toHaveLength(2);
  deferred[1]!();
  expect(block.getAttribute("data-attribution-caption")).toContain("julian");
});

describe("the lane mark", () => {
  // ABSENT BY DEFAULT (amendment 1). The mark is not three depths of an always-present object:
  // it exists only where the block changed since this reader's anchor. Every gate below reads
  // the RENDERED RESULT -- what is in the editor -- rather than the lit set it was handed. A
  // version of gate 1 that counted `lit` instead would stay green while the page was covered in
  // marks, because the lit set is the input, not the outcome.
  // THREE BLOCKS, NOT TWO, and the third one is load-bearing. `applyBlockCaptions` now refuses to
  // light anything when EVERY attributed block is lit -- a mark that marks everything marks
  // nothing -- so a two-block fixture cannot light two without tripping that rule and testing the
  // suppressor instead of the thing each gate below is about. The spare block keeps every "lit"
  // case a genuine subset.
  const litFixture = () => {
    const editorEl = document.createElement("div");
    const p = document.createElement("p");
    p.dataset["z"] = "seed:0";
    const quote = document.createElement("blockquote");
    quote.dataset["z"] = "seed:10";
    const spare = document.createElement("p");
    spare.dataset["z"] = "seed:20";
    editorEl.append(p, quote, spare);
    return { editorEl, p, quote, spare };
  };
  const captions = [
    { blockId: "seed:0", seat: "julian", others: 0 },
    { blockId: "seed:10", seat: "cc/review", others: 1 },
    { blockId: "seed:20", seat: "julian", others: 0 },
  ];
  const marks = (editorEl: HTMLElement): readonly HTMLElement[] =>
    [...editorEl.querySelectorAll<HTMLElement>("[data-lane-mark]")];

  // GATE 1. Over a document this reader has seen in full, the editor contains ZERO lane marks --
  // even though both blocks have a recorded hand, which is exactly what the retired resting state
  // used to mark. The lane is empty and the contents outline has the gutter to itself.
  test("GATE 1 -- an unchanged block has no mark: a fully-read document renders none at all", () => {
    const { editorEl, p, quote } = litFixture();
    applyBlockCaptions(editorEl, captions, undefined, new Set());

    expect(marks(editorEl)).toHaveLength(0);
    expect(p.hasAttribute("data-lane-mark")).toBe(false);
    expect(quote.hasAttribute("data-lane-mark")).toBe(false);
    // The caption itself is NOT lane furniture -- it is the block's aria label and title -- so it
    // survives. This is the line that keeps gate 1 about the mark rather than about attribution.
    expect(p.getAttribute("data-attribution-caption")).toContain("julian");
  });

  // GATE 1, negative arm. A gate that only ever asserts zero passes on a painter that draws
  // nothing at all, which is the same page from the reader's side and a different bug.
  test("GATE 1 negative arm -- a document with fresh ink has exactly as many marks as changed blocks", () => {
    const { editorEl, p, quote } = litFixture();

    applyBlockCaptions(editorEl, captions, undefined, new Set(["seed:10"]));
    expect(marks(editorEl)).toHaveLength(1);
    expect(marks(editorEl)[0]).toBe(quote);

    applyBlockCaptions(editorEl, captions, undefined, new Set(["seed:0", "seed:10"]));
    expect(marks(editorEl)).toHaveLength(2);
    expect(marks(editorEl)).toEqual([p, quote]);
  });

  // A MARK THAT MARKS EVERYTHING MARKS NOTHING.
  //
  // The lane's whole job is contrast: THESE blocks changed since you were last here, those did
  // not. When the lit set covers every attributed block there is no "those", and a rule beside
  // every paragraph carries exactly as much information as no rule at all -- while costing a
  // copper stripe down the length of a document somebody is trying to read. Reported from a real
  // record: 64 blocks, 64 rules, on a record whose every transaction the reader had written.
  //
  // NO THRESHOLD, deliberately. "More than 80% is noise" is a number nobody can defend and
  // everybody re-tunes. "All of them" is the exact condition under which the mark stops
  // distinguishing anything, and it needs no constant.
  /** A document of `n` attributed blocks, every one of them lit. */
  const allLit = (n: number) => {
    const editorEl = document.createElement("div");
    const ids: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const el = document.createElement("p");
      el.dataset["z"] = `wall:${i}`;
      editorEl.append(el);
      ids.push(`wall:${i}`);
    }
    applyBlockCaptions(
      editorEl,
      ids.map((blockId) => ({ blockId, seat: "julian", others: 0 })),
      undefined,
      new Set(ids),
    );
    return marks(editorEl).length;
  };

  // A MARK THAT MARKS EVERYTHING MARKS NOTHING -- once "everything" is enough to be a wall.
  //
  // The lane is a pointer: these blocks changed, those did not. All-lit removes the "those", and
  // a rule beside every paragraph then carries as much information as no rule at all, while
  // costing a copper stripe down the whole length of a document. Reported from a real record: 64
  // blocks, 64 rules, on a record whose every transaction the reader had written themselves.
  //
  // BOTH SIDES OF THE BOUNDARY, because the first cut of this suppressed on the ratio alone and a
  // one-block document lost its only mark -- uninformative and unbearable are different
  // properties, and it is the second one that hurts.
  test("a wall of marks is suppressed; a handful is not", () => {
    expect(allLit(1), "one block that changed still points at something").toBe(1);
    expect(allLit(4), "four is still a handful").toBe(4);
    expect(allLit(5), "five all-lit is a wall").toBe(0);
    expect(allLit(64), "and the record that reported this had 64").toBe(0);
  });

  test("all-but-one is a contrast at any size, and still marks", () => {
    const editorEl = document.createElement("div");
    const ids: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      const el = document.createElement("p");
      el.dataset["z"] = `many:${i}`;
      editorEl.append(el);
      ids.push(`many:${i}`);
    }
    applyBlockCaptions(
      editorEl,
      ids.map((blockId) => ({ blockId, seat: "julian", others: 0 })),
      undefined,
      new Set(ids.slice(0, 19)),
    );
    // 19 of 20 is still telling you something true about the 19. Only ALL of them is not.
    expect(marks(editorEl)).toHaveLength(19);
  });

  test("a document with nothing attributed does not count as everything-lit", () => {
    // With no captions there are no blocks to compare, and a vacuous "all of them" must not
    // become a rule that suppresses the next real paint.
    const { editorEl } = litFixture();
    applyBlockCaptions(editorEl, [], undefined, new Set(["seed:0"]));
    expect(marks(editorEl)).toHaveLength(0);

    applyBlockCaptions(editorEl, captions, undefined, new Set(["seed:10"]));
    expect(marks(editorEl), "the next paint with real captions still marks").toHaveLength(1);
  });

  // The mark and the paint condition are set TOGETHER or not at all. A block carrying one without
  // the other is either an unpaintable hit target or an unfindable painted rule.
  test("a present mark always carries the sheet's paint condition, and an absent one carries neither", () => {
    const { editorEl, p, quote } = litFixture();
    applyBlockCaptions(editorEl, captions, undefined, new Set(["seed:10"]));

    expect(quote.getAttribute("data-lane-mark")).toBe("R+1"); // `initialOf` takes the LAST path
    expect(quote.hasAttribute("data-lane-lit")).toBe(true);   // segment: "cc/review" is R, not C.
    expect(p.hasAttribute("data-lane-mark")).toBe(false);
    expect(p.hasAttribute("data-lane-lit")).toBe(false);
  });

  // GATE 6. Reading is what clears a mark, and a repaint carrying a stale lit set is the way one
  // would come back from the dead. The painter clears every mark it is not told about -- the
  // ledger seam the amendment explicitly leaves alone.
  test("GATE 6 -- a repaint whose lit set no longer names a block removes its mark entirely", () => {
    const { editorEl, quote } = litFixture();
    applyBlockCaptions(editorEl, captions, undefined, new Set(["seed:10"]));
    expect(marks(editorEl)).toHaveLength(1);

    applyBlockCaptions(editorEl, captions, undefined, new Set());

    expect(marks(editorEl)).toHaveLength(0);
    expect(quote.hasAttribute("data-lane-lit")).toBe(false);
    // Not merely un-lit: the whole mark is gone, so there is nothing left to hover or click.
    expect(quote.hasAttribute("data-lane-mark")).toBe(false);
  });

  // GATE 4. Hover is a preview of the click, so it may only exist where the click does. The
  // resolver finds its subject with `closest("[data-lane-mark]")`, which is why an unchanged
  // block is unhoverable by construction rather than by a second condition.
  test("GATE 4 -- hover reaches a changed block and never an unchanged one", () => {
    const { editorEl, p, quote } = litFixture();
    document.body.append(editorEl);
    try {
      p.append(document.createTextNode("an unchanged paragraph"));
      const inQuote = document.createElement("span");
      inQuote.textContent = "fresh ink";
      quote.append(inQuote);
      applyBlockCaptions(editorEl, captions, undefined, new Set(["seed:10"]));
      syncHoverCaption(editorEl);

      inQuote.dispatchEvent(new Event("pointermove", { bubbles: true }));
      expect(quote.classList.contains("zattrib-hover")).toBe(true);

      p.dispatchEvent(new Event("pointermove", { bubbles: true }));
      expect(p.classList.contains("zattrib-hover")).toBe(false);
      // And the hover it had leaves with the pointer, rather than the last marked block staying
      // lit up while the reader is somewhere else entirely.
      expect(quote.classList.contains("zattrib-hover")).toBe(false);
    } finally {
      editorEl.remove();
    }
  });

  test("hover resolves to the deepest MARKED block, as the avatar did", () => {
    const { editorEl, p } = litFixture();
    const nested = document.createElement("span");
    nested.dataset["z"] = "seed:5";
    const leaf = document.createElement("em");
    nested.append(leaf);
    p.append(nested);
    applyBlockCaptions(
      editorEl,
      [...captions, { blockId: "seed:5", seat: "advisor/claude", others: 0 }],
      undefined,
      new Set(["seed:0", "seed:5"]),
    );

    // Both ancestors are marked; the inner one wins, which is the behaviour the retired avatar
    // had and the reason the resolver uses `closest` rather than a top-level scan.
    expect(leaf.closest("[data-lane-mark]")).toBe(nested);
    expect(p.hasAttribute("data-lane-mark")).toBe(true);
  });
});
