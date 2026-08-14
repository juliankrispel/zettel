// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { buildAttention, type ArrivalEvent, type AttentionItem } from "./attention.ts";
import {
  bellLabel,
  clearNotificationsRoot,
  dormantSeats,
  groupWorkingClaims,
  NOTIFICATIONS_HOST_ID,
  notificationsRootHost,
  renderAttentionPanel,
  type AttentionPanelHandlers,
  type AttentionPanelState,
} from "./attention-panel.tsx";

const txn = (file: string, seat: string, claimedTime?: number): ArrivalEvent =>
  claimedTime === undefined ? { kind: "txn", file, seat } : { kind: "txn", file, seat, claimedTime };

const emptyState = (over: Partial<AttentionPanelState> = {}): AttentionPanelState => ({
  model: buildAttention([], { reader: null, watermark: -1 }),
  present: [],
  known: [],
  reader: null,
  working: [],
  ...over,
});

const noHandlers = (): AttentionPanelHandlers => ({
  onSelect: () => {},
  onSelectThread: () => {},
  onMarkAllRead: () => {},
});

// `open`, `onToggle` and `onDismiss` have all left this signature. They were the popover's
// controls, and the popover is gone: the pane stack owns whether the Notifications root is
// showing (pane-stack.tsx -- depth IS openness, and the empty stack is the only closed).
const paint = (
  over: Partial<AttentionPanelState> = {},
  onSelect: (e: AttentionItem) => void = () => {},
  onSelectThread: (thread: string) => void = () => {},
  onMarkAllRead = () => {},
): HTMLElement => {
  const host = document.createElement("div");
  document.body.append(host);
  renderAttentionPanel(host, emptyState(over), { onSelect, onSelectThread, onMarkAllRead });
  return host;
};

const rows = (host: HTMLElement) => [...host.querySelectorAll(".attention-entry")];

const headings = (host: HTMLElement) =>
  [...host.querySelectorAll(".attention-heading")].map((h) => h.textContent);

// Shared by every describe block below that builds an AttentionModel from raw arrival events --
// "the bell's label", "two badges, two meanings", and "what merely happened has left the panel"
// all exercise the same reader-local fold, just with different fixtures.
const model = (events: readonly ArrivalEvent[], reader: string | null, watermark: number) =>
  buildAttention(events, { reader, watermark });

describe("the popover shell retires and the sections become a pane root", () => {
  // THE WHOLE OF THIS SLICE, as two absences. The bell moved to the masthead as a pane button
  // (it wears `bellLabel`, which is why that function keeps its name); the popover has no
  // successor at all, because the pane stack is the thing that opens and closes now. A module
  // that still painted either would leave two things believing they decide whether this surface
  // is on screen -- which is the defect this retirement exists to make unconstructible.
  test("neither the popover nor the bell is painted", () => {
    const host = paint({ model: model(
      [{ kind: "mention", file: "m.json", seat: "cc/codex", to: "me/seat" }], "me/seat", -1,
    ) });
    expect(host.querySelector(".attention-popover")).toBeNull();
    expect(host.querySelector(".attention-bell")).toBeNull();
    expect(host.querySelector(".attention-icon")).toBeNull();
    // The badge counted mentions ON the bell. The count survives in `bellLabel`, pinned below.
    expect(host.querySelector(".attention-badge")).toBeNull();
  });

  test("the sections sit directly inside exactly one root", () => {
    const host = paint();
    // CARDINALITY, not presence: `querySelector` returns the first match and would report a
    // doubled render as healthy. Two roots is the shape a stale mount leaves behind.
    expect(host.querySelectorAll(".attention-root")).toHaveLength(1);
    expect(host.firstElementChild?.className).toBe("attention-root");
    expect(host.children).toHaveLength(1);
  });

  test("repainting the same host leaves one root and one copy of each section", () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderAttentionPanel(host, emptyState(), noHandlers());
    renderAttentionPanel(host, emptyState(), noHandlers());

    expect(host.querySelectorAll(".attention-root")).toHaveLength(1);
    expect(headings(host)).toEqual(["Needs you", "Working now", "Present now"]);
  });

  test("the three sections are the body, in order", () => {
    expect(headings(paint())).toEqual(["Needs you", "Working now", "Present now"]);
  });

  test("dormant seats add a fourth heading rather than merging into the third", () => {
    expect(headings(paint({ present: ["julian"], known: ["julian", "cc/codex"] })))
      .toEqual(["Needs you", "Working now", "Present now", "Wrote here before"]);
  });
});

