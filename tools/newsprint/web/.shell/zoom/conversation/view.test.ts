// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { displayFormOf, renderConversation, type ConversationModel } from "./view.ts";
import type { Turn } from "./turns.ts";
import { shelfFromEntries } from "../../../record-links.ts";

test("displayFormOf preserves the complete seat", () => {
  for (const seat of ["julian", "cc/board", "cc/zoom/conversation", "agent/session-margin-b71c"])
    expect(displayFormOf(seat)).toBe(seat);
});

const turn = (author: string, text: string, over: Partial<Turn> = {}): Turn => ({
  reply: { author, handle: `${author}-1`, text, blocks: [{ text, marks: [], kind: "paragraph" }], reactions: [], deleted: false } as never,
  // `dayLabel: undefined` is explicit, and load-bearing. `Turn.dayLabel` is a REQUIRED property
  // that may hold `undefined`; spreading a `Partial<Turn>` over a base that omits it yields
  // `dayLabel?: string | undefined`, which is a different type -- optional-and-absent, not
  // present-and-undefined. Naming it here is what makes this helper actually return a `Turn`.
  showName: true, startsRun: true, time: 1_785_000_000_000, dayLabel: undefined, ...over,
});

// The head MOVED OUT of this file with the passage header (passage-door design §4): the test that
// used to stand here is now passage-header.test.ts's first, against the component that builds it.
// LEVEL 3's head came back into it (board 22W-0) -- see `head:` below and the branch tests at the
// foot of this file.
//
// `replies: () => 0` is the DEFAULT, NOT A CONVENIENCE: every test above this line is about a turn
// with no branch, so a helper that quietly gave every turn a door would have made the "no door"
// half of the door gate vacuous. The branch tests pass their own counter.
const model = (
  turns: readonly Turn[],
  self = "julian",
  over: Partial<ConversationModel> = {},
): ConversationModel => ({
  turns, self, replies: () => 0, open: () => {},
  // `answer` is a FUNCTION by default, unlike `replies`'s zero above, and for the opposite reason:
  // every ordinary turn carries a Reply (board 2B8-0), so the default has to be the ordinary case
  // or the "no Reply on the head" half of the gate below would be vacuous.
  answer: () => {},
  head: null,
  ...over,
});

test("a turn renders its text, its speaker and its time", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("nik", "Is “strongly” doing any work?")]));
  const t = host.querySelector(".zoom-turn")!;
  expect(t.querySelector(".zoom-turn-name")!.textContent).toBe("nik");
  expect(t.querySelector(".zoom-turn-body")!.textContent).toContain("Is “strongly” doing any work?");
  expect(t.querySelector(".zoom-turn-time")!.textContent!.length).toBeGreaterThan(0);
});

// WHAT IT IS AND WHAT IT DOES, not what it is painted: the dress lives in zoom.css, where the
// css-contract gate can see it, and a unit test that asserted inline styles would pass just as
// well with a stylesheet that never loaded.
test("a resolved record mention reads as the name alone and opens its record", () => {
  const host = document.createElement("div");
  const openRecord = vi.fn();
  renderConversation(host, model([turn("nik", "See [[notes/other]] next.")], "julian", {
    shelf: shelfFromEntries([{ path: "/notes/other.zettel" }]), openRecord,
  }));
  const body = host.querySelector(".zoom-turn-body")!;
  const mention = body.querySelector<HTMLButtonElement>(".record-link")!;
  expect(body.textContent).toBe("See notes/other next.");
  expect(mention.textContent).toBe("notes/other");
  expect(mention.tagName).toBe("BUTTON");
  expect(mention.className).toBe("record-link");
  expect(mention.dataset["record"]).toBe("other");
  mention.click();
  expect(openRecord).toHaveBeenCalledExactlyOnceWith("other");
  expect(host.textContent).not.toContain("Open other");
});

test("dangling and ambiguous record mentions retain brackets and explain why they cannot open", () => {
  const host = document.createElement("div");
  const openRecord = vi.fn();
  renderConversation(host, model([turn("nik", "[[missing]] and [[same]]")], "julian", {
    shelf: shelfFromEntries([{ path: "/a/same.zettel" }, { path: "/b/same.zettel" }]), openRecord,
  }));
  const body = host.querySelector(".zoom-turn-body")!;
  expect(body.textContent).toBe("[[missing]] and [[same]]");
  expect(body.querySelector("button, a")).toBeNull();
  const dangling = body.querySelector<HTMLElement>(".record-link-dangling")!;
  expect(dangling.title).toBe("no record by this name");
  const ambiguous = body.querySelector<HTMLElement>(".record-link-ambiguous")!;
  expect(ambiguous.title).toBe('"same" names 2 documents:\n  a/same  (/a/same.zettel)\n  b/same  (/b/same.zettel)\nUse one of the longer names above.');
  dangling.click();
  ambiguous.click();
  expect(openRecord).not.toHaveBeenCalled();
});

