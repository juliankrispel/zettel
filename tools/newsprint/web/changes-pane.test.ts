// @vitest-environment jsdom
import { test, expect, describe } from "vitest";
import type { ChangeAct } from "./changes.ts";
import { renderChangesPane, type ChangesPaneState } from "./changes-pane.tsx";

const act = (over: Partial<ChangeAct> & { readonly file: string }): ChangeAct => ({
  seat: "julian",
  agentShaped: false,
  kind: "revision",
  logIndex: 0,
  blocks: [],
  ...over,
});

const paint = (over: Partial<ChangesPaneState> = {}): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  const state: ChangesPaneState = {
    acts: [],
    readFiles: new Set<string>(),
    scope: null,
    selected: null,
    ink: [],
    ...over,
  };
  renderChangesPane(host, state, { onSelect: () => {}, onClearScope: () => {}, onClose: () => {} });
  return host;
};

const rows = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>(".changes-act")];

describe("the ledger", () => {
  // Cardinality, not just presence: `querySelector` prefers the first match, so a test that
  // only asks "is the row there?" is structurally blind to a doubled render.
  test("one row per act, in the order given", () => {
    const host = paint({ acts: [act({ file: "b.0.json" }), act({ file: "a.0.json" })] });
    expect(rows(host).map((r) => r.dataset["file"])).toEqual(["b.0.json", "a.0.json"]);
  });

  test("the row says who, and what kind of act it was", () => {
    const host = paint({ acts: [act({ file: "a.0.json", seat: "cc/review", kind: "comment" })] });
    expect(rows(host)[0]?.textContent).toContain("cc/review");
    expect(rows(host)[0]?.textContent).toContain("comment");
  });

  test("an agent seat renders italic and a human seat does not", () => {
    const host = paint({ acts: [
      act({ file: "a.0.json", seat: "cc/review", agentShaped: true }),
      act({ file: "b.0.json", seat: "julian", agentShaped: false }),
    ] });
    expect(rows(host)[0]?.querySelector("em.changes-seat")).not.toBeNull();
    expect(rows(host)[1]?.querySelector("em.changes-seat")).toBeNull();
  });

  test("the writer's message is shown as their claim, not as fact", () => {
    const host = paint({ acts: [act({ file: "a.0.json", message: "tighten the opening" })] });
    const claim = rows(host)[0]?.querySelector(".changes-act-message");
    expect(claim?.textContent).toContain("tighten the opening");
    expect(claim?.getAttribute("title")).toContain("the writer's own words");
  });

  test("an act with no message shows no message element at all", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    expect(rows(host)[0]?.querySelector(".changes-act-message")).toBeNull();
  });

  test("the blocks an act touched are named by heading and carry their handle", () => {
    const host = paint({ acts: [act({
      file: "a.0.json",
      blocks: [{ key: "seed:20", handle: "20.c2VlZA", heading: "Openings" }],
    }) ] });
    const where = rows(host)[0]?.querySelector<HTMLElement>(".changes-act-where");
    expect(where?.textContent).toContain("Openings");
    expect(where?.dataset["handle"]).toBe("20.c2VlZA");
  });

  // GATE: the ink lives INSIDE the pane. Nothing in this module may touch the document.
  test("the before and after ink are rendered inside the pane's own excerpt", () => {
    const host = paint({
      acts: [act({ file: "a.0.json", blocks: [{ key: "seed:20", handle: "20.c2VlZA" }] })],
      selected: "a.0.json",
      ink: [{ key: "seed:20", before: "first", after: "fiXrst" }],
    });
    expect(host.querySelector(".changes-ink-before")?.textContent).toBe("first");
    expect(host.querySelector(".changes-ink-after")?.textContent).toBe("fiXrst");
  });

  // The expensive read is charged only to the act the reader asked about.
  test("an unselected act renders no ink at all, however much ink is on hand", () => {
    const host = paint({
      acts: [act({ file: "a.0.json", blocks: [{ key: "seed:20", handle: "20.c2VlZA" }] })],
      ink: [{ key: "seed:20", before: "first", after: "fiXrst" }],
    });
    expect(host.querySelector(".changes-ink")).toBeNull();
  });
});

