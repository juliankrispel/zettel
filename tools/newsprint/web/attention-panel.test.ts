// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { buildAttention, type ArrivalEvent, type AttentionItem } from "./attention.ts";
import {
  bellLabel,
  dormantSeats,
  groupWorkingClaims,
  renderAttentionPanel,
  type AttentionPanelState,
} from "./attention-panel.tsx";

const txn = (file: string, seat: string, claimedTime?: number): ArrivalEvent =>
  claimedTime === undefined ? { kind: "txn", file, seat } : { kind: "txn", file, seat, claimedTime };

const paint = (
  over: Partial<AttentionPanelState> = {},
  onToggle = () => {},
  onSelect: (e: AttentionItem) => void = () => {},
  onDismiss = () => {},
  onSelectThread: (thread: string) => void = () => {},
  onMarkAllRead = () => {},
): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  const state: AttentionPanelState = {
    model: buildAttention([], { reader: null, watermark: -1 }),
    present: [],
    known: [],
    open: true,
    reader: null,
    working: [],
    ...over,
  };
  renderAttentionPanel(host, state, { onToggle, onSelect, onDismiss, onSelectThread, onMarkAllRead });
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
    expect(host.querySelector(".attention-roster")?.textContent).toContain("nobody is connected");
    expect(host.querySelector(".attention-roster-dormant")?.textContent).toContain("cc/codex");
  });

  // Seat names were initial-only circles with the name in a hover tooltip, and the popover
  // scrolls -- a scroll box clips an absolutely positioned tooltip, so the name was cut off.
  // The name is now text. This pins that it is READABLE without hovering anything.
  test("each roster row states the seat's full name and status as text", () => {
    const host = paint({ present: ["agent/session-6de777"], known: ["agent/session-6de777", "cc/codex"] });
    const rows = [...host.querySelectorAll(".attention-seat-row")].map((r) => r.textContent);

    expect(rows[0]).toContain("agent/session-6de777");
    expect(rows[0]).toContain("connected");
    expect(rows.some((r) => r?.includes("cc/codex") && r.includes("not connected"))).toBe(true);
  });

  test("no roster tooltip is used at all, so nothing in the roster can be clipped", () => {
    const host = paint({ present: ["julian"], known: ["julian", "cc/codex"] });
    expect(host.querySelector(".attention-roster .ui-tooltip")).toBeNull();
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
    const host = paint({ model: model([txn("a.1.json", "julian")], null, 0) });
    expect(host.querySelector(".attention-badge")).toBeNull();
  });

  test("the badge carries the count and the bell is labelled for screen readers", () => {
    const host = paint({ model: model([txn("a.1.json", "julian")], null, -1) });
    expect(host.querySelector(".attention-badge")?.textContent).toBe("1");
    expect(host.querySelector(".attention-bell")?.getAttribute("aria-label")).toBe("attention: 1 unread");
    expect(host.querySelector(".attention-bell .attention-icon")).not.toBeNull();
    expect(host.querySelector(".attention-bell")?.textContent).not.toContain("🔔");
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

  test("unread activity has an explicit mark-all-read action", () => {
    const onMarkAllRead = vi.fn();
    const host = paint(
      { model: model([txn("a.1.json", "cc/codex")], null, -1) },
      () => {}, () => {}, () => {}, () => {}, onMarkAllRead,
    );

    host.querySelector<HTMLButtonElement>(".attention-mark-read")?.click();
    expect(onMarkAllRead).toHaveBeenCalledOnce();
    expect(paint({ model: model([txn("a.1.json", "cc/codex")], null, 0) })
      .querySelector(".attention-mark-read")).toBeNull();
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
    const host = paint({ model: buildAttention(events, { reader: null, watermark: -1 }) });

    const painted = rows(host);
    expect(painted).toHaveLength(2);
    expect(painted[0]?.getAttribute("data-file")).toBe("julian.0.json");
    expect(painted[1]?.getAttribute("data-file")).toBe("codex.0.json");
    for (const row of painted) expect(row.className).toContain("attention-entry-unread");
  });

  test("a read burst is absent once the since-watermark passes its last arrival", () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => txn(`codex.${i}.json`, "cc/codex")),
      txn("julian.0.json", "julian"),
    ];
    const host = paint({ model: buildAttention(events, { reader: null, watermark: 4 }) });

    const painted = rows(host);
    expect(painted).toHaveLength(1);
    expect(painted[0]?.className).toContain("attention-entry-unread"); // julian, arrival 5
    expect(painted[0]?.getAttribute("data-file")).toBe("julian.0.json");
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
      .toBe("Grouped by thread and ordered by arrival. Times are the writer's own claim.");
  });

  test("an empty feed says so", () => {
    expect(paint().querySelector(".attention-empty")?.textContent).toBeTruthy();
    expect(paint().querySelector(".attention-feed")).toBeNull();
  });

  // Pin (3): painting attention is a read. Nothing in this module may append.
  test("rendering the panel performs no writes", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      throw new Error("attention rendering must never write");
    });
    try {
      paint({ model: buildAttention([txn("a.1.json", "julian")], { reader: null, watermark: -1 }) });
    } finally {
      fetchSpy.mockRestore();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("selecting an entry", () => {
  const commented: ArrivalEvent = {
    kind: "txn", file: "j.1.json", seat: "julian", activity: "comment", thread: "3385.anVsaWFu",
  };
  const revised: ArrivalEvent = {
    kind: "txn", file: "j.2.json", seat: "julian", activity: "revision", anchor: "julian:12",
  };
  const targetless: ArrivalEvent = { kind: "txn", file: "j.3.json", seat: "julian", activity: "revision" };

  test("a thread entry is a button and hands the whole grouped item back", () => {
    const seen: AttentionItem[] = [];
    const host = paint(
      { model: buildAttention([commented], { reader: null, watermark: -1 }) },
      () => {},
      (e) => seen.push(e),
    );

    const go = host.querySelector<HTMLButtonElement>(".attention-entry-go");
    expect(go?.tagName).toBe("BUTTON");
    go?.click();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.thread).toBe("3385.anVsaWFu");
    expect(seen[0]?.targets).toHaveLength(1);
  });

  test("a body entry carries its anchor so the caller can find the block", () => {
    const seen: AttentionItem[] = [];
    const host = paint(
      { model: buildAttention([revised], { reader: null, watermark: -1 }) },
      () => {},
      (e) => seen.push(e),
    );
    host.querySelector<HTMLButtonElement>(".attention-entry-go")?.click();
    expect(seen[0]?.target.anchor).toBe("julian:12");
  });

  test("an unlocated entry still offers the record as its honest fallback destination", () => {
    const seen: AttentionItem[] = [];
    const host = paint(
      { model: buildAttention([targetless], { reader: null, watermark: -1 }) },
      () => {},
      (entry) => seen.push(entry),
    );
    const go = host.querySelector(".attention-entry-go");
    expect(go?.tagName).toBe("BUTTON");
    expect(go?.getAttribute("title")).toBe("go to record");
    (go as HTMLButtonElement).click();
    expect(seen).toEqual([expect.objectContaining({ id: "j.3.json" })]);
  });
});