test("a record mention keeps formatting even when the brackets straddle mark boundaries", () => {
  const host = document.createElement("div");
  const t = turn("nik", "[[other]]");
  renderConversation(host, model([{ ...t, reply: { ...t.reply, blocks: [{
    kind: "paragraph", text: "[[other]]", marks: [{ type: "bold", from: 0, to: 7 }],
  }] } }], "julian", { shelf: shelfFromEntries([{ path: "/other.zettel" }]) }));
  const mention = host.querySelector(".record-link")!;
  expect(mention.textContent).toBe("other");
  expect(mention.querySelector("strong")?.textContent).toBe("other");
});

test("adjacent mentions preserve escaped ink, seat chips and the existing reply wrappers", () => {
  const host = document.createElement("div");
  const t = turn("nik", "");
  const openRecord = vi.fn();
  renderConversation(host, model([{ ...t, reply: { ...t.reply, blocks: [
    { kind: "list-item", text: " [[other]][[A & <B>]]", marks: [], objects: [{ offset: 0, seat: "cc/peer" }] },
    { kind: "heading", text: "[[other]]", marks: [] },
    { kind: "paragraph", text: "[[other]]", marks: [], objects: [{ offset: 4, seat: "cc/peer" }] },
    { kind: "paragraph", text: "[[other|alias]] [[]]", marks: [] },
  ] } }], "julian", { shelf: shelfFromEntries([
    { path: "/other.zettel" }, { path: "/A & <B>.zettel" }, { path: "/ot@cc/peerher.zettel" },
  ]), openRecord }));
  const body = host.querySelector(".zoom-turn-body")!;
  expect(body.querySelector("ul > li")?.textContent).toBe("@cc/peer otherA & <B>");
  expect(body.querySelector("h1 .record-link")?.textContent).toBe("other");
  expect(body.querySelectorAll(".record-link")).toHaveLength(3);
  expect(body.querySelector("b")).toBeNull();
  expect(body.querySelectorAll(".mention")).toHaveLength(2);
  expect(body.querySelectorAll("p")[0]!.textContent).toBe("[[ot@cc/peerher]]");
  expect(body.querySelectorAll("p")[0]!.querySelector("[class^='record-link']")).toBeNull();
  expect(body.querySelectorAll("p")[1]!.textContent).toBe("[[other|alias]] [[]]");
  expect(body.querySelectorAll(".record-link-dangling")).toHaveLength(1);
});

test("an unchanged mention keeps its node but uses the latest navigation callback", () => {
  const host = document.createElement("div");
  const shelf = shelfFromEntries([{ path: "/other.zettel" }]);
  const first = vi.fn(), next = vi.fn();
  const turns = [turn("nik", "[[other]]")];
  renderConversation(host, model(turns, "julian", { shelf, openRecord: first }));
  const mention = host.querySelector<HTMLButtonElement>(".record-link")!;
  renderConversation(host, model(turns, "julian", { shelf, openRecord: next }));
  expect(host.querySelector(".record-link")).toBe(mention);
  mention.click();
  expect(first).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledExactlyOnceWith("other");
});

// Owner finding, 2026-09-08: a returning speaker used to render a bare disc and no second name --
// an empty row on every continuation turn. `showName` (turns.ts) still computes first-appearance
// correctly (that test lives in turns.test.ts and is unchanged); this file just stopped acting on
// it, so every turn -- first appearance or not -- names its speaker.
test("a returning speaker gets its name again, every time, not just a disc", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("nik", "one"),
    turn("archivist", "two"),
    turn("nik", "three", { showName: false }),
  ]));
  const turns = [...host.querySelectorAll(".zoom-turn")];
  expect(turns.map((t) => t.querySelector(".zoom-turn-name")?.textContent ?? null))
    .toEqual(["nik", "archivist", "nik"]);
  expect(turns.every((t) => t.querySelector(".zoom-disc") !== null)).toBe(true);
});

test("authors in the same namespace print their full distinct names", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("cc/board", "hi"), turn("cc/perf", "hello")]));
  const names = [...host.querySelectorAll<HTMLElement>(".zoom-turn-name")];
  expect(names.map(name => name.textContent)).toEqual(["cc/board", "cc/perf"]);
  expect(names.map(name => name.title)).toEqual(["cc/board", "cc/perf"]);
});

