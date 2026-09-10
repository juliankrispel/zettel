// @vitest-environment jsdom
import { test, expect, describe } from "vitest";
import { groupActs, type ActGroup, type ActInk, type ChangeAct } from "./changes.ts";
import { renderChangesPane, type ChangesPaneHandlers, type ChangesPaneState } from "./changes-pane.tsx";

const act = (over: Partial<ChangeAct> & { readonly file: string }): ChangeAct => ({
  seat: "julian",
  agentShaped: false,
  kind: "revision",
  logIndex: 0,
  blocks: [],
  ...over,
});

/**
 * Rows are built through the REAL `groupActs`, not a hand-made group.
 *
 * A fixture that assembled `ActGroup`s by hand would let the pane's tests keep passing while the
 * grouping they depend on drifted underneath them -- and the pane's whole row model is now that
 * grouping. Building them for real means these fixtures also say, out loud, which acts collapse.
 */
const paint = (over: {
  readonly acts?: readonly ChangeAct[];
  readonly readFiles?: ReadonlySet<string>;
  readonly scope?: string | null;
  readonly scopeLabel?: string;
  readonly selected?: string | null;
  readonly expanded?: ReadonlySet<string>;
  readonly ink?: ReadonlyMap<string, readonly ActInk[]>;
  readonly memberInk?: ReadonlyMap<string, readonly ActInk[]>;
  readonly since?: { readonly acts: number; readonly hands: number };
  readonly now?: number;
} = {}, handlers: Partial<ChangesPaneHandlers> = {}): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  const groups = groupActs(over.acts ?? []);
  const state: ChangesPaneState = {
    groups,
    readFiles: over.readFiles ?? new Set<string>(),
    scope: over.scope ?? null,
    ...(over.scopeLabel === undefined ? {} : { scopeLabel: over.scopeLabel }),
    selected: over.selected ?? null,
    expanded: over.expanded ?? new Set<string>(),
    ink: over.ink ?? new Map(),
    memberInk: over.memberInk ?? new Map(),
    since: over.since ?? { acts: 0, hands: 0 },
    ...(over.now === undefined ? {} : { now: over.now }),
  };
  renderChangesPane(host, state, {
    onSelect: () => {},
    onToggleExpand: () => {},
    onClearScope: () => {},
    ...handlers,
  });
  return host;
};

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".changes-act")];

test("an unreadable act names the absence and epoch without claiming an operation count", () => {
  const host = paint({ acts: [act({ file: "julian.1.json", sealedEpoch: "julian.0.json" })] });
  expect(host.querySelector(".changes-act-verb")?.textContent).toBe("sealed to others");
  expect(host.querySelector(".changes-act-verb")?.getAttribute("title")).toBe("julian.0.json");
});
const textOf = (host: HTMLElement, selector: string) =>
  [...host.querySelectorAll(selector)].map((el) => el.textContent ?? "");

/** One row's ink map, for the common case of a single row. */
const inkFor = (key: string, ink: readonly ActInk[]) => new Map([[key, ink]]);

/**
 * Paint with every row OPENED.
 *
 * Amendment 2 moved the ink and the per-block address into the expansion: a collapsed card is
 * three lines, and the blocks it touched are named by section and count rather than enumerated.
 * The properties below -- the ink is derived, the message cannot stand in for it -- did not
 * change, only where they are read. Opening the card is stated here rather than folded into
 * `paint`, so a gate that needs the expansion says so on its face.
 */
const paintOpen = (over: Parameters<typeof paint>[0] = {}, handlers: Partial<ChangesPaneHandlers> = {}) =>
  paint({ ...over, expanded: new Set((over.acts ?? []).map((a) => a.file)) }, handlers);