describe("unread is file identity, never a sequence", () => {
  // GATE 4. A late-merged transaction carries a LOW sequence and arrives now. It must be
  // unread. This is the gate that fails if anyone reintroduces a seq watermark.
  test("a late-merged act with a low sequence is unread when its file is not in the read set", () => {
    const host = paint({
      acts: [
        act({ file: "fresh.9.json", logIndex: 9 }),
        act({ file: "late-offline.0.json", logIndex: 0 }), // oldest position, newly arrived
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

  // "Where you were last" is a BOUNDARY between unread and read acts, not a timestamp.
  test("a rule marks the boundary between unread and read acts, exactly once", () => {
    const host = paint({
      acts: [act({ file: "c.json" }), act({ file: "b.json" }), act({ file: "a.json" })],
      readFiles: new Set(["a.json", "b.json"]),
    });

    const marks = [...host.querySelectorAll(".changes-last-read")];
    expect(marks).toHaveLength(1);
    expect(marks[0]?.previousElementSibling?.getAttribute("data-file")).toBe("c.json");
  });

  test("with nothing read there is no boundary rule, because the reader was never anywhere", () => {
    const host = paint({ acts: [act({ file: "b.json" }), act({ file: "a.json" })] });
    expect(host.querySelectorAll(".changes-last-read")).toHaveLength(0);
  });

  test("with everything read there is no boundary rule either", () => {
    const host = paint({
      acts: [act({ file: "b.json" }), act({ file: "a.json" })],
      readFiles: new Set(["a.json", "b.json"]),
    });
    expect(host.querySelectorAll(".changes-last-read")).toHaveLength(0);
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
      acts: [act({ file: "mine-new.json" }), act({ file: "older1.json" }), act({ file: "older2.json" })],
      readFiles: new Set(["mine-new.json"]),
    });

    // The oldest act is itself unread, so there is no read act below any unread one -- no line.
    expect(host.querySelectorAll(".changes-last-read")).toHaveLength(0);
    const painted = rows(host);
    expect(painted[1]?.className).toContain("is-unread");
    expect(painted[2]?.className).toContain("is-unread");
  });

  // The genuinely interleaved case: a read act sits ABOVE an unread act, which sits above
  // another read act. The rule must land after the unread one, not after the first read one.
  test("a read act above an unread act does not move the rule above that unread act", () => {
    const host = paint({
      acts: [act({ file: "mine.json" }), act({ file: "older1.json" }), act({ file: "older2.json" })],
      readFiles: new Set(["mine.json", "older2.json"]),
    });

    const marks = [...host.querySelectorAll(".changes-last-read")];
    expect(marks).toHaveLength(1);
    expect(marks[0]?.previousElementSibling?.getAttribute("data-file")).toBe("older1.json");
  });
});

describe("times are claims", () => {
  // GATE 8.
  test("an unclaimed time renders as unclaimed and never as a fabricated instant", () => {
    const host = paint({ acts: [act({ file: "a.0.json" })] });
    const when = rows(host)[0]?.querySelector(".changes-act-when");

    expect(when?.textContent).toBe("time unclaimed");
    expect(when?.getAttribute("title")).toContain("claimed by the writer");
  });

  test("a claimed time is labelled as the writer's claim, with the exact stamp on the title", () => {
    const host = paint({ acts: [act({ file: "a.0.json", claimedTime: 1_700_000_000_000 })] });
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
      acts: [act({ file: "a.0.json" }), act({ file: "b.0.json" })],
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
    const host = document.createElement("div");
    document.body.append(host);
    renderChangesPane(
      host,
      { acts: [act({ file: "a.0.json" })], readFiles: new Set(), scope: "H1", selected: null, ink: [] },
      { onSelect: () => {}, onClearScope: () => { cleared += 1; }, onClose: () => {} },
    );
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