test("two seats that share a last segment but differ in namespace print distinct names and discs", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("advisor/claude", "one"),
    turn("julian/claude", "two"),
  ], "nik"));
  const turns = [...host.querySelectorAll(".zoom-turn")];
  expect(turns.map((t) => t.querySelector(".zoom-turn-name")!.textContent)).toEqual(["advisor/claude", "julian/claude"]);
  expect(turns.map((t) => t.querySelector(".zoom-disc")!.textContent)).toEqual(["A", "J"]);
});

// A bare, non-namespaced seat is the no-slash path through both `displayFormOf` and the disc
// initial -- covered explicitly rather than only incidentally through the namespaced cases above.
test("a bare seat with no slash prints itself and a disc initial from its own first letter", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("julian", "hi")]));
  const t = host.querySelector(".zoom-turn")!;
  expect(t.querySelector(".zoom-turn-name")!.textContent).toBe("julian");
  expect(t.querySelector(".zoom-disc")!.textContent).toBe("J");
});

// One hue; the difference is shape. Same three dresses as the sidebar's top bar.
test("a person, an agent seat and you get three different discs", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("nik", "a"), turn("advisor/claude", "b"), turn("julian", "c"),
  ], "julian"));
  expect([...host.querySelectorAll(".zoom-disc")].map((d) => d.className.replace("zoom-disc ", "")))
    .toEqual(["zoom-disc-person", "zoom-disc-agent", "zoom-disc-you"]);
});

test("a run's later turn is marked so the CSS can close the gap", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("nik", "a"), turn("nik", "b", { startsRun: false, showName: false })]));
  const turns = [...host.querySelectorAll<HTMLElement>(".zoom-turn")];
  expect(turns[0]!.dataset["run"]).toBe("start");
  expect(turns[1]!.dataset["run"]).toBe("same");
});

// Spec §5: "A second turn in a run prints no time -- it is the turn's second level." The name
// rule (every turn names its speaker, amended 2026-09-08) is unaffected -- only the clock is
// gated on the run boundary.
test("a run's later turn prints no time; the run's first turn still does", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("nik", "a"),
    turn("nik", "b", { startsRun: false, showName: false }),
  ]));
  const turns = [...host.querySelectorAll<HTMLElement>(".zoom-turn")];
  expect(turns[0]!.querySelector(".zoom-turn-time")!.textContent!.length).toBeGreaterThan(0);
  expect(turns[1]!.querySelector(".zoom-turn-time")).toBeNull();
  // The name still prints on the continuation turn -- only the time is gated on the run.
  expect(turns[1]!.querySelector(".zoom-turn-name")!.textContent).toBe("nik");
});

// Marks and mention chips come from `blocksToHtml`, which is already gated in its own package.
// This asserts it is REACHED, not that it is correct.
test("inline marks in a turn survive to the DOM", () => {
  const host = document.createElement("div");
  const t = turn("nik", "bold word");
  (t.reply as never as { blocks: unknown[] }).blocks = [
    { text: "bold word", marks: [{ type: "bold", from: 0, to: 4 }], kind: "paragraph" },
  ];
  renderConversation(host, model([t]));
  expect(host.querySelector(".zoom-turn-body strong")!.textContent).toBe("bold");
});

// Spec §5: "Mentions are chips: ... identity ink ... One hue; the difference is shape, never a
// palette" is the same law stated for discs. `blocksToHtml` (packages/marginalia/reply-render.ts)
// writes a PER-AGENT inline `style="color: ${agentColor(seat)}"` on every mention chip -- correct
// for the margin pane, which wants colour-as-identity, but wrong here: a turn's body must render
// every mention in the page's one hue regardless of which seat is named.
test("a mention chip in a turn's body renders in the page's one hue, not its per-agent colour", () => {
  const host = document.createElement("div");
  const t = turn("nik", "hi @archivist!");
  (t.reply as never as { blocks: unknown[] }).blocks = [
    { text: "hi !", marks: [], objects: [{ offset: 3, seat: "archivist" }], kind: "paragraph" },
  ];
  renderConversation(host, model([t]));
  const mention = host.querySelector(".zoom-turn-body .mention")!;
  expect(mention.textContent).toBe("@archivist");
  // No per-agent inline colour survives into this page's DOM -- CSS (`--identity`) decides it.
  expect((mention as HTMLElement).style.color).toBe("");
});