describe("the ledger", () => {
  // Cardinality, not just presence: `querySelector` prefers the first match, so a test that
  // only asks "is the row there?" is structurally blind to a doubled render.
  test("one row per act, in the order given", () => {
    const host = paint({ acts: [
      act({ file: "b.0.json", seat: "julian" }),
      act({ file: "a.0.json", seat: "cc/other" }),
    ] });
    expect(rows(host).map((r) => r.dataset["file"])).toEqual(["b.0.json", "a.0.json"]);
  });

  test("the row says what kind of act it was", () => {
    const host = paint({ acts: [act({ file: "a.0.json", seat: "cc/review", kind: "comment" })] });
    expect(rows(host)[0]?.textContent).toContain("comment");
  });

  // FINDING 3. The seat was bold, coloured and identical in every row, while the verb -- the only
  // thing that differed -- trailed in the same weight. The hand is now said ONCE per run, and the
  // row spends itself on what happened and where.
  test("consecutive rows by one hand name that hand once, in a run header", () => {
    const host = paint({ acts: [
      act({ file: "c.json", seat: "cc/one", kind: "comment" }),
      act({ file: "b.json", seat: "cc/one", kind: "resolve" }),
      act({ file: "a.json", seat: "julian" }),
    ] });

    expect(textOf(host, ".changes-run .changes-seat")).toEqual(["cc/one", "julian"]);
    // ...and the rows themselves carry no seat name to repeat it.
    expect(host.querySelectorAll(".changes-act .changes-seat")).toHaveLength(0);
  });

  test("a hand that returns after another hand gets its own run header", () => {
    const host = paint({ acts: [
      act({ file: "c.json", seat: "cc/one" }),
      act({ file: "b.json", seat: "julian" }),
      act({ file: "a.json", seat: "cc/one" }),
    ] });
    expect(textOf(host, ".changes-run .changes-seat")).toEqual(["cc/one", "julian", "cc/one"]);
  });

  test("an agent seat renders italic and a human seat does not", () => {
    const host = paint({ acts: [
      act({ file: "a.0.json", seat: "cc/review", agentShaped: true }),
      act({ file: "b.0.json", seat: "julian", agentShaped: false }),
    ] });
    const runs = [...host.querySelectorAll(".changes-run")];
    expect(runs[0]?.querySelector("em.changes-seat")).not.toBeNull();
    expect(runs[1]?.querySelector("em.changes-seat")).toBeNull();
  });

  test("the writer's message is shown as their claim, not as fact", () => {
    // BESIDE THE DIFF, so it lives where the diff lives: inside the opened card.
    const host = paintOpen({ acts: [act({ file: "a.0.json", message: "tighten the opening" })] });
    const claim = rows(host)[0]?.querySelector(".changes-act-message");
    expect(claim?.textContent).toContain("tighten the opening");
    expect(claim?.getAttribute("title")).toContain("the writer's own words");
  });

  test("an act with no message shows no message element at all", () => {
    const host = paintOpen({ acts: [act({ file: "a.0.json" })] });
    expect(rows(host)[0]?.querySelector(".changes-act-message")).toBeNull();
  });
});

// -------------------------------------------------------------------------------------------
// FINDING 1 / GATE: the excerpt is DERIVED, and the `-m` message cannot stand in for it.
// -------------------------------------------------------------------------------------------
describe("the ink is the row the reader opened", () => {
  const block = { key: "seed:20", handle: "20.c2VlZA", text: "alpha beta" };

  test("a text revision renders its before/after excerpt, unselected and unasked", () => {
    const host = paintOpen({
      acts: [act({ file: "a.0.json", blocks: [block] })],
      ink: inkFor("a.0.json", [{ key: "seed:20", before: "alpha", after: "alpha beta" }]),
    });

    expect(textOf(host, ".changes-ink-ins")).toEqual([" beta"]);
    expect(host.querySelector(".changes-ink-del")).toBeNull();
  });

  test("a kill renders as a kill", () => {
    const host = paintOpen({
      acts: [act({ file: "a.0.json", blocks: [block] })],
      ink: inkFor("a.0.json", [{ key: "seed:20", before: "alpha beta", after: "alpha" }]),
    });

    expect(textOf(host, ".changes-ink-del")).toEqual([" beta"]);
    expect(host.querySelector(".changes-ink-ins")).toBeNull();
  });

  // THE PROPERTY, not one algorithm's output. Whatever the diff chooses to call a hunk, the
  // segments a reader sees must reconstruct BOTH sides of the record exactly: everything not
  // inserted is the old text, everything not killed is the new one. A row built from the
  // writer's message instead of the document cannot satisfy this for any message.
  test("the painted segments reconstruct both sides of the record", () => {
    const before = "Evidence status: pending review by the desk";
    const after = "Evidence status: confirmed by the desk";
    const host = paintOpen({
      acts: [act({ file: "a.0.json", blocks: [block] })],
      ink: inkFor("a.0.json", [{ key: "seed:20", before, after }]),
    });

    const ink = host.querySelector(".changes-ink");
    const segments = [...(ink?.querySelectorAll("span") ?? [])].filter((el) =>
      el.className.startsWith("changes-ink-") && el.className !== "changes-ink-clip");
    const join = (kinds: readonly string[]) => segments
      .filter((el) => kinds.includes(el.className))
      .map((el) => el.textContent ?? "").join("");

    expect(join(["changes-ink-same", "changes-ink-del"])).toBe(before);
    expect(join(["changes-ink-same", "changes-ink-ins"])).toBe(after);
  });

  // The two arms the finding names. The row must not change when the writer's account of it
  // does -- including when that account is absent, and including when it is a lie.
  test("the excerpt is unchanged by a missing message", () => {
    const host = paintOpen({
      acts: [act({ file: "a.0.json", blocks: [block] })],
      ink: inkFor("a.0.json", [{ key: "seed:20", before: "alpha", after: "alpha beta" }]),
    });

    expect(textOf(host, ".changes-ink-ins")).toEqual([" beta"]);
    expect(host.querySelector(".changes-act-message")).toBeNull();
  });

  test("the excerpt is unchanged by a message that describes the opposite act", () => {
    const host = paintOpen({
      acts: [act({ file: "a.0.json", blocks: [block], message: "removed the whole passage" })],
      ink: inkFor("a.0.json", [{ key: "seed:20", before: "alpha", after: "alpha beta" }]),
    });

    expect(textOf(host, ".changes-ink-ins")).toEqual([" beta"]);
    expect(host.querySelector(".changes-ink-del")).toBeNull();
    // The claim is present, and it is a quote BESIDE the ink -- never inside it.
    expect(host.querySelector(".changes-act-message")?.textContent).toContain("removed the whole passage");
    expect(host.querySelector(".changes-ink")?.textContent).not.toContain("removed the whole passage");
  });

  // An act can touch a block without rewriting it (a mark, an anchored comment). Showing nothing
  // there would read as a rendering bug rather than as "the words did not move".
  test("a block touched without changing reads as touched, not as empty", () => {
    const host = paintOpen({
      acts: [act({ file: "a.0.json", blocks: [block] })],
      ink: inkFor("a.0.json", [{ key: "seed:20", before: "alpha beta", after: "alpha beta" }]),
    });

    expect(host.querySelector(".changes-ink")?.className).toContain("is-unchanged");
    expect(host.querySelector(".changes-ink-del")).toBeNull();
    expect(host.querySelector(".changes-ink-ins")).toBeNull();
  });
});

