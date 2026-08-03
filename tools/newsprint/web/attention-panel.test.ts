// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { buildAttention, type ArrivalEvent } from "./attention.ts";
import { bellLabel, dormantSeats, renderAttentionPanel, type AttentionPanelState } from "./attention-panel.tsx";

const txn = (file: string, seat: string, claimedTime?: number): ArrivalEvent =>
  claimedTime === undefined ? { kind: "txn", file, seat } : { kind: "txn", file, seat, claimedTime };

const paint = (over: Partial<AttentionPanelState> = {}, onToggle = () => {}): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  const state: AttentionPanelState = {
    model: buildAttention([], { reader: null, watermark: -1 }),
    present: [],
    known: [],
    open: true,
    reader: null,
    watermark: -1,
    ...over,
  };
  renderAttentionPanel(host, state, { onToggle });
  return host;
};

const rows = (host: HTMLElement) => [...host.querySelectorAll(".attention-entry")];

describe("the roster keeps present and historical seats apart", () => {
  test("dormantSeats subtracts the connected seats and never reorders them into one list", () => {
    expect(dormantSeats(["julian"], ["julian", "cc/codex", "import/html"]))
      .toEqual(["cc/codex", "import/html"]);
  });

  test("a seat that is both known and present appears only as present", () => {
    expect(dormantSeats(["cc/codex"], ["cc/codex"])).toEqual([]);
  });

  test("duplicate known seats collapse", () => {
    expect(dormantSeats([], ["a", "a", "b"])).toEqual(["a", "b"]);
  });

  // The words matter more than the styling here: "present now" and "wrote here before" are
  // different claims, and a reader who reads the second as the first will mention a seat that
  // is not listening. That is the exact failure mode CLAUDE.md records as an 11-minute silence.
  test("the two groups are rendered under different headings, not one dimmed list", () => {
    const host = paint({ present: ["julian"], known: ["julian", "cc/codex"] });
    const headings = [...host.querySelectorAll(".attention-heading")].map((h) => h.textContent);
    expect(headings).toContain("Present now");
    expect(headings).toContain("Wrote here before");
  });

  test("with nobody connected the roster says so instead of showing historical seats as present", () => {
    const host = paint({ present: [], known: ["cc/codex"] });
    const present = host.querySelector(".attention-roster-group");
    expect(present?.textContent).toContain("nobody is connected");
    expect(host.querySelector(".attention-roster-dormant")?.textContent).toContain("C");
  });
});

