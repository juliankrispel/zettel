// @vitest-environment jsdom
//
// THE COMMENTS ROOT IS THE RAIL, RELOCATED -- and saying it that way is the point. The rail's job
// was "see every thread, jump to one", which is exactly what a list in the right pane does, so
// this is a SUBTRACTION wearing the shape of an addition. Under a three-pane law a fourth column
// cannot survive; what the rail did survives.
//
// What it stops doing is the part that made it a fourth surface: packing cards against their
// anchors' measured positions, and shrinking into touch markers below 760px.
import { describe, expect, test, afterEach } from "vitest";
import { h, render } from "preact";
import {
  CommentsTabs,
  partitionThreads,
  renderCommentsRoot,
  type CommentsRootState,
} from "./comments-root.tsx";
import { ORPHAN_SENTENCE, type ThreadView } from "./threads.ts";

afterEach(() => {
  document.body.replaceChildren();
});

const view = (handle: string, over: Partial<Omit<ThreadView, "thread">> & {
  // `deleted` is part of the fixture because live-vs-retracted is now a distinction the row
  // MAKES: it counts live replies only, and a retracted last turn changes who the thread is
  // waiting on. A helper that could not express a retracted reply could not set up that case.
  // `text` lets a record-scoped fixture carry the turn's own words -- the Row's record arm reads
  // `firstTurn.text`, which no earlier caller ever needed.
  readonly replies?: readonly { author: string; handle: string; deleted?: boolean; text?: string }[];
  readonly anchorText?: string;
} = {}): ThreadView => ({
  thread: {
    handle,
    anchorText: over.anchorText ?? `the anchored words of ${handle}`,
    replies: (over.replies ?? [{ author: "julian", handle: `${handle}-r0` }]) as never,
    resolved: over.resolved ?? false,
    scope: over.scope ?? "anchored",
  } as never,
  open: over.open ?? true,
  orphaned: over.orphaned ?? false,
  resolved: over.resolved ?? false,
  scope: over.scope ?? "anchored",
});

describe("the two tabs are two lifecycles, not two sort orders", () => {
  test("an orphaned but unresolved thread is OPEN", () => {
    // THE RAIL PARTITIONED DIFFERENTLY, and for a different reason: it put orphans in the
    // collapsed group because an orphan has no anchor to sit beside, which is a POSITIONING
    // problem. A list has no positions, and "the text this thread pointed at was deleted" says
    // nothing about whether the conversation is finished. Filing a live thread under the archive
    // is how a reader stops finding it.
    const { open, resolved } = partitionThreads({
      open: [view("t-open")],
      group: [view("t-orphan", { open: false, orphaned: true }), view("t-done", { open: false, resolved: true })],
      counts: { resolved: 1, orphaned: 1 },
    });
    expect(open.map((v) => v.thread.handle)).toEqual(["t-open", "t-orphan"]);
    expect(resolved.map((v) => v.thread.handle)).toEqual(["t-done"]);
  });

  test("the two sets are disjoint and lose nothing", () => {
    const all = [
      view("a"),
      view("b", { open: false, orphaned: true }),
      view("c", { open: false, resolved: true }),
      view("d", { open: false, resolved: true, orphaned: true }),
    ];
    const { open, resolved } = partitionThreads({
      open: [all[0]!], group: all.slice(1), counts: { resolved: 2, orphaned: 2 },
    });
    const handles = [...open, ...resolved].map((v) => v.thread.handle);
    expect(new Set(handles).size).toBe(handles.length);
    expect(handles.sort()).toEqual(["a", "b", "c", "d"]);
  });
});

const paint = (over: Partial<CommentsRootState> = {}, onOpenThread = (_h: string) => {}) => {
  const host = document.createElement("div");
  document.body.append(host);
  renderCommentsRoot(host, {
    open: over.open ?? [view("t-open")],
    resolved: over.resolved ?? [],
    tab: over.tab ?? "open",
    unreadByThread: over.unreadByThread ?? new Map(),
    activeHandle: over.activeHandle ?? null,
    viewer: over.viewer ?? "julian",
  }, { onTab: () => {}, onOpenThread });
  return host;
};

const rowHandles = (host: HTMLElement) =>
  [...host.querySelectorAll<HTMLElement>(".comments-row")].map((el) => el.dataset["thread"]);