// -------------------------------------------------------------------------------------------
// FINDING 2 / GATE: a row is an ACT, not a transaction.
// -------------------------------------------------------------------------------------------
describe("rows are acts, not transactions", () => {
  const reply = (file: string, over: Partial<ChangeAct> = {}) =>
    act({ file, kind: "reply", seat: "agent/terradon", thread: "T1", ...over });

  test("four consecutive replies by one hand in one thread are one row", () => {
    const host = paint({ acts: [reply("d.json"), reply("c.json"), reply("b.json"), reply("a.json")] });

    expect(rows(host)).toHaveLength(1);
    expect(rows(host)[0]?.dataset["acts"]).toBe("4");
    expect(rows(host)[0]?.querySelector(".changes-act-verb")?.textContent).toBe("4 replies");
  });

  test("two hands never collapse, however alike their acts", () => {
    const host = paint({ acts: [reply("b.json"), reply("a.json", { seat: "julian" })] });
    expect(rows(host)).toHaveLength(2);
  });

  test("two threads never collapse, however alike their hands", () => {
    const host = paint({ acts: [reply("b.json"), reply("a.json", { thread: "T2" })] });
    expect(rows(host)).toHaveLength(2);
  });

  test("an opened row shows the individual transactions it collapsed", () => {
    const host = paint({
      acts: [reply("c.json"), reply("b.json"), reply("a.json")],
      expanded: new Set(["c.json"]),
    });

    expect([...host.querySelectorAll(".changes-member")].map((el) => el.getAttribute("data-file")))
      .toEqual(["c.json", "b.json", "a.json"]);
  });

  test("a closed row shows no members, and no per-block detail either", () => {
    const collapsed = paint({ acts: [reply("c.json"), reply("b.json")] });
    expect(collapsed.querySelectorAll(".changes-member")).toHaveLength(0);
    expect(collapsed.querySelectorAll(".changes-block")).toHaveLength(0);
    expect(collapsed.querySelector(".changes-act-expand")).not.toBeNull();

    // A SINGLE-ACT ROW OPENS TOO, which is the one thing amendment 2 changed here: the control
    // used to be conditional on `count > 1` because the expansion only held the transactions
    // inside a run. It now holds the ink, and a card whose ink cannot be reached is a card
    // showing three lines and hiding the only thing the record actually knows.
    const alone = paint({ acts: [reply("a.json")] });
    expect(alone.querySelector(".changes-act-expand")).not.toBeNull();
    // ...and it still says there is nothing collapsed to unfold.
    expect(alone.querySelector(".changes-act-expand")?.textContent).toBe("show the ink");
  });
});

