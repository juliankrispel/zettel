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

// Shared by every describe block below that builds an AttentionModel from raw arrival events --
// "the bell", "two badges, two meanings", and "what merely happened has left the panel" all
// exercise the same reader-local fold, just with different fixtures.
const model = (events: readonly ArrivalEvent[], reader: string | null, watermark: number) =>
  buildAttention(events, { reader, watermark });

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

  // The control used to appear for any unread activity ("Mark all read"); now that the panel
  // carries only obligations, it appears only when a mention is owed, and it names what it does.
  test("an owed mention has an explicit mark-mentions-read action", () => {
    const onMarkAllRead = vi.fn();
    const owed: ArrivalEvent = { kind: "mention", file: "a.1.json", seat: "cc/codex", to: "me/seat" };
    const host = paint(
      { model: model([owed], "me/seat", -1) },
      () => {}, () => {}, () => {}, () => {}, onMarkAllRead,
    );

    const button = host.querySelector<HTMLButtonElement>(".attention-mark-read");
    expect(button?.textContent).toBe("Mark mentions read");
    button?.click();
    expect(onMarkAllRead).toHaveBeenCalledOnce();
  });

  test("plain activity with no mention owed shows no mark-read control", () => {
    expect(paint({ model: model([txn("a.1.json", "cc/codex")], null, -1) })
      .querySelector(".attention-mark-read")).toBeNull();
  });
});

describe("two badges, two meanings", () => {
  // Today's label sums two unlike things behind a parenthetical. Afterwards each number means
  // exactly one thing: the bell counts what you OWE. What merely happened is the pane's.
  test("the bell counts mentions of you, not activity in general", () => {
    const m = model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex"),
       { kind: "mention", file: "c.1.json", seat: "cc/codex", to: "me/seat" }],
      "me/seat",
      -1,
    );
    expect(bellLabel(m)).toBe("attention: 1 mention of you");
  });

  test("unread activity with no mention leaves the bell quiet", () => {
    const m = model([txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1);
    expect(bellLabel(m)).toBe("attention: nothing for you");
  });

  test("the badge carries the mention count, not the activity count, and the bell is labelled for screen readers", () => {
    const host = paint({ model: model(
      [txn("a.1.json", "julian"), { kind: "mention", file: "b.1.json", seat: "cc/codex", to: "me/seat" }],
      "me/seat",
      -1,
    ) });
    expect(host.querySelector(".attention-badge")?.textContent).toBe("1");
    expect(host.querySelector(".attention-bell")?.getAttribute("aria-label")).toBe("attention: 1 mention of you");
    expect(host.querySelector(".attention-bell .attention-icon")).not.toBeNull();
    expect(host.querySelector(".attention-bell")?.textContent).not.toContain("🔔");
  });

  test("no badge is painted when nothing is owed, however much has happened", () => {
    const host = paint({ model: model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1,
    ) });
    expect(host.querySelector(".attention-badge")).toBeNull();
  });
});

describe("what merely happened has left the panel", () => {
  // GATE 1, negative arm: the panel no longer carries the document's other acts at all, so
  // answering a mention cannot mark them read -- there is nothing here to mark.
  test("the panel has no Still unread section", () => {
    const host = paint({ model: model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1,
    ) });
    const headings = [...host.querySelectorAll(".attention-heading")].map((h) => h.textContent);

    expect(headings).not.toContain("Still unread");
    expect(headings.slice(0, 2)).toEqual(["Needs you", "Working now"]);
  });

  // THE LESSON THIS ROW CARRIES, MOVED RATHER THAN DROPPED. Unread-per-row was originally
  // derived by arithmetic on unreadCount (`lastArrival > newestArrival - unreadCount`) instead
  // of reading the ledger. Entry counts and arrival indices are different spaces once bursts
  // coalesce, so the arithmetic is only accidentally right. It took a second attempt to find a
  // scenario where the two disagree: with ONE unread burst, or with unread singletons at the
  // tail, the wrong formula returns the right answer and the test proves nothing. It needs TWO
  // unread bursts. Here that lesson applies to MENTIONS: two mention bursts from two seats,
  // with plain activity between them, is the smallest case where a count-derived badge and a
  // ledger-derived one disagree.
  test("two mention bursts both count, where arithmetic on the activity count said otherwise", () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => txn(`codex.${i}.json`, "cc/codex")),
      { kind: "mention" as const, file: "m1.json", seat: "cc/codex", to: "me/seat" },
      ...Array.from({ length: 5 }, (_, i) => txn(`julian.${i}.json`, "julian")),
      { kind: "mention" as const, file: "m2.json", seat: "julian", to: "me/seat" },
    ];
    const host = paint({ model: model(events, "me/seat", -1) });

    expect(host.querySelector(".attention-badge")?.textContent).toBe("2");
    expect(rows(host)).toHaveLength(2);
    for (const row of rows(host)) expect(row.className).toContain("attention-entry-mention");
  });
});