describe("attention is triage, not an event log", () => {
  const thread = "3385.anVsaWFu";

  test("the promised three sections are visible even when they are empty", () => {
    const headings = [...paint().querySelectorAll(".attention-heading")].map((h) => h.textContent);
    expect(headings.slice(0, 3)).toEqual(["Needs you", "Working now", "Still unread"]);
  });

  test("mentions lead and are not duplicated in since-you-looked", () => {
    const events: ArrivalEvent[] = [
      { kind: "txn", file: "body.json", seat: "julian", activity: "revision", anchor: "julian:1" },
      { kind: "mention", file: "mention.json", seat: "cc/codex", to: "me", activity: "reply", thread },
    ];
    const host = paint({
      model: buildAttention(events, { reader: "me", watermark: -1 }),
      reader: "me",
    });
    const sections = host.querySelectorAll(".attention-section");
    expect(sections[0]?.textContent).toContain("mentions you");
    expect(sections[2]?.textContent).toContain("1 revision");
    expect(sections[2]?.textContent).not.toContain("mentions you");
  });

  test("alternating discussion in one thread paints one navigable row", () => {
    const events: ArrivalEvent[] = [
      { kind: "txn", file: "comment.json", seat: "julian", activity: "comment", thread },
      { kind: "txn", file: "reply.json", seat: "cc/codex", activity: "reply", thread },
      { kind: "txn", file: "reply-2.json", seat: "julian", activity: "reply", thread },
    ];
    const host = paint({ model: buildAttention(events, { reader: null, watermark: -1 }) });
    expect(rows(host)).toHaveLength(1);
    expect(rows(host)[0]?.textContent).toContain("2 collaborators · 2 replies · 1 comment");
    expect(rows(host)[0]?.getAttribute("data-thread")).toBe(thread);
  });

  test("working claims group by thread and take the reader there", () => {
    expect(groupWorkingClaims([
      { seat: "cc/a", thread, since: 20, mandate: "Tighten the collaboration model." },
      { seat: "cc/b", thread, since: 10 },
      { seat: "cc/a", thread, since: 30 },
    ])).toEqual([{ thread, seats: ["cc/a", "cc/b"], since: 10, mandate: "Tighten the collaboration model.", summary: thread }]);

    const selected: string[] = [];
    const host = paint(
      { working: [{ thread, seats: ["cc/a", "cc/b"], since: 10, mandate: "Tighten the collaboration model.", summary: thread }] },
      () => {},
      () => {},
      () => {},
      (handle) => selected.push(handle),
    );
    const go = host.querySelector<HTMLButtonElement>(".attention-working-go");
    expect(go?.textContent).toContain("2 collaborators");
    expect(go?.textContent).toContain("Tighten the collaboration model.");
    go?.click();
    expect(selected).toEqual([thread]);
  });
});