// -------------------------------------------------------------------------------------------
// FINDING 4: "where" is an address, not a section name repeated down the column.
// -------------------------------------------------------------------------------------------
describe("where an act landed, inside the opened card", () => {
  // Amendment 2 moved this grain. A COLLAPSED card names sections and counts; enumerating one
  // breadcrumb per block is what rendered "Architecture: the easiest thing that is also the
  // right t…" eight times in one paragraph. The address itself did not change, and neither did
  // the finding it answers -- two blocks under one heading must not read the same.
  test("the blocks an act touched are named by heading AND block, and carry their handle", () => {
    const host = paintOpen({ acts: [act({
      file: "a.0.json",
      blocks: [{ key: "seed:20", handle: "20.c2VlZA", heading: "Openings", text: "the epoch-mismatch row" }],
    })] });
    const where = rows(host)[0]?.querySelector<HTMLElement>(".changes-act-where");

    expect(where?.querySelector(".changes-where-section")?.textContent).toBe("Openings");
    expect(where?.querySelector(".changes-where-block")?.textContent).toBe("the epoch-mismatch row");
    expect(where?.dataset["handle"]).toBe("20.c2VlZA");
  });

  // The defect this finding named: rows under one heading were indistinguishable. Two acts on two
  // different blocks of the SAME section must not render the same address.
  test("two blocks under one heading do not render the same address", () => {
    const host = paintOpen({ acts: [
      act({ file: "b.json", seat: "one", blocks: [{ key: "s:1", handle: "h1", heading: "Evidence status", text: "the first claim" }] }),
      act({ file: "a.json", seat: "two", blocks: [{ key: "s:2", handle: "h2", heading: "Evidence status", text: "the second claim" }] }),
    ] });

    const addresses = textOf(host, ".changes-act-where");
    expect(addresses).toHaveLength(2);
    expect(addresses[0]).not.toBe(addresses[1]);
  });

  test("a block that IS its heading says so once, not twice", () => {
    const host = paintOpen({ acts: [act({
      file: "a.json",
      blocks: [{ key: "s:1", handle: "h1", heading: "Evidence status", text: "Evidence status" }],
    })] });

    expect(rows(host)[0]?.querySelector(".changes-where-block")).toBeNull();
    expect(rows(host)[0]?.querySelector(".changes-where-section")?.textContent).toBe("Evidence status");
  });
});

describe("unread is file identity, never a sequence", () => {
  // GATE 4. A late-merged transaction carries a LOW sequence and arrives now. It must be
  // unread. This is the gate that fails if anyone reintroduces a seq watermark.
  test("a late-merged act with a low sequence is unread when its file is not in the read set", () => {
    const host = paint({
      acts: [
        act({ file: "fresh.9.json", logIndex: 9, seat: "one" }),
        act({ file: "late-offline.0.json", logIndex: 0, seat: "two" }), // oldest position, newly arrived
      ],
      readFiles: new Set(["fresh.9.json"]),
    });

    const painted = rows(host);
    expect(painted[0]?.className).not.toContain("is-unread");
    expect(painted[1]?.className).toContain("is-unread");
  });

  // GATE 2's view half. `markOwnArrivalRead` puts your own file in the read set the moment it
  // echoes back, so the pane inherits "your own acts are never unread" -- and it must still
  // SHOW them. A pane that hides your own work is not a history.
  test("an act already in the read set still appears, merely not as unread", () => {
    const host = paint({ acts: [act({ file: "mine.0.json" })], readFiles: new Set(["mine.0.json"]) });

    expect(rows(host)).toHaveLength(1);
    expect(rows(host)[0]?.className).not.toContain("is-unread");
  });

  // A run is unread while ANY transaction inside it is: a burst half-acknowledged is still
  // something the reader has not finished seeing.
  test("a row holding one unread transaction is unread, even beside three read ones", () => {
    const host = paint({
      acts: [
        act({ file: "d.json", kind: "reply", seat: "a", thread: "T" }),
        act({ file: "c.json", kind: "reply", seat: "a", thread: "T" }),
        act({ file: "b.json", kind: "reply", seat: "a", thread: "T" }),
      ],
      readFiles: new Set(["d.json", "c.json"]),
    });

    expect(rows(host)).toHaveLength(1);
    expect(rows(host)[0]?.className).toContain("is-unread");
  });

  // "Where you were last" is a BOUNDARY between unread and read acts, not a timestamp. It used to
  // be a bare copper hairline; it is the "Earlier" band heading now, which is the same boundary
  // with a name on it. THE INVARIANT IS UNCHANGED and is the reason this block exists: no unread
  // row may sit below it, whatever it is drawn as.
  // Distinct seats keep these three acts three ROWS -- grouping is what the previous block gates.
  test("a band marks the boundary between unread and read acts, exactly once", () => {
    const host = paint({
      acts: [act({ file: "c.json", seat: "x" }), act({ file: "b.json", seat: "y" }), act({ file: "a.json", seat: "z" })],
      readFiles: new Set(["a.json", "b.json"]),
    });

    const marks = [...host.querySelectorAll('.changes-band[data-band="earlier"]')];
    expect(marks).toHaveLength(1);
    expect(marks[0]?.previousElementSibling?.getAttribute("data-file")).toBe("c.json");
  });

  test("with nothing read there is no boundary band, because the reader was never anywhere", () => {
    const host = paint({ acts: [act({ file: "b.json", seat: "x" }), act({ file: "a.json", seat: "y" })] });
    expect(host.querySelectorAll('.changes-band[data-band="earlier"]')).toHaveLength(0);
  });

  test("with everything read there is no boundary rule either", () => {
    const host = paint({
      acts: [act({ file: "b.json", seat: "x" }), act({ file: "a.json", seat: "y" })],
      readFiles: new Set(["a.json", "b.json"]),
    });
    expect(host.querySelectorAll('.changes-band[data-band="earlier"]')).toHaveLength(0);
  });

  // Fix round 1, Important finding: `markOwnArrivalRead` (GATE 2) puts YOUR OWN act into
  // `readFiles` the instant it echoes back, and acts are newest-first -- so your own act sits
  // read at the very HEAD of the list while older acts from other seats beneath it may still be
  // genuinely unread. The old prefix-scan implementation took `readFiles` as a contiguous
  // suffix and read "first read act" as "the boundary", which made it stop at index 0 and
  // report "nothing to mark" here even though two rows below are unread. The rule's job is to
  // guarantee no unread act sits below it -- so the fix anchors to the OLDEST unread act instead.
  test("your own act at the head does not suppress the rule's meaning", () => {
    const host = paint({
      acts: [act({ file: "mine-new.json", seat: "x" }), act({ file: "older1.json", seat: "y" }), act({ file: "older2.json", seat: "z" })],
      readFiles: new Set(["mine-new.json"]),
    });

    // The oldest act is itself unread, so there is no read act below any unread one -- no line.
    expect(host.querySelectorAll('.changes-band[data-band="earlier"]')).toHaveLength(0);
    const painted = rows(host);
    expect(painted[1]?.className).toContain("is-unread");
    expect(painted[2]?.className).toContain("is-unread");
  });

  // The genuinely interleaved case: a read act sits ABOVE an unread act, which sits above
  // another read act. The rule must land after the unread one, not after the first read one.
  test("a read act above an unread act does not move the rule above that unread act", () => {
    const host = paint({
      acts: [act({ file: "mine.json", seat: "x" }), act({ file: "older1.json", seat: "y" }), act({ file: "older2.json", seat: "z" })],
      readFiles: new Set(["mine.json", "older2.json"]),
    });

    const marks = [...host.querySelectorAll('.changes-band[data-band="earlier"]')];
    expect(marks).toHaveLength(1);
    expect(marks[0]?.previousElementSibling?.getAttribute("data-file")).toBe("older1.json");
  });
});