describe("Escape belongs to the pane stack, not to this module", () => {
  // RE-AIMED, NOT DELETED. Three tests stood here -- "a pointerdown outside dismisses",
  // "Escape dismisses", and "a closed panel listens to nothing" -- and all three proved the same
  // underlying thing: the document-level listeners this module installed were correctly scoped.
  // The listeners retired with the popover, so the property inverts: there must be NO such
  // listener. Escape is a registered shortcut owned by the pane stack (shortcuts.ts, id
  // "close"), and a second handler here would close the pane from two places -- the exact
  // duplicate-authority defect the retirement removes.
  test("rendering installs no document-level listener of any kind", () => {
    const spy = vi.spyOn(document, "addEventListener");
    try {
      paint({
        present: ["julian"],
        known: ["julian", "cc/codex"],
        working: [{ thread: "3385.anVsaWFu", seats: ["cc/a"], since: 10, summary: "a thread" }],
        model: model([{ kind: "mention", file: "m.json", seat: "cc/codex", to: "me/seat" }], "me/seat", -1),
      });
      expect(spy.mock.calls.map(([type]) => type)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test("Escape and an outside pointerdown at the document reach nothing here", () => {
    const onSelect = vi.fn();
    const onSelectThread = vi.fn();
    const onMarkAllRead = vi.fn();
    paint({ model: model(
      [{ kind: "mention", file: "m.json", seat: "cc/codex", to: "me/seat" }], "me/seat", -1,
    ) }, onSelect, onSelectThread, onMarkAllRead);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    const outside = document.createElement("div");
    document.body.append(outside);
    // jsdom has no PointerEvent constructor; a generic Event exercises the same dispatch path.
    outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));

    expect(onSelect).not.toHaveBeenCalled();
    expect(onSelectThread).not.toHaveBeenCalled();
    expect(onMarkAllRead).not.toHaveBeenCalled();
  });

  test("there is no dismiss to offer, structurally or in the type", () => {
    const handlers = noHandlers();
    expect(Object.keys(handlers).sort()).toEqual(["onMarkAllRead", "onSelect", "onSelectThread"]);

    // THE TYPE-LEVEL ARM. A runtime gate can only observe what a caller chose to pass; these two
    // fail the BUILD if the retired members come back, which is the arm that stops a future
    // session from quietly reinstating a second owner of openness.
    // @ts-expect-error `onDismiss` retired with the popover: the pane stack closes the pane.
    const revivedHandlers: AttentionPanelHandlers = { ...handlers, onDismiss: () => {} };
    // @ts-expect-error `open` retired: depth is openness, and the stack holds the depth.
    const revivedState: AttentionPanelState = { ...emptyState(), open: true };
    void revivedHandlers;
    void revivedState;
  });

  // The focus-out dismissal that used to live on the root element retired with `onDismiss` for
  // the same reason and has no replacement here. Where it went: closing is the pane stack's
  // header control and the "close" shortcut, both written once for all three roots.
});

describe("the root's own host inside the pane", () => {
  // WHY THIS EXISTS is measured, not theoretical -- see changes-pane.tsx's CHANGES_HOST_ID.
  // Preact's `render(vnode, parent)` claims a container's existing children as excess DOM the
  // first time it renders into that container, and rebrands one of them. Two roots sharing
  // `#pane` directly eat each other's hosts.
  const pane = () => {
    const el = document.createElement("div");
    el.id = "pane";
    document.body.append(el);
    return el;
  };

  test("the host is created once and reused", () => {
    const el = pane();
    const first = notificationsRootHost(el);
    expect(first.id).toBe(NOTIFICATIONS_HOST_ID);
    expect(notificationsRootHost(el)).toBe(first);
    expect(el.querySelectorAll(`#${NOTIFICATIONS_HOST_ID}`)).toHaveLength(1);
  });

  test("a sibling host in the same pane is not eaten by a render into ours", () => {
    const el = pane();
    const body = document.createElement("div");
    body.id = "pane-body";
    body.className = "pane-body";
    el.append(body);

    renderAttentionPanel(notificationsRootHost(el), emptyState(), noHandlers());

    expect(el.querySelector("#pane-body")).toBe(body);
    expect(body.className).toBe("pane-body");
  });

  test("clearing unmounts the root and leaves the host standing", () => {
    const el = pane();
    const host = notificationsRootHost(el);
    renderAttentionPanel(host, emptyState(), noHandlers());
    expect(host.querySelector(".attention-root")).not.toBeNull();

    clearNotificationsRoot(el);

    expect(host.querySelector(".attention-root")).toBeNull();
    expect(el.querySelector(`#${NOTIFICATIONS_HOST_ID}`)).toBe(host);
  });

  test("clearing a pane that never held the root is a no-op, not a throw", () => {
    expect(() => clearNotificationsRoot(pane())).not.toThrow();
  });

  test("renderAttentionPanel paints into the host it is handed, never one it finds", () => {
    const el = pane();
    notificationsRootHost(el);
    const elsewhere = document.createElement("div");
    document.body.append(elsewhere);

    renderAttentionPanel(elsewhere, emptyState(), noHandlers());

    expect(elsewhere.querySelectorAll(".attention-root")).toHaveLength(1);
    expect(el.querySelector(".attention-root")).toBeNull();
  });
});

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
    expect(headings(host)).toContain("Present now");
    expect(headings(host)).toContain("Wrote here before");
  });

  test("with nobody connected the roster says so instead of showing historical seats as present", () => {
    const host = paint({ present: [], known: ["cc/codex"] });
    expect(host.querySelector(".attention-roster")?.textContent).toContain("nobody is connected");
    expect(host.querySelector(".attention-roster-dormant")?.textContent).toContain("cc/codex");
  });

  // Seat names were initial-only circles with the name in a hover tooltip, and the surface
  // scrolls -- a scroll box clips an absolutely positioned tooltip, so the name was cut off.
  // The name is now text. This pins that it is READABLE without hovering anything. The pane is
  // wider than the popover was, so nothing about the move brings the tooltip back.
  test("each roster row states the seat's full name and status as text", () => {
    const host = paint({ present: ["agent/session-6de777"], known: ["agent/session-6de777", "cc/codex"] });
    const seats = [...host.querySelectorAll(".attention-seat-row")].map((r) => r.textContent);

    expect(seats[0]).toContain("agent/session-6de777");
    expect(seats[0]).toContain("connected");
    expect(seats.some((r) => r?.includes("cc/codex") && r.includes("not connected"))).toBe(true);
  });

  test("no roster tooltip is used at all, so nothing in the roster can be clipped", () => {
    const host = paint({ present: ["julian"], known: ["julian", "cc/codex"] });
    expect(host.querySelector(".attention-roster .ui-tooltip")).toBeNull();
  });
});