// RULING, 2026-09-08 (controller): spec §5 states two rules that collide on one turn, and says
// nothing about the collision. "A second turn in a run prints no time" suppresses the clock as
// redundant -- a continuation sits right under its predecessor, so the time adds nothing. "Day
// rules between days" announces that a day has passed. When one turn is BOTH (a speaker's run
// carries over midnight), suppression is no longer a redundancy saving: it puts a turn directly
// beneath a rule reading "Monday 7 September" that declines to say when it happened, which is the
// one place on the page a reader most needs the clock. The day boundary destroys the redundancy
// the run rule was trading on, so it wins. Cost if this ruling is wrong: one line, reverted.
test("a run continuation that opens a new day still prints its time", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("nik", "Late last night."),
    turn("nik", "And again this morning.", { startsRun: false, dayLabel: "Today" }),
  ]));
  const turns = host.querySelectorAll(".zoom-turn");
  expect(turns).toHaveLength(2);
  // The plain continuation rule still holds for a turn INSIDE a day...
  renderConversation(host, model([
    turn("nik", "One."),
    turn("nik", "Two.", { startsRun: false }),
  ]));
  expect(host.querySelectorAll(".zoom-turn")[1]!.querySelector(".zoom-turn-time")).toBeNull();
  // ...and is overridden exactly when a day rule lands on the same turn.
  renderConversation(host, model([
    turn("nik", "Late last night."),
    turn("nik", "And again this morning.", { startsRun: false, dayLabel: "Today" }),
  ]));
  const second = host.querySelectorAll(".zoom-turn")[1]!;
  expect(second.querySelector(".zoom-turn-time")).not.toBeNull();
  expect(second.querySelector(".zoom-turn-time")!.textContent!.length).toBeGreaterThan(0);
});

test("a retracted turn says so instead of showing its text", () => {
  const host = document.createElement("div");
  const t = turn("nik", "secret");
  (t.reply as never as { deleted: boolean }).deleted = true;
  renderConversation(host, model([t]));
  expect(host.querySelector(".zoom-turn-body")!.textContent).not.toContain("secret");
  expect(host.textContent).toMatch(/retracted/i);
});

// Renamed with the head's departure: this host holds turns and nothing else now, so "no turns"
// means an EMPTY host -- a stronger statement than "no .zoom-turn elements", and the one that
// would catch a head (or a rule) quietly staying behind.
test("an empty conversation renders no turns at all", () => {
  const host = document.createElement("div");
  renderConversation(host, model([]));
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(0);
  expect(host.children).toHaveLength(0);
});

// Spec §5: "day rules (a hairline with 'Tuesday 2 September' / 'Today') between days." A turn
// carrying a dayLabel (turns.ts) gets a rule rendered immediately before it; a turn without one
// gets none.
test("a turn with a dayLabel gets a day rule before it; one without gets none", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("nik", "a", { dayLabel: "Tuesday 1 September" }),
    turn("archivist", "b"),
    turn("nik", "c", { dayLabel: "Today" }),
  ]));
  const rules = [...host.querySelectorAll(".zoom-day-rule")];
  expect(rules.map((r) => r.textContent)).toEqual(["Tuesday 1 September", "Today"]);
  // Each rule sits directly before the turn it names -- not gathered at the top.
  expect(rules[0]!.nextElementSibling!.className).toContain("zoom-turn");
  expect(rules[0]!.nextElementSibling!.textContent).toContain("a");
  expect(rules[1]!.nextElementSibling!.textContent).toContain("c");
});

// ---- Level 3: the door under a turn, and the head above the replies (board 22W-0) ----

// "A reply here can have its own '2 replies' row" -- so the row is a door, and a door has to name
// where it goes. The count and the handle are asserted TOGETHER: a row wired to the wrong handle
// renders identically and navigates somewhere else, which no visual assertion can see.
test("a turn with replies gets a door carrying its own handle; one without gets no row at all", () => {
  const host = document.createElement("div");
  const answered = turn("nik", "the opening question");
  const alone = turn("archivist", "a separate point");
  renderConversation(host, model([answered, alone], "julian", {
    replies: (handle) => (handle === answered.reply.handle ? 3 : 0),
  }));
  const turns = [...host.querySelectorAll<HTMLElement>(".zoom-turn")];
  const door = turns[0]!.querySelector<HTMLButtonElement>(".zoom-turn-replies")!;
  expect(door, "the answered turn must carry a door").not.toBeNull();
  expect(door.textContent).toBe("3 replies ›");
  expect(door.tagName, "a door must be reachable by a keyboard").toBe("BUTTON");
  expect(door.dataset["turn"]).toBe(answered.reply.handle);
  expect(turns[1]!.querySelector(".zoom-turn-replies"), "a turn nobody answered has no door")
    .toBeNull();
});