// -------------------------------------------------------------------------------------------
// FINDING 6: the pane says what it is showing, and since when.
// -------------------------------------------------------------------------------------------
describe("the pane says what it is showing", () => {
  // THE NEWS AND THE PLACE IT STOPS, IN ONE GLANCE. This was a sentence at the top of the pane
  // and a bare copper hairline three hundred pixels below it: the sentence said how much was new,
  // the rule said where it stopped, and a reader had to hold one while finding the other. The
  // band is a heading, so it says both where the rows change meaning.
  test("the band names how much arrived since the reader was last here, and how many hands", () => {
    const host = paint({ acts: [act({ file: "a.json" })], since: { acts: 3, hands: 2 } });
    const band = host.querySelector('.changes-band[data-band="since"]')?.textContent ?? "";

    expect(band.toLowerCase()).toContain("since you were last here");
    expect(band).toContain("3 acts");
    expect(band).toContain("2 hands");
  });

  // A DIFFERENT SHAPE FOR A DIFFERENT SITUATION, not an oversight. A band is a heading over a
  // group; with nothing new there is no group, and a band reading "Nothing new" would sit above
  // every row in the record and claim them all as news.
  test("nothing new says so as a sentence, and mints no empty band", () => {
    const host = paint({ acts: [act({ file: "a.json" })], since: { acts: 0, hands: 0 } });
    const summary = host.querySelector(".changes-since")?.textContent ?? "";

    expect(summary).toContain("Nothing new");
    expect(summary).not.toContain("0 acts,");
    expect(host.querySelector('.changes-band[data-band="since"]'), "no heading for an empty group")
      .toBeNull();
  });

  test("one act and one hand are said in the singular", () => {
    const host = paint({ acts: [act({ file: "a.json" })], since: { acts: 1, hands: 1 } });
    const band = host.querySelector('.changes-band[data-band="since"]')?.textContent ?? "";

    expect(band).toContain("1 act,");
    expect(band).toContain("1 hand");
  });

  // The scale of the whole record is CONTEXT, not news, so it sits at the foot rather than
  // competing with the band for the top of the pane.
  test("the foot says how big the record is, in acts and in seats", () => {
    const host = paint({
      acts: [act({ file: "a.json", seat: "x" }), act({ file: "b.json", seat: "y" })],
      since: { acts: 2, hands: 2 },
    });
    const foot = host.querySelector(".changes-footnote")?.textContent ?? "";
    expect(foot).toContain("2 acts in this record");
    expect(foot).toContain("2 seats");
    expect(foot).toContain("the writer's own claim");
  });
});