describe("the list", () => {
  test("shows the tab it is on, and only that tab's threads", () => {
    const state = { open: [view("t-open")], resolved: [view("t-done", { resolved: true })] };
    expect(rowHandles(paint({ ...state, tab: "open" }))).toEqual(["t-open"]);
    expect(rowHandles(paint({ ...state, tab: "resolved" }))).toEqual(["t-done"]);
  });

  // A THREAD IS CALLED BY ITS PASSAGE, and named by whoever spoke LAST.
  //
  // This row used to lead with `replies[0].author` -- the person who opened the thread, who is the
  // one participant you are certainly not answering -- and to say nothing about what the
  // conversation was about until the second line. For a conversation anchored to a document the
  // passage is the better identity, so it leads and the seat became its caption.
  test("a row is named by its passage, and by whoever spoke last rather than who opened it", () => {
    const host = paint({ open: [view("t1", {
      replies: [{ author: "advisor/claude", handle: "r0" }, { author: "julian", handle: "r1" }],
      anchorText: "the epoch-mismatch row",
    })] });
    const row = host.querySelector(".comments-row")!;
    expect(row.textContent).toContain("the epoch-mismatch row");
    expect(row.textContent).toContain("julian");            // last speaker
    expect(row.textContent).not.toContain("advisor/claude"); // not the opener
    expect(row.textContent).toContain("2 turns");

    // The passage comes FIRST in the DOM, not merely somewhere in it -- a row that said the
    // right words in the wrong order would satisfy every `toContain` above.
    const parts = [...row.children].map((el) => el.className);
    expect(parts[0]).toContain("comments-row-anchor");
  });

  test("the row's turn marker carries the same two channels as the prose anchor", () => {
    // `julian` reading a thread an agent spoke in last: waiting on them, and the counterpart is
    // agent-shaped. Colour would be enough for most readers; shape is what carries it for the
    // ones for whom these two hues are the same hue.
    const host = paint({ open: [view("t1", {
      replies: [{ author: "julian", handle: "r0" }, { author: "agent/atlas", handle: "r1" }],
    })] });
    const mark = host.querySelector<HTMLElement>(".comments-row-turn")!;
    expect(mark.dataset["threadTurn"]).toBe("yours");
    expect(mark.dataset["threadKind"]).toBe("agent");
  });

  test("the same row reads differently to the seat that spoke last", () => {
    const replies = [{ author: "julian", handle: "r0" }, { author: "agent/atlas", handle: "r1" }];
    const asAtlas = paint({ open: [view("t1", { replies })], viewer: "agent/atlas" });
    expect(asAtlas.querySelector<HTMLElement>(".comments-row-turn")!.dataset["threadTurn"])
      .toBe("theirs");
  });

  // AN EMPTY THREAD IS STILL A THREAD. A comment exists from the moment it is opened and its first
  // turn is written after; between those two moments it has no replies. It used to vanish from the
  // list, the prose and the popover at once -- and that is the state every comment passes through.
  test("a thread nobody has spoken in is listed, and says so rather than saying zero", () => {
    const host = paint({ open: [view("t1", {
      replies: [{ author: "julian", handle: "r0", deleted: true }],
      anchorText: "still anchored",
    })] });
    const row = host.querySelector(".comments-row")!;

    expect(row.textContent).toContain("still anchored");
    expect(row.textContent).toContain("no turns yet");
    expect(row.textContent).not.toContain("0 turns");
  });

  test("with nobody to name, the row names nobody rather than an unknown seat", () => {
    const host = paint({ open: [view("t1", {
      replies: [{ author: "julian", handle: "r0", deleted: true }],
    })] });
    const row = host.querySelector(".comments-row")!;

    // "unknown seat" describes a person who does not exist. There is no seat because nobody has
    // spoken, which is a different fact and the true one.
    expect(row.querySelector(".comments-row-author")).toBeNull();
    expect(row.textContent).not.toContain("unknown");
  });

  test("the empty thread's mark takes neither colour, because there is no turn to be whose", () => {
    const host = paint({ open: [view("t1", {
      replies: [{ author: "julian", handle: "r0", deleted: true }],
    })] });
    const mark = host.querySelector<HTMLElement>(".comments-row-turn")!;

    expect(mark, "an open thread is marked even with nothing said in it").not.toBeNull();
    expect(mark.dataset["threadTurn"]).toBe("none");
    // No kind either: person-or-agent is unanswerable without a speaker, and "person" would be a
    // guess dressed as a fact.
    expect(mark.dataset["threadKind"]).toBeUndefined();
  });

  test("the list and the prose count the same way: live replies only", () => {
    // The row used to count `replies.length` including retracted turns, so it could read
    // "7 replies" beneath a chip reading 6 on the very same thread.
    const host = paint({ open: [view("t1", {
      replies: [
        { author: "julian", handle: "r0" },
        { author: "agent/atlas", handle: "r1", deleted: true },
      ],
    })] });
    expect(host.querySelector(".comments-row")!.textContent).toContain("1 turn");
  });

  test("an orphan says its anchor is gone rather than showing empty quotation", () => {
    const host = paint({ open: [view("t1", { orphaned: true, open: false, anchorText: "" })] });
    expect(host.querySelector(".comments-row")?.textContent)
      .toContain("the text this thread pointed at was deleted");
  });

  test("unread is said on the row that holds it, and nowhere else", () => {
    const host = paint({
      open: [view("a"), view("b")],
      unreadByThread: new Map([["a", 3]]),
    });
    const rows = [...host.querySelectorAll<HTMLElement>(".comments-row")];
    expect(rows[0]?.dataset["unreadCount"]).toBe("3");
    expect(rows[0]?.getAttribute("aria-label")).toContain("3 unread");
    expect(rows[1]?.dataset["unreadCount"]).toBeUndefined();
  });

  test("clicking a row asks for that thread, by handle", () => {
    const opened: string[] = [];
    const host = paint({ open: [view("a"), view("b")] }, (h) => opened.push(h));
    host.querySelectorAll<HTMLButtonElement>(".comments-row")[1]!.click();
    expect(opened).toEqual(["b"]);
  });

  test("a tab with nothing in it says so rather than rendering a void", () => {
    expect(paint({ open: [], tab: "open" }).textContent).toContain("no open threads");
    expect(paint({ resolved: [], tab: "resolved" }).textContent).toContain("nothing resolved");
  });

  test("the tab strip states which tab is current, and counts both", () => {
    // THE TABS LIVE IN THE PANE'S ONE HEADER now, handed to it as a slot, so they are rendered
    // here directly rather than found inside the root's body. They sat above the list, below the
    // header, which put a title bar and a tab strip in two bands with a rule between them -- and
    // with a sticky header the tabs scrolled away from the title that named them.
    const host = document.createElement("div");
    document.body.append(host);
    const picked: string[] = [];
    render(h(CommentsTabs, {
      state: { open: [view("a"), view("b")], resolved: [view("c", { resolved: true })], tab: "open" },
      onTab: (t: "open" | "resolved") => picked.push(t),
    }), host);

    const tabs = [...host.querySelectorAll<HTMLElement>(".comments-tab")];
    expect(tabs.map((t) => t.textContent)).toEqual(["Open 2", "Resolved 1"]);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    tabs[1]!.click();
    expect(picked).toEqual(["resolved"]);
  });

  test("the root's body carries no tab strip of its own", () => {
    // A second strip inside the list would be the same defect the two headers were: one control
    // surface drawn twice, in two places, disagreeing the moment one of them is updated.
    expect(paint({ open: [view("a")] }).querySelector(".comments-tabs")).toBeNull();
  });

  test("THE CARDS DO NOT FLOAT: no row is positioned against an anchor", () => {
    // The rail packed its cards with measured `top` values against the anchors in the prose --
    // that is what made it a layer over the document rather than an index. A list has none of
    // that, and this asserts it rather than trusting that nobody adds it back.
    const host = paint({ open: [view("a"), view("b")] });
    for (const row of host.querySelectorAll<HTMLElement>(".comments-row")) {
      expect(row.style.position).toBe("");
      expect(row.style.top).toBe("");
    }
    expect(host.querySelector("details")).toBeNull(); // ...and no collapsed group either
  });

  test("the active thread is marked as current, exactly once", () => {
    const host = paint({ open: [view("a"), view("b")], activeHandle: "b", viewer: "julian" });
    const current = [...host.querySelectorAll("[aria-current='true']")];
    expect(current).toHaveLength(1);
    expect((current[0] as HTMLElement).dataset["thread"]).toBe("b");
  });

  test("G19: a record thread's row leads with its first turn, says 'to this record', and never says a passage was removed", () => {
    // Both rows come from ONE render: the claim under test is that a record thread's row is
    // itself unchanged for its ANCHORED sibling, which only a shared host can show. Two separate
    // `paint()` calls would each get their own tree and prove nothing about coexistence.
    const host = paint({ open: [
      view("t-rec", {
        scope: "record", anchorText: "",
        replies: [{ author: "advisor/claude", handle: "r0", text: "Is the introduction too long?\nSecond paragraph." }],
      }),
      view("t-a", { anchorText: "the words" }),
    ] });
    const row = host.querySelector<HTMLElement>('.comments-row[data-thread="t-rec"]')!;
    expect(row.classList.contains("is-orphaned")).toBe(false);
    expect(row.querySelector(".is-orphaned")).toBeNull();
    expect(row.textContent).not.toContain(ORPHAN_SENTENCE);
    expect(row.textContent).not.toContain("a removed passage");
    expect(row.getAttribute("aria-label")).toMatch(/^Thread to this record, 1 turn, last from advisor\/claude/);
    expect(row.children[0]!.className).toContain("comments-row-anchor");
    expect(row.children[0]!.textContent).toBe("Is the introduction too long?");

    // the anchored row, from that SAME render, is unchanged
    const anchored = host.querySelector<HTMLElement>('.comments-row[data-thread="t-a"]')!;
    expect(anchored.querySelector(".comments-row-anchor")!.textContent).toBe("the words");

    const empty = paint({ open: [view("t-empty", { scope: "record", anchorText: "", replies: [] })] });
    expect(empty.querySelector(".comments-row")!.getAttribute("aria-label")).toBe("Thread to this record, no turns yet");
    expect(empty.querySelector(".comments-row-anchor")).toBeNull();
  });
});