test("activating the door opens the turn it names, not the turn beside it", () => {
  const host = document.createElement("div");
  const first = turn("nik", "first");
  const second = turn("archivist", "second");
  const opened: string[] = [];
  renderConversation(host, model([first, second], "julian", {
    replies: () => 1,
    open: (handle) => opened.push(handle),
  }));
  host.querySelectorAll<HTMLButtonElement>(".zoom-turn-replies")[1]!.click();
  expect(opened).toEqual([second.reply.handle]);
});

/*
 * TWO VERBS, ONE ROW, AND THEY MUST BE TELLABLE APART (board 2B8-0).
 *
 * `N replies ›` is the door DOWN into a branch; `Reply` is the act that MAKES one. The record has
 * held branch replies since 0.93.0 and `branch.ts` has read them since -- only the gesture was
 * missing. Both sit on `.zoom-turn-actions`, in that order, and the assertion is on the ORDER and
 * the container as much as on their presence: two controls the reader cannot separate are one
 * control that does two things.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting "the turn contains a Reply" passes whether the
 * button lands beside the door, above it, or in the middle of the body -- and a page that put the
 * act somewhere other than beside its door is exactly what the board is ruling against.
 */
test("each turn has the reply summary or Reply", () => {
  const host = document.createElement("div");
  const answered = turn("nik", "the opening question");
  const alone = turn("archivist", "a separate point");
  renderConversation(host, model([answered, alone], "julian", {
    replies: handle => handle === answered.reply.handle ? 3 : 0,
  }));
  expect([...host.querySelectorAll(".zoom-turn-actions")].map(row => [...row.children].map(n => n.className)))
    .toEqual([["zoom-turn-replies"], ["zoom-turn-reply"]]);
});

// The handle, not the position. A Reply wired to the wrong turn renders identically and files the
// next thing sent under somebody else's name.
test("activating Reply answers the turn it sits under, not the turn beside it", () => {
  const host = document.createElement("div");
  const first = turn("nik", "first");
  const second = turn("archivist", "second");
  const answered: string[] = [];
  renderConversation(host, model([first, second], "julian", {
    answer: (handle) => answered.push(handle),
  }));
  host.querySelectorAll<HTMLButtonElement>(".zoom-turn-reply")[1]!.click();
  expect(answered).toEqual([second.reply.handle]);
});

// A TOMBSTONE HAS NOTHING TO ANSWER. The body already says "retracted"; offering to reply to it
// would be a control pointed at words nobody can read.
test("a retracted turn carries no Reply", () => {
  const host = document.createElement("div");
  const gone = turn("nik", "");
  const retracted = { ...gone, reply: { ...gone.reply, deleted: true } };
  renderConversation(host, model([retracted], "julian"));
  expect(host.querySelector(".zoom-turn-body")!.textContent).toBe("retracted");
  expect(host.querySelector(".zoom-turn-reply")).toBeNull();
});

test("the door says one reply in the singular", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("nik", "a")], "julian", { replies: () => 1 }));
  expect(host.querySelector(".zoom-turn-replies")!.textContent).toBe("1 reply ›");
});

// "The head is the turn itself, in full -- same disc, name, body -- with its date spelled out
// because the branch may span days." Same builder, so the dress cannot drift; `data-head` is what
// the CSS reads to close the 22px gap that would otherwise sit between the head and the top bar.
test("the head renders as a turn, marked as the head, with its date spelled out", () => {
  const host = document.createElement("div");
  const head = turn("archivist", "the turn being answered");
  renderConversation(host, model([turn("nik", "an answer")], "julian", {
    head: { turn: head, date: "Tuesday 2 September", rule: "1 reply · Tuesday 2 September" },
  }));
  const first = host.querySelector<HTMLElement>(".zoom-turn")!;
  expect(first.dataset["head"]).toBe("");
  expect(first.querySelector(".zoom-turn-name")!.textContent).toBe("archivist");
  expect(first.querySelector(".zoom-turn-body")!.textContent).toContain("the turn being answered");
  expect(first.querySelector(".zoom-disc")).not.toBeNull();
  // The date, not the relative clock every other turn prints.
  expect(first.querySelector(".zoom-turn-time")!.textContent).toBe("Tuesday 2 September");
  // And the head comes FIRST, with the rule between it and the replies.
  expect([...host.children].map((el) => el.className.split(" ")[0]))
    .toEqual(["zoom-turn", "zoom-branch-rule", "zoom-turn"]);
  expect(host.querySelector(".zoom-branch-rule")!.textContent).toBe("1 reply · Tuesday 2 September");
});