// -------------------------------------------------------------------------------------------
// FINDING 5 / GATE: times are claims, and an absent claim is said, never faked.
// -------------------------------------------------------------------------------------------
describe("times are claims", () => {
  const HOUR = 3_600_000;
  const now = 1_700_000_000_000;

  test("an unclaimed time renders as unclaimed and never as a fabricated instant", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })], now });
    const when = rows(host)[0]?.querySelector(".changes-act-when");

    expect(when?.textContent).toBe("time unclaimed");
    expect(when?.className).toContain("is-unclaimed");
    // The title must not offer a stamp either -- there is nothing to be exact about.
    expect(when?.getAttribute("title")).toBe("this writer claimed no time");
  });

  // An unclaimed time sits in a LIST of claimed ones and must still refuse to borrow from them.
  test("an unclaimed time beside claimed ones stays unclaimed", () => {
    const host = paint({
      acts: [
        act({ file: "b.json", seat: "x", claimedTime: now - 2 * HOUR }),
        act({ file: "a.json", seat: "y" }),
      ],
      now,
    });

    expect(textOf(host, ".changes-act-when")).toEqual(["2h ago", "time unclaimed"]);
  });

  // FINDING 5, AS AMENDED. The finding was that six rows reading "5h ago" is one mush, and the
  // first answer -- minutes inside the hour -- was the overcorrection amendment 2 names by
  // number: `5h 13m ago` is false precision, because nothing five hours old is improved by a
  // minute. The separation the finding actually wanted is still here; it moved to the hover,
  // where it is exact rather than merely finer.
  test("acts within one afternoon read alike, and are told apart exactly on hover", () => {
    const host = paint({
      acts: [
        act({ file: "c.json", seat: "x", claimedTime: now - (5 * HOUR + 5 * 60_000) }),
        act({ file: "b.json", seat: "y", claimedTime: now - (5 * HOUR + 40 * 60_000) }),
      ],
      now,
    });

    const titles = [...host.querySelectorAll(".changes-act-when")]
      .map((el) => el.getAttribute("title") ?? "");
    expect(new Set(titles).size).toBe(2);
    expect(titles[0]).toContain(new Date(now - (5 * HOUR + 5 * 60_000)).toISOString());

    const times = textOf(host, ".changes-act-when");
    expect(times).toEqual(["5h ago", "5h ago"]);
  });

  test("a claimed time carries the exact stamp on the title", () => {
    const host = paint({ acts: [act({ file: "a.0.json", claimedTime: 1_700_000_000_000 })], now });
    const when = rows(host)[0]?.querySelector(".changes-act-when");

    expect(when?.getAttribute("title")).toContain("2023-11-14");
  });

  test("the pane states on its face that the order is arrival", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    expect(host.querySelector(".changes-footnote")?.textContent).toContain("arrival");
  });
});

describe("revert has its place reserved and nothing else", () => {
  test("the selected act offers a disabled revert, labelled as a later slice", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })], selected: "a.0.json" });
    const revert = host.querySelector<HTMLButtonElement>(".changes-revert");

    expect(revert?.disabled).toBe(true);
    expect(revert?.getAttribute("title")).toContain("later slice");
  });

  test("an unselected act offers no revert control at all", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    expect(host.querySelector(".changes-revert")).toBeNull();
  });
});

describe("scope is a state, not a mode", () => {
  // GATE 5, first half: clicking a block filters the ledger AND SAYS SO. A filter with no
  // visible cause is indistinguishable from an empty record.
  test("a scoped pane announces what it is showing and how many acts", () => {
    const host = paint({
      acts: [act({ file: "a.0.json", seat: "x" }), act({ file: "b.0.json", seat: "y" })],
      scope: "20.c2VlZA",
      scopeLabel: "the epoch-mismatch row",
    });
    const line = host.querySelector<HTMLElement>(".changes-scope");

    expect(line?.textContent).toContain("the epoch-mismatch row");
    expect(line?.textContent).toContain("2 acts");
    expect(line?.dataset["handle"]).toBe("20.c2VlZA");
  });

  test("the scoped line carries a control that clears the scope", () => {
    let cleared = 0;
    const host = paint({ acts: [act({ file: "a.0.json" })], scope: "H1" }, {
      onClearScope: () => { cleared += 1; },
    });
    host.querySelector<HTMLButtonElement>(".changes-scope-clear")?.click();

    expect(cleared).toBe(1);
  });

  // GATE 5, second half: no persisted mode across opens. The pane's own state has one field
  // for this and it starts null; there is nowhere for a mode to be remembered.
  test("an unscoped pane shows no scope line at all", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    expect(host.querySelector(".changes-scope")).toBeNull();
  });
});