describe("dismissing the popover", () => {
  test("moving keyboard focus out dismisses the popover", () => {
    let dismissed = 0;
    const host = paint({ open: true }, () => {}, () => {}, () => { dismissed++; });
    const bell = host.querySelector<HTMLButtonElement>(".attention-bell")!;
    const outside = document.createElement("button");
    document.body.append(outside);

    bell.focus();
    outside.focus();
    expect(dismissed).toBe(1);
  });

  test("a pointerdown outside dismisses, and one inside does not", () => {
    let dismissed = 0;
    const host = paint({ open: true }, () => {}, () => {}, () => { dismissed++; });

    // jsdom has no PointerEvent constructor; the handler only reads `event.target`, so a
    // generic Event exercises the same path. Real pointer behaviour is verified in a browser.
    host.querySelector(".attention-popover")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(dismissed, "a press inside the panel must not dismiss it").toBe(0);

    const outside = document.createElement("div");
    document.body.append(outside);
    outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(dismissed).toBe(1);
  });

  test("Escape dismisses", () => {
    let dismissed = 0;
    paint({ open: true }, () => {}, () => {}, () => { dismissed++; });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(dismissed).toBe(1);
  });

  // The listener is on the whole document, so a closed panel that kept listening would keep
  // firing on every click in the app forever -- and one per repaint if they stacked.
  test("a closed panel listens to nothing", () => {
    let dismissed = 0;
    paint({ open: false }, () => {}, () => {}, () => { dismissed++; });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(dismissed).toBe(0);
  });

  test("repainting an open panel does not stack a second listener", () => {
    let dismissed = 0;
    const onDismiss = () => { dismissed++; };
    const host = document.createElement("div");
    document.body.append(host);
    const state: AttentionPanelState = {
      model: buildAttention([], { reader: null, watermark: -1 }),
      present: [], known: [], open: true, reader: null, working: [],
    };
    const handlers = {
      onToggle: () => {}, onSelect: () => {}, onDismiss, onSelectThread: () => {}, onMarkAllRead: () => {},
    };
    renderAttentionPanel(host, state, handlers);
    renderAttentionPanel(host, state, handlers);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(dismissed, "two repaints must not mean two dismissals").toBe(1);
  });
});

describe("working rows say WHICH thread", () => {
  // 2026-08-13, from a screenshot: one seat working in two threads rendered two rows that were
  // pixel-identical — seat chip, seat name again, "working in thread" — and navigated to
  // different places. The row was keyed by `thread` and never showed it. Cardinality was right;
  // legibility was zero.
  const claims = [
    { seat: "agent/session-window-4c1e", thread: "3305.anVsaWFu", since: 10 },
    { seat: "agent/session-window-4c1e", thread: "10038.YWdlbnQ", since: 20 },
  ];

  test("gives two rows by one seat different words", () => {
    const rows = groupWorkingClaims(claims, (t) =>
      t === "3305.anVsaWFu" ? "Newsprint has nothing to count." : "Thirteen leftover programs");
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.summary)).size).toBe(2);
  });

  test("falls back to the handle rather than to nothing when a thread has no anchor text", () => {
    // An orphaned thread has lost the prose it pointed at. A row that cannot name itself has no
    // reason to be a separate row, so the handle stands in — ugly, but never ambiguous.
    const rows = groupWorkingClaims(claims, () => undefined);
    expect(rows.map((r) => r.summary)).toEqual(["3305.anVsaWFu", "10038.YWdlbnQ"]);
    expect(new Set(rows.map((r) => r.summary)).size).toBe(2);
  });

  test("an empty or whitespace anchor is absence, not a summary", () => {
    const rows = groupWorkingClaims(claims, () => "   ");
    expect(new Set(rows.map((r) => r.summary)).size).toBe(2);
  });

  test("renders the thread's words into the row, not just the seat", () => {
    const rows = groupWorkingClaims(claims, (t) =>
      t === "3305.anVsaWFu" ? "Newsprint has nothing to count." : "Thirteen leftover programs");
    const host = paint({ working: rows }, () => {}, () => {}, () => {}, () => {});
    const texts = [...host.querySelectorAll(".attention-working")].map((el) => el.textContent ?? "");
    expect(texts).toHaveLength(2);
    // THE ASSERTION THAT WOULD HAVE CAUGHT IT: two rows, two different readings.
    expect(new Set(texts).size).toBe(2);
    expect(texts.some((t) => t.includes("Newsprint has nothing to count."))).toBe(true);
    expect(texts.some((t) => t.includes("Thirteen leftover programs"))).toBe(true);
  });
});