// A head nobody has answered has nothing to count and nothing beneath it to date, so it draws no
// rule -- an empty rule would be a hairline announcing a section that is not there.
test("a head with no replies draws no branch rule", () => {
  const host = document.createElement("div");
  renderConversation(host, model([], "julian", {
    head: { turn: turn("archivist", "unanswered"), date: "Today", rule: "" },
  }));
  expect(host.querySelector(".zoom-branch-rule")).toBeNull();
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(1);
});

// THE HEAD CARRIES NO DOOR, and this was found by looking (2026-09-09, at 1440 against a real
// record). Built through the plain turn builder the head arrived with its own "2 replies ›" row --
// a door onto the page the reader is already on, saying the same thing as the branch rule directly
// beneath it. The replies BELOW still get their own doors, which is what makes this a rule about
// the head's position rather than about heads not being turns.
// ...AND NO REPLY EITHER, for the sibling reason (board 2B8-0): the composer beneath the head is
// ALREADY answering that turn, so an act offering to point it there would be a second name for the
// state the page is already in. Same shape as the missing door, same one-line override in
// `buildHead`.
test("the head carries no door of its own, while the replies beneath it still do", () => {
  const host = document.createElement("div");
  const head = turn("archivist", "the head");
  const child = turn("nik", "a reply with replies of its own");
  renderConversation(host, model([child], "julian", {
    replies: () => 2,
    head: { turn: head, date: "Today", rule: "2 replies · Today" },
  }));
  expect(
    host.querySelector(".zoom-turn[data-head] .zoom-turn-replies"),
    "the head's own children are this page, not somewhere to go",
  ).toBeNull();
  expect(host.querySelector(".zoom-turn:not([data-head]) .zoom-turn-replies")!.textContent)
    .toBe("2 replies ›");
  expect(
    host.querySelector(".zoom-turn[data-head] .zoom-turn-reply"),
    "the composer is already answering the head",
  ).toBeNull();
  expect(host.querySelector(".zoom-turn:not([data-head]) .zoom-turn-reply")).toBeNull();
  // ...and with nothing to show, the head grows no actions row at all.
  expect(host.querySelector(".zoom-turn[data-head] .zoom-turn-actions")).toBeNull();
});

// ---------------------------------------------------------------------------------------------
// A TURN ARRIVING (spec §11, board 2DQ-0). "A turn that arrives while you are reading must not
// move what you are reading."
//
// This file paints the whole conversation on every commit -- `host.replaceChildren` -- so the ONLY
// place the difference between "this turn is new" and "this turn was already here" survives is the
// DOM this render is about to replace. That is what these gates are about: the marking, not the
// pixels. The motion itself is CSS keyed off `data-arrived`, and its end state is gated in a real
// browser by ../motion.test.ts.
//
// The three exclusions below are each load-bearing, and each is a way the naive reading of
// "mark what is new" says the wrong thing.
// ---------------------------------------------------------------------------------------------

/** The turns marked as having just arrived, by handle, in render order. */
const arrived = (host: HTMLElement): string[] =>
  [...host.querySelectorAll<HTMLElement>(".zoom-turn[data-arrived]")].map((t) => t.dataset["handle"]!);

const at = (author: string, handle: string, text = handle): Turn =>
  turn(author, text, { reply: { author, handle, text, blocks: [{ text, marks: [], kind: "paragraph" }], reactions: [], deleted: false } as never });

// THE ONE JULIAN ASKED FOR BY NAME. Everything already on screen keeps its place; the turn that
// was not there before is the only one wearing the mark.
test("a turn arriving into a conversation you are already reading is the only one marked", () => {
  const host = document.createElement("div");
  renderConversation(host, model([at("nik", "a"), at("archivist", "b")]));
  expect(arrived(host), "nothing arrives on the first paint").toEqual([]);

  renderConversation(host, model([at("nik", "a"), at("archivist", "b"), at("nik", "c")]));
  expect(arrived(host)).toEqual(["c"]);
});

// "A turn you posted yourself does not animate -- it was already on screen as your draft, and
// animating it would read as a second event." The turn still lands; it just lands already there.
test("a turn you posted yourself arrives without animating", () => {
  const host = document.createElement("div");
  renderConversation(host, model([at("nik", "a")], "julian"));
  renderConversation(host, model([at("nik", "a"), at("julian", "mine"), at("nik", "theirs")], "julian"));
  expect(arrived(host), "your own turn is not an event you need told about").toEqual(["theirs"]);
});

// "First paint does not animate. Opening a conversation must not cascade every existing turn."
// A host with nothing in it has no reader mid-read to protect, so there is no arrival to mark.
test("opening a conversation cascades nothing", () => {
  const host = document.createElement("div");
  renderConversation(host, model([at("nik", "a"), at("archivist", "b"), at("nik", "c")]));
  expect(arrived(host)).toEqual([]);
});