describe("the bell", () => {
  const model = (events: readonly ArrivalEvent[], reader: string | null, watermark: number) =>
    buildAttention(events, { reader, watermark });

  test("says nothing new when the watermark is current", () => {
    expect(bellLabel(model([txn("a.1.json", "julian")], null, 0))).toBe("attention: nothing new");
  });

  test("counts unread activity", () => {
    expect(bellLabel(model([txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], null, -1)))
      .toBe("attention: 2 unread");
  });

  test("leads with mentions of you when there are any", () => {
    const m = model(
      [txn("a.1.json", "julian"), { kind: "mention", file: "b.1.json", seat: "cc/codex", to: "me/seat" }],
      "me/seat",
      -1,
    );
    expect(bellLabel(m)).toBe("attention: 2 unread, including 1 mention of you");
  });

  test("no badge is painted when nothing is unread", () => {
    const host = paint({ model: model([txn("a.1.json", "julian")], null, 0), watermark: 0 });
    expect(host.querySelector(".attention-badge")).toBeNull();
  });

  test("the badge carries the count and the bell is labelled for screen readers", () => {
    const host = paint({ model: model([txn("a.1.json", "julian")], null, -1), watermark: -1 });
    expect(host.querySelector(".attention-badge")?.textContent).toBe("1");
    expect(host.querySelector(".attention-bell")?.getAttribute("aria-label")).toBe("attention: 1 unread");
  });

  test("clicking the bell calls the toggle handler", () => {
    const onToggle = vi.fn();
    const host = paint({ open: false }, onToggle);
    host.querySelector<HTMLButtonElement>(".attention-bell")?.click();
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  test("the popover is absent until opened", () => {
    expect(paint({ open: false }).querySelector(".attention-popover")).toBeNull();
    expect(paint({ open: true }).querySelector(".attention-popover")).not.toBeNull();
  });
});

describe("the feed", () => {
  const events = [txn("a.1.json", "julian", 1_000), txn("b.1.json", "cc/codex", 2_000)];

  test("rows paint newest arrival first", () => {
    const host = paint({ model: buildAttention(events, { reader: null, watermark: -1 }) });
    expect(rows(host).map((r) => r.getAttribute("data-file"))).toEqual(["b.1.json", "a.1.json"]);
  });

  // The bug this pins: unread-per-row was originally derived by arithmetic on unreadCount
  // (`lastArrival > newestArrival - unreadCount`) instead of reading the watermark. Entry
  // counts and arrival indices are different spaces once bursts coalesce, so the arithmetic
  // is only accidentally right.
  //
  // The scenario below is the smallest one where the two disagree, and finding it took a
  // second attempt: with one unread burst, or with unread singletons at the tail, the wrong
  // formula returns the right answer and the test proves nothing. It needs TWO unread bursts.
  // Nothing is read (watermark -1), codex wrote arrivals 0-4 and julian wrote 5-9. The
  // arithmetic yields a threshold of 9-2=7 and declares codex's burst READ, when the reader
  // has read nothing at all.
  test("both bursts stay unread when nothing has been read, where the arithmetic said otherwise", () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => txn(`codex.${i}.json`, "cc/codex")),
      ...Array.from({ length: 5 }, (_, i) => txn(`julian.${i}.json`, "julian")),
    ];
    const host = paint({ model: buildAttention(events, { reader: null, watermark: -1 }), watermark: -1 });

    const painted = rows(host);
    expect(painted).toHaveLength(2);
    expect(painted[0]?.getAttribute("data-file")).toBe("julian.0.json");
    expect(painted[1]?.getAttribute("data-file")).toBe("codex.0.json");
    for (const row of painted) expect(row.className).toContain("attention-entry-unread");
  });

  test("a read burst stays read once the watermark passes its last arrival", () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => txn(`codex.${i}.json`, "cc/codex")),
      txn("julian.0.json", "julian"),
    ];
    const host = paint({ model: buildAttention(events, { reader: null, watermark: 4 }), watermark: 4 });

    const painted = rows(host);
    expect(painted[0]?.className).toContain("attention-entry-unread"); // julian, arrival 5
    expect(painted[1]?.className).not.toContain("attention-entry-unread"); // codex, last arrival 4
  });

  test("a burst renders one row with its count, not one row per transaction", () => {
    const nine = Array.from({ length: 9 }, (_, i) => txn(`codex.${i}.json`, "cc/codex"));
    const host = paint({ model: buildAttention(nine, { reader: null, watermark: -1 }) });
    expect(rows(host)).toHaveLength(1);
    expect(rows(host)[0]?.textContent).toContain("cc/codex · 9 revisions");
  });

  test("a mention row is marked as addressed to the reader", () => {
    const host = paint({
      model: buildAttention(
        [{ kind: "mention", file: "b.1.json", seat: "cc/codex", to: "me/seat" }],
        { reader: "me/seat", watermark: -1 },
      ),
      reader: "me/seat",
    });
    expect(rows(host)[0]?.className).toContain("attention-entry-mention");
    expect(rows(host)[0]?.textContent).toContain("mentions you");
  });

  test("an unclaimed time is labelled as unclaimed rather than faked", () => {
    const host = paint({ model: buildAttention([txn("a.1.json", "julian")], { reader: null, watermark: -1 }) });
    expect(rows(host)[0]?.querySelector(".attention-entry-claimed")?.textContent).toBe("time unclaimed");
  });

  test("the panel says on its face that order is arrival and time is a claim", () => {
    const host = paint();
    expect(host.querySelector(".attention-footnote")?.textContent)
      .toBe("Ordered by arrival. Times are the writer's own claim.");
  });

  test("an empty feed says so", () => {
    expect(paint().querySelector(".attention-empty")?.textContent).toBeTruthy();
    expect(paint().querySelector(".attention-feed")).toBeNull();
  });

  // Pin (3): painting attention is a read. Nothing in this module may append.
  test("rendering the panel performs no writes", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch" as never).mockImplementation((() => {
      throw new Error("attention rendering must never write");
    }) as never);
    try {
      paint({ model: buildAttention([txn("a.1.json", "julian")], { reader: null, watermark: -1 }) });
    } finally {
      fetchSpy.mockRestore();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