describe("the bell label, which the masthead's Notifications button now wears", () => {
  // `bellLabel` KEPT ITS NAME because it kept its meaning. The bell is no longer drawn by this
  // module -- it is the pane button in the masthead -- but the sentence it says out loud is
  // still this function's, and it still counts obligations and nothing else.
  test("the label counts mentions of you, not activity in general", () => {
    const m = model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex"),
       { kind: "mention", file: "c.1.json", seat: "cc/codex", to: "me/seat" }],
      "me/seat",
      -1,
    );
    expect(bellLabel(m)).toBe("attention: 1 mention of you");
  });

  test("unread activity with no mention leaves the label quiet", () => {
    const m = model([txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1);
    expect(bellLabel(m)).toBe("attention: nothing for you");
  });

  test("the plural is the count's, not a fixed word", () => {
    const m = model([
      { kind: "mention", file: "a.json", seat: "cc/codex", to: "me/seat" },
      { kind: "mention", file: "b.json", seat: "julian", to: "me/seat" },
    ], "me/seat", -1);
    expect(bellLabel(m)).toBe("attention: 2 mentions of you");
  });

  // The control used to appear for any unread activity ("Mark all read"); now that this surface
  // carries only obligations, it appears only when a mention is owed, and it names what it does.
  // It rode into the pane with the sections -- acknowledging a mention is this root's act, not
  // the stack's.
  test("an owed mention has an explicit mark-mentions-read action", () => {
    const onMarkAllRead = vi.fn();
    const owed: ArrivalEvent = { kind: "mention", file: "a.1.json", seat: "cc/codex", to: "me/seat" };
    const host = paint({ model: model([owed], "me/seat", -1) }, () => {}, () => {}, onMarkAllRead);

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

describe("two counts, two meanings", () => {
  // Each number means exactly one thing: the bell counts what you OWE. What merely happened is
  // the Changes root's, and it shows the ink rather than a count.
  test("nothing owed is said in words, and no count leaks into the root", () => {
    const host = paint({ model: model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1,
    ) });
    expect(host.querySelector(".attention-badge")).toBeNull();
    expect(host.querySelector(".attention-feed")).toBeNull();
  });
});

describe("what merely happened has left this surface", () => {
  // GATE 1, negative arm: this root no longer carries the document's other acts at all, so
  // answering a mention cannot mark them read -- there is nothing here to mark.
  test("there is no Still unread section", () => {
    const host = paint({ model: model(
      [txn("a.1.json", "julian"), txn("b.1.json", "cc/codex")], "me/seat", -1,
    ) });
    expect(headings(host)).not.toContain("Still unread");
    expect(headings(host)).toEqual(["Needs you", "Working now", "Present now"]);
  });

  // THE LESSON THIS ROW CARRIES, MOVED RATHER THAN DROPPED -- TWICE NOW. Unread-per-row was
  // originally derived by arithmetic on unreadCount (`lastArrival > newestArrival - unreadCount`)
  // instead of reading the ledger. Entry counts and arrival indices are different spaces once
  // bursts coalesce, so the arithmetic is only accidentally right. It took a second attempt to
  // find a scenario where the two disagree: with ONE unread burst, or with unread singletons at
  // the tail, the wrong formula returns the right answer and the test proves nothing. It needs
  // TWO unread bursts. Here that lesson applies to MENTIONS: two mention bursts from two seats,
  // with plain activity between them, is the smallest case where a count-derived number and a
  // ledger-derived one disagree.
  //
  // The badge that carried the count retired with the bell, so the count is read off `bellLabel`
  // -- the very function the masthead button will use. The fixture and the arithmetic it defeats
  // are untouched; only where the number is read has changed.
  test("two mention bursts both count, where arithmetic on the activity count said otherwise", () => {
    const events = [
      ...Array.from({ length: 5 }, (_, i) => txn(`codex.${i}.json`, "cc/codex")),
      { kind: "mention" as const, file: "m1.json", seat: "cc/codex", to: "me/seat" },
      ...Array.from({ length: 5 }, (_, i) => txn(`julian.${i}.json`, "julian")),
      { kind: "mention" as const, file: "m2.json", seat: "julian", to: "me/seat" },
    ];
    const m = model(events, "me/seat", -1);
    const host = paint({ model: m });

    expect(bellLabel(m)).toBe("attention: 2 mentions of you");
    expect(rows(host)).toHaveLength(2);
    for (const row of rows(host)) expect(row.className).toContain("attention-entry-mention");
  });
});

describe("the feed", () => {
  // This root paints ONLY items addressed to the reader (triage.needsYou), so every fixture in
  // this section that needs a row to appear uses a `mention` frame -- a plain `txn` no longer
  // renders here at all; it renders in the Changes root instead. Burst-coalescing, claimed-time
  // formatting, and ordering are model-level properties of `attention.ts` and stay pinned there
  // (attention.test.ts: "nine revisions by one seat cost one row", "the claimed time survives as
  // a label on the entry", etc.) regardless of which items this root chooses to show; what these
  // tests still owe is proof that the ROOT wires that model output onto the DOM correctly.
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

  test("the root says on its face that order is arrival and time is a claim", () => {
    const host = paint();
    expect(host.querySelector(".attention-footnote")?.textContent)
      .toBe("Grouped by thread and ordered by arrival. Times are the writer's own claim.");
  });

  test("an empty feed says so", () => {
    expect(paint().querySelector(".attention-empty")?.textContent).toBeTruthy();
    expect(paint().querySelector(".attention-feed")).toBeNull();
  });

  // Pin (3): painting attention is a read. Nothing in this module may append.
  test("rendering performs no writes", () => {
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
  // Only needsYou items ever reach this root, so every fixture here is a `mention` -- a plain
  // `txn` fixture would simply not paint a row to click. The property under test (selecting
  // hands the whole grouped item back to the caller, anchor and all) is unchanged; only what can
  // appear in front of the reader to select has narrowed.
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
      (e) => seen.push(e),
    );
    host.querySelector<HTMLButtonElement>(".attention-entry-go")?.click();
    expect(seen[0]?.target.anchor).toBe("julian:12");
  });

  test("an unlocated entry still offers the record as its honest fallback destination", () => {
    const seen: AttentionItem[] = [];
    const host = paint(
      { model: buildAttention([targetless], { reader: "me/seat", watermark: -1 }) },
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
      (handle) => selected.push(handle),
    );
    const go = host.querySelector<HTMLButtonElement>(".attention-working-go");
    expect(go?.textContent).toContain("2 collaborators");
    expect(go?.textContent).toContain("Tighten the collaboration model.");
    go?.click();
    expect(selected).toEqual([thread]);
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
    const grouped = groupWorkingClaims(claims, (t) =>
      t === "3305.anVsaWFu" ? "Newsprint has nothing to count." : "Thirteen leftover programs");
    expect(grouped).toHaveLength(2);
    expect(new Set(grouped.map((r) => r.summary)).size).toBe(2);
  });

  test("falls back to the handle rather than to nothing when a thread has no anchor text", () => {
    // An orphaned thread has lost the prose it pointed at. A row that cannot name itself has no
    // reason to be a separate row, so the handle stands in — ugly, but never ambiguous.
    const grouped = groupWorkingClaims(claims, () => undefined);
    expect(grouped.map((r) => r.summary)).toEqual(["3305.anVsaWFu", "10038.YWdlbnQ"]);
    expect(new Set(grouped.map((r) => r.summary)).size).toBe(2);
  });

  test("an empty or whitespace anchor is absence, not a summary", () => {
    const grouped = groupWorkingClaims(claims, () => "   ");
    expect(new Set(grouped.map((r) => r.summary)).size).toBe(2);
  });

  test("renders the thread's words into the row, not just the seat", () => {
    const grouped = groupWorkingClaims(claims, (t) =>
      t === "3305.anVsaWFu" ? "Newsprint has nothing to count." : "Thirteen leftover programs");
    const host = paint({ working: grouped });
    const texts = [...host.querySelectorAll(".attention-working")].map((el) => el.textContent ?? "");
    expect(texts).toHaveLength(2);
    // THE ASSERTION THAT WOULD HAVE CAUGHT IT: two rows, two different readings.
    expect(new Set(texts).size).toBe(2);
    expect(texts.some((t) => t.includes("Newsprint has nothing to count."))).toBe(true);
    expect(texts.some((t) => t.includes("Thirteen leftover programs"))).toBe(true);
  });
});