// THE EXCLUSION THAT A SIMPLER RULE GETS WRONG. Zooming from a thread into one of its turns
// (Level 2 -> Level 3) replaces every turn on the page with a different set. "Mark what was not
// here before" marks ALL of them -- a cascade, on a level change, which is the exact thing the
// first-paint clause exists to prevent. So an arrival is only an arrival when everything that was
// on screen is STILL on screen: a page whose turns were swapped out is a different page, not a
// conversation that grew.
test("zooming to a different page cascades nothing, even though every turn is new to the host", () => {
  const host = document.createElement("div");
  renderConversation(host, model([at("nik", "a"), at("archivist", "b")]));
  renderConversation(host, model([at("nik", "x"), at("archivist", "y")]));
  expect(arrived(host)).toEqual([]);
});

// The head is part of the page's identity, not part of what arrives: a branch nobody had answered
// yet has no turns at all, and its first reply must still read as an arrival rather than as a
// first paint. Marking the head itself would animate the thing the reader zoomed to.
test("a branch's first reply arrives, and the head it arrives under does not", () => {
  const host = document.createElement("div");
  const head = at("archivist", "head");
  renderConversation(host, model([], "julian", { head: { turn: head, date: "Today", rule: "" } }));
  renderConversation(host, model([at("nik", "first")], "julian", {
    head: { turn: head, date: "Today", rule: "1 reply · Today" },
  }));
  expect(arrived(host)).toEqual(["first"]);
});

// THE NARROW CONVERSATION, WHICH THE SUBSET RULE ALONE GETS WRONG. Exclusion 3 above is tested on a
// two-turn page, where zooming into a branch swaps BOTH turns out and the subset test does the work
// by itself. On a conversation with exactly ONE top-level turn it does not: that turn is still on
// screen after the zoom -- as the head -- so "everything that was here is still here" is satisfied
// and every reply in the branch would animate in as if it had just been said. The head is part of
// which page this is, so it is compared as well.
test("zooming into the only turn of a conversation cascades nothing either", () => {
  const host = document.createElement("div");
  const only = at("archivist", "the only turn");
  renderConversation(host, model([only]));
  renderConversation(host, model([at("nik", "p"), at("julian", "q")], "julian", {
    head: { turn: only, date: "Today", rule: "2 replies · Today" },
  }));
  expect(arrived(host)).toEqual([]);
});

// And the way back out. Escape from a branch puts the conversation's OTHER top-level turns back on
// screen, and every one of them is new to the host -- so without exclusion 3 climbing out of a
// branch would replay the whole conversation at the reader, one animation per turn.
test("climbing back out of a branch cascades nothing", () => {
  const host = document.createElement("div");
  const answered = at("archivist", "the answered turn");
  renderConversation(host, model([at("nik", "p")], "julian", {
    head: { turn: answered, date: "Today", rule: "1 reply · Today" },
  }));
  renderConversation(host, model([answered, at("nik", "sibling"), at("archivist", "another")]));
  expect(arrived(host)).toEqual([]);
});

// A coordinate match on a replacement is not continuity: these exact nodes must travel.
test("opening and closing a branch retains the original turn, body and text nodes", () => {
  const host = document.createElement("div");
  const root = turn("nik", "The turn the reader opens");
  const child = turn("archivist", "Its answer");
  renderConversation(host, model([root], "julian", { replies: () => 1 }));
  const original = host.querySelector(".zoom-turn")!;
  const body = original.querySelector(".zoom-turn-body")!;
  const text = body.firstChild!.firstChild;
  renderConversation(host, model([child], "julian", { head: { turn: root, date: "Today", rule: "1 reply" } }));
  expect(host.querySelector("[data-head]")).toBe(original);
  expect(original.querySelector(".zoom-turn-body")).toBe(body);
  expect(body.firstChild!.firstChild).toBe(text);
  expect(original.querySelector(".zoom-turn-actions")).toBeNull();
  expect(original.querySelector(".zoom-turn-time")!.textContent).toBe("Today");
  renderConversation(host, model([root], "julian", { replies: () => 1 }));
  expect(host.querySelector(".zoom-turn")).toBe(original);
  expect(original.hasAttribute("data-head")).toBe(false);
  expect(original.querySelector(".zoom-turn-body")).toBe(body);
  expect(original.querySelector(".zoom-turn-replies")!.textContent).toBe("1 reply ›");
});