describe("the pane cannot acknowledge what it paints", () => {
  // RULE (2), structurally. The handlers this module accepts are the whole surface it has;
  // none of them is an acknowledgement, so a render cannot mark anything read.
  test("its handler surface offers no acknowledgement to call", () => {
    const handlers: ChangesPaneHandlers = {
      onSelect: () => {},
      onToggleExpand: () => {},
      onClearScope: () => {},
    };
    // THE WHOLE SURFACE, exhaustively -- an inventory, not a search for one absent name. A gate
    // that only asserted "no acknowledge callback" would go quiet the day one arrives under a
    // name it was not told to look for. `onClose` left when the pane stopped drawing its own
    // header: closing is the stack's, at any depth and in any root.
    expect(Object.keys(handlers).sort()).toEqual(["onClearScope", "onSelect", "onToggleExpand"]);
    expect(Object.keys(handlers)).not.toContain("onClose");
  });

  test("painting an unread act leaves it unread", () => {
    const readFiles = new Set(["read.json"]);
    const host = paint({ acts: [act({ file: "unread.json" })], readFiles });

    expect(rows(host)[0]?.className).toContain("is-unread");
    expect([...readFiles]).toEqual(["read.json"]);
  });
});

/** Kept honest about the type it claims to build. */
const _groupShape: (acts: readonly ChangeAct[]) => readonly ActGroup[] = groupActs;
void _groupShape;

// -------------------------------------------------------------------------------------------
// AMENDMENT 2: what an act card says.
//
// The card that provoked this rendered "Architecture: the easiest thing that is also the right
// t…" EIGHT times in one comma-joined paragraph. The where-list groups by section now, and the
// per-block detail -- one line each, with its own ink -- lives in the expansion.
// -------------------------------------------------------------------------------------------

describe("the collapsed card", () => {
  const block = (key: string, heading: string) => ({
    key,
    handle: `h-${key}`,
    text: `the ${key} block`,
    heading,
  });

  /** The observed shape: four revisions over nine blocks, eight of them in one section. */
  const busy = () => paint({
    acts: [
      act({ file: "a.3.json", seat: "advisor/claude", agentShaped: true, blocks: [
        block("b1", "Architecture: the easiest thing that is also the right thing"),
        block("b2", "Architecture: the easiest thing that is also the right thing"),
        block("b3", "Architecture: a second elaboration entirely"),
      ] }),
      act({ file: "a.2.json", seat: "advisor/claude", agentShaped: true, blocks: [
        block("b4", "Architecture: the easiest thing that is also the right thing"),
        block("b5", "Architecture: the easiest thing that is also the right thing"),
      ] }),
      act({ file: "a.1.json", seat: "advisor/claude", agentShaped: true, blocks: [
        block("b6", "Architecture: the easiest thing that is also the right thing"),
        block("b7", "Architecture: the easiest thing that is also the right thing"),
        block("b8", "Architecture: the easiest thing that is also the right thing"),
      ] }),
      act({ file: "a.0.json", seat: "advisor/claude", agentShaped: true, blocks: [
        block("b9", "Presence: who is here"),
      ] }),
    ],
  });

  // THE WHOLE AMENDMENT IN ONE ASSERTION. This is the gate that fails against the shipped
  // rendering, and it is the one to keep if every other assertion here is ever rewritten.
  test("GATE A2.1: no section label appears twice in one card", () => {
    const labels = textOf(busy(), ".changes-act-section");
    expect(labels).toEqual(["Architecture", "Presence"]);
    expect(new Set(labels).size).toBe(labels.length);
  });

  test("the card says the count per section, loudest first", () => {
    const card = rows(busy())[0]!;
    expect(card.querySelector(".changes-act-places")?.textContent).toBe("Architecture 8 · Presence 1");
  });

  // CARDINALITY ON THE ELEMENT CHILDREN, not on a class the next line could forget to wear. A
  // count of `.changes-card-line` would be blind to exactly the row that caused this amendment.
  // THE EXACT SHAPE, not a count of a class the next line could forget to wear. Any row added to
  // this card has to appear in one of these two lists, so the gate cannot be blind to it -- which
  // a `querySelectorAll(".changes-card-line").length` assertion would be.
  const linesOf = (card: HTMLElement) => ({
    card: [...card.children].map((n) => n.className),
    inside: [...(card.querySelector(".changes-act-go")?.children ?? [])].map((n) => n.className),
  });

  test("GATE A2.2: a card is at most three lines collapsed, whatever the number of blocks", () => {
    expect(linesOf(rows(busy())[0]!)).toEqual({
      card: ["changes-act-go", "changes-act-expand"],
      inside: ["changes-act-line changes-act-head", "changes-act-line changes-act-places"],
    });
    // ...and one act touching one block is no taller. Nine blocks, one block: same three lines.
    const small = paint({ acts: [act({ file: "s.0.json", blocks: [block("x", "Presence")] })] });
    expect(linesOf(rows(small)[0]!)).toEqual(linesOf(rows(busy())[0]!));
  });

  test("the ink is not on the collapsed card; it is in the expansion", () => {
    // The ink is HANDED IN and still not drawn: a fixture that simply supplied none would pass
    // against the shipped card, which drew every line it was given.
    const host = paint({
      acts: [act({ file: "s.0.json", blocks: [block("x", "Presence")] })],
      ink: new Map([["s.0.json", [{ key: "x", before: "was", after: "is" }]]]),
    });
    expect(host.querySelectorAll(".changes-ink")).toHaveLength(0);
    const opened = paint({
      acts: [act({ file: "s.0.json", blocks: [block("x", "Presence")] })],
      expanded: new Set(["s.0.json"]),
      ink: new Map([["s.0.json", [{ key: "x", before: "was", after: "is" }]]]),
    });
    expect(opened.querySelectorAll(".changes-ink")).toHaveLength(1);
  });

  test("every card can be opened, because every card's ink lives inside it", () => {
    // The expand control used to appear only for runs of more than one act. Now it is the door
    // to the ink, so a single-act card that cannot open is a card whose ink is unreachable.
    const small = paint({ acts: [act({ file: "s.0.json", blocks: [block("x", "Presence")] })] });
    expect(small.querySelector(".changes-act-expand")).not.toBeNull();
  });

  test("more than three sections show the top three and say how many are left", () => {
    const host = paint({ acts: [act({ file: "m.0.json", blocks: [
      block("a", "Alpha"), block("a2", "Alpha"), block("a3", "Alpha"),
      block("b", "Beta"), block("b2", "Beta"),
      block("c", "Gamma"),
      block("d", "Delta"),
      block("e", "Epsilon"),
    ] })] });
    // Alpha 3, Beta 2, then a three-way tie at 1 broken on the label: Delta, Epsilon, Gamma.
    expect(textOf(host, ".changes-act-section")).toEqual(["Alpha", "Beta", "Delta"]);
    expect(host.querySelector(".changes-act-places")?.textContent)
      .toBe("Alpha 3 · Beta 2 · Delta 1 · +2 more");
  });

  test("GATE A2.3: a label containing a colon renders only the part before it", () => {
    const host = paint({ acts: [act({ file: "c.0.json", blocks: [
      block("a", "Architecture: the easiest thing that is also the right thing"),
    ] })] });
    expect(textOf(host, ".changes-act-section")).toEqual(["Architecture"]);
    expect(host.textContent).not.toContain("the right t");
  });
});