describe("the feed", () => {
  // The panel now paints ONLY items addressed to the reader (triage.needsYou), so every fixture
  // in this section that needs a row to appear uses a `mention` frame -- a plain `txn` no longer
  // renders here at all; it renders in the Changes pane instead. Burst-coalescing, claimed-time
  // formatting, and ordering are model-level properties of `attention.ts` and stay pinned there
  // (attention.test.ts: "nine revisions by one seat cost one row", "the claimed time survives as
  // a label on the entry", etc.) regardless of which items this panel chooses to show; what these
  // tests still owe is proof that the PANEL wires that model output onto the DOM correctly.
  const events: ArrivalEvent[] = [
    { kind: "mention", file: "a.1.json", seat: "julian", to: "me/seat", claimedTime: 1_000 },
    { kind: "mention", file: "b.1.json", seat: "cc/codex", to: "me/seat", claimedTime: 2_000 },
  ];

  test("rows paint newest arrival first", () => {
    const host = paint({ model: buildAttention(events, { reader: "me/seat", watermark: -1 }) });
    expect(rows(host).map((r) => r.getAttribute("data-file"))).toEqual(["b.1.json", "a.1.json"]);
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
    const host = paint({
      model: buildAttention(
        [{ kind: "mention", file: "a.1.json", seat: "julian", to: "me/seat" }],
        { reader: "me/seat", watermark: -1 },
      ),
    });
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
  // Only needsYou items ever reach this panel now, so every fixture here is a `mention` -- a
  // plain `txn` fixture would simply not paint a row to click. The property under test
  // (selecting hands the whole grouped item back to the caller, anchor and all) is unchanged;
  // only what can appear in front of the reader to select has narrowed.
  const commented: ArrivalEvent = {
    kind: "mention", file: "j.1.json", seat: "julian", to: "me/seat", activity: "comment", thread: "3385.anVsaWFu",
  };
  const revised: ArrivalEvent = {
    kind: "mention", file: "j.2.json", seat: "julian", to: "me/seat", activity: "revision", anchor: "julian:12",
  };
  const targetless: ArrivalEvent = {
    kind: "mention", file: "j.3.json", seat: "julian", to: "me/seat", activity: "revision",
  };

  test("a thread entry is a button and hands the whole grouped item back", () => {
    const seen: AttentionItem[] = [];
    const host = paint(
      { model: buildAttention([commented], { reader: "me/seat", watermark: -1 }) },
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
      { model: buildAttention([revised], { reader: "me/seat", watermark: -1 }) },
      () => {},
      (e) => seen.push(e),
    );
    host.querySelector<HTMLButtonElement>(".attention-entry-go")?.click();
    expect(seen[0]?.target.anchor).toBe("julian:12");
  });

  test("an unlocated entry still offers the record as its honest fallback destination", () => {
    const seen: AttentionItem[] = [];
    const host = paint(
      { model: buildAttention([targetless], { reader: "me/seat", watermark: -1 }) },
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

  // Was "the promised THREE sections" (Needs you / Working now / Still unread). "Still unread"
  // is gone -- that is GATE 1's negative arm, pinned more pointedly by "the panel has no Still
  // unread section" above -- so this now promises two, and stays as a light duplicate because it
  // predates that test and still reads naturally alongside it.
  test("the promised sections are visible even when they are empty", () => {
    const headings = [...paint().querySelectorAll(".attention-heading")].map((h) => h.textContent);
    expect(headings.slice(0, 2)).toEqual(["Needs you", "Working now"]);
  });

  // Was "alternating discussion in one thread paints one navigable row", proving that a thread's
  // mixed comment/reply activity from two seats coalesces into one item rather than three. That
  // property is unchanged, but the row only paints here now if the thread is owed to the reader,
  // so one of the three events is a mention. The coalesced count ("2 collaborators · 2 replies ·
  // 1 comment") is unaffected: a mention breaks entry-level folding, but these three were already
  // three separate entries (comment, then reply by a different seat, then reply by yet another
  // change of seat/activity), and thread identity -- not entry adjacency -- is what merges them
  // into one item (see `groupAttentionEntries` in attention.ts).
  test("a mentioned thread's alternating discussion paints one navigable row", () => {
    const events: ArrivalEvent[] = [
      { kind: "txn", file: "comment.json", seat: "julian", activity: "comment", thread },
      { kind: "txn", file: "reply.json", seat: "cc/codex", activity: "reply", thread },
      { kind: "mention", file: "reply-2.json", seat: "julian", to: "me/seat", activity: "reply", thread },
    ];
    const host = paint({ model: buildAttention(events, { reader: "me/seat", watermark: -1 }) });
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