test("the second turn renders H1-H3 and an asset figure, and reports missing bytes", () => {
  const host = document.createElement("div");
  const asset = `assets/${"a".repeat(64)}.png`;
  const rich = turn("writer", "", { reply: {
    author: "writer", handle: "second", text: "", reactions: [], deleted: false,
    blocks: [
      { kind: "heading", text: "One", marks: [] },
      { kind: "heading-2", text: "Two", marks: [] },
      { kind: "heading-3", text: "Three", marks: [] },
      { kind: "image", text: "", marks: [], asset, alt: "diagram" },
    ],
  } });
  renderConversation(host, model([turn("writer", "first"), rich]));
  const second = host.querySelector('[data-handle="second"]')!;
  expect([...second.querySelectorAll("h1,h2,h3")].map(h => h.textContent)).toEqual(["One", "Two", "Three"]);
  const image = second.querySelector("img")!;
  expect(image.getAttribute("src")).toBe(asset);
  image.dispatchEvent(new Event("error"));
  expect(image.hidden).toBe(true);
  expect(second.querySelector<HTMLElement>(".reply-image-error")!.hidden).toBe(false);
  expect(second.textContent).toContain("Image unavailable.");
  const retry = second.querySelector<HTMLButtonElement>(".asset-retry")!;
  expect(retry.hidden).toBe(false);
  retry.click();
  expect(image.src).toContain("ready=");
  expect(second.textContent).toContain("Syncing…");
  image.dispatchEvent(new Event("load"));
  expect(second.querySelector<HTMLElement>(".asset-status")!.hidden).toBe(true);
});

test("a refresh never detaches surviving turns or their selected ink", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const first = turn("nik", "Original words");
  renderConversation(host, model([first]));
  const article = host.querySelector(".zoom-turn")!;
  const ink = article.querySelector(".zoom-turn-body")!.firstChild!.firstChild!;
  window.getSelection()!.setBaseAndExtent(ink, 0, ink, 8);
  const observer = new MutationObserver(() => {});
  observer.observe(host, { childList: true, subtree: true });
  renderConversation(host, model([first, turn("archivist", "New answer")], "julian", { replies: () => 1 }));
  expect(host.querySelector(".zoom-turn")).toBe(article);
  expect(observer.takeRecords().flatMap((record) => [...record.removedNodes]).some((node) => node === article || node.contains(ink))).toBe(false);
  expect(window.getSelection()!.toString()).toBe("Original");
  expect(article.querySelector(".zoom-turn-replies")!.textContent).toBe("1 reply ›");
  expect(host.querySelectorAll("[data-arrived]")).toHaveLength(1);
  observer.disconnect();
  host.remove();
});


test("walk 6: clock beside the name, relative title, no second clock in a run", () => {
  const clockNow = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-09-10T09:10:00Z"));
  try {
    const host = document.createElement("div");
    const first = turn("nik", "first", { time: Date.parse("2026-09-10T09:07:00Z") });
    const second = turn("nik", "second", { startsRun: false, time: Date.parse("2026-09-10T09:08:00Z") });
    renderConversation(host, model([first, second]));
    const rows = host.querySelectorAll<HTMLElement>(".zoom-turn");
    const clock = rows[0]!.querySelector<HTMLElement>(".zoom-turn-time")!;
    expect(clock.textContent).toBe("09:07");
    expect(clock.parentElement).toBe(rows[0]);
    expect(clock.title).toMatch(/ago|now|yesterday|Thursday/i);
    expect(rows[1]!.querySelector(".zoom-turn-time")).toBeNull();
    // Was the article's native tooltip; now a hover-revealed clock (see mount.test.ts).
    expect(rows[1]!.dataset["time"]!.length).toBeGreaterThan(0);
    expect(rows[1]!.title).toBe("");
  } finally { clockNow.mockRestore(); }
});
test("walk 7: turn mentions print the whole seat and carry it in title", () => {
  const host = document.createElement("div");
  const t = turn("nik", "");
  renderConversation(host, model([{ ...t, reply: { ...t.reply, blocks: [{ text: "", marks: [], kind: "paragraph", objects: [{ offset: 0, seat: "archivist/claude" }] }] } }]));
  const chip = host.querySelector<HTMLElement>(".mention")!;
  expect(chip.textContent).toBe("@archivist/claude");
  expect(chip.title).toBe("archivist/claude");
});
test("walk 8: a branch has exactly one door", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("nik", "first")], "julian", { replies: () => 4 }));
  expect(host.querySelectorAll(".zoom-turn-replies")).toHaveLength(1);
  expect(host.querySelectorAll(".zoom-turn-reply")).toHaveLength(0);
});