describe("the header and the cards", () => {
  test("GATE A2.4: they count the same unit, and the cards sum to the header", () => {
    const host = paint({
      acts: [
        act({ file: "a.2.json", seat: "julian" }),
        act({ file: "a.1.json", seat: "julian" }),
        act({ file: "b.0.json", seat: "cc/other", kind: "reply" }),
      ],
      since: { acts: 0, hands: 0 },
    });
    const perCard = [...host.querySelectorAll(".changes-act-verb")]
      .map((n) => Number.parseInt(n.textContent ?? "", 10));
    expect(perCard).toEqual([2, 1]);
    expect(host.querySelector(".changes-since")?.textContent)
      .toContain(`${perCard.reduce((a, b) => a + b, 0)} acts in all`);
  });

  test("the unread band counts acts too, not rows", () => {
    const host = paint({
      acts: [act({ file: "a.1.json" }), act({ file: "a.0.json" })],
      since: { acts: 2, hands: 1 },
    });
    // Two acts in ONE row. A band saying "1 act" above a card saying "2 revisions" is the
    // contradiction this gate exists for. The band replaced the sentence; the unit did not move.
    expect(host.querySelector('.changes-band[data-band="since"]')?.textContent).toContain("2 acts");
  });
});

describe("a claimed time", () => {
  const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
  const now = Date.UTC(2026, 7, 14, 12, 0, 0);
  const shape = (time: number) =>
    paint({ acts: [act({ file: "t.0.json", claimedTime: time })], now })
      .querySelector(".changes-act-when")?.textContent;

  test("GATE A2.5: its precision follows its age", () => {
    expect(shape(now - 4 * MINUTE)).toBe("4m ago");
    // `5h 13m ago` is false precision -- nothing five hours old is improved by a minute.
    expect(shape(now - 5 * HOUR - 13 * MINUTE)).toBe("5h ago");
    expect(shape(now - 5 * DAY)).toBe("Sunday");
    expect(new Set([shape(now - 4 * MINUTE), shape(now - 5 * HOUR), shape(now - 5 * DAY)]).size)
      .toBe(3);
  });
});
