// @vitest-environment jsdom
import { expect, test } from "vitest";
import { displayFormOf, renderConversation } from "./view.ts";
import type { Turn } from "./turns.ts";

// Spec §5 line 110: the display form is the seat's FIRST segment ("archivist"); the full seat is
// the title. Last-segment was the bug -- `advisor/claude` and `julian/claude` both print "claude",
// silently merging two different participants into one printed name. First-segment prints
// "advisor" and "julian": distinct.
test("displayFormOf is the seat's first path segment", () => {
  expect(displayFormOf("julian")).toBe("julian");
  expect(displayFormOf("agent/session-margin-b71c")).toBe("agent");
  expect(displayFormOf("cc/zoom/conversation")).toBe("cc");
});

const turn = (author: string, text: string, over: Partial<Turn> = {}): Turn => ({
  reply: { author, handle: `${author}-1`, text, blocks: [{ text, marks: [], kind: "paragraph" }], reactions: [], deleted: false } as never,
  // `dayLabel: undefined` is explicit, and load-bearing. `Turn.dayLabel` is a REQUIRED property
  // that may hold `undefined`; spreading a `Partial<Turn>` over a base that omits it yields
  // `dayLabel?: string | undefined`, which is a different type -- optional-and-absent, not
  // present-and-undefined. Naming it here is what makes this helper actually return a `Turn`.
  showName: true, startsRun: true, time: 1_785_000_000_000, dayLabel: undefined, ...over,
});

const model = (turns: readonly Turn[], self = "julian") => ({
  context: { before: "Glucose production by the liver is ", passage: "strongly inhibited", after: " in the blood." },
  turns, self,
});

test("the head shows the passage washed, and its context dimmed around it", () => {
  const host = document.createElement("div");
  renderConversation(host, model([]));
  const head = host.querySelector(".zoom-convo-head")!;
  expect(head.querySelector(".zoom-convo-passage")!.textContent).toBe("strongly inhibited");
  expect(head.textContent).toContain("Glucose production by the liver is");
  expect(head.textContent).toContain("in the blood.");
  expect(host.querySelector(".zoom-convo-rule")).not.toBeNull();
});

test("a turn renders its text, its speaker and its time", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("nik", "Is “strongly” doing any work?")]));
  const t = host.querySelector(".zoom-turn")!;
  expect(t.querySelector(".zoom-turn-name")!.textContent).toBe("nik");
  expect(t.querySelector(".zoom-turn-body")!.textContent).toContain("Is “strongly” doing any work?");
  expect(t.querySelector(".zoom-turn-time")!.textContent!.length).toBeGreaterThan(0);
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

// Spec §5: the display form is the seat's first segment; the full seat is the title, not the
// printed text.
test("a namespaced seat prints its first segment, and carries the full seat as the title", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("agent/session-margin-b71c", "hi")]));
  const name = host.querySelector(".zoom-turn-name")!;
  expect(name.textContent).toBe("agent");
  expect((name as HTMLElement).title).toBe("agent/session-margin-b71c");
});

// The decisive case: two DIFFERENT participants under DIFFERENT namespaces but the SAME final
// segment ("claude") must print as two DIFFERENT names. Last-segment rendering merged these --
// verified live: six consecutive turns by `advisor/claude` all printed "claude". First-segment
// rendering, and a disc initial derived from it (not from `initialOf`, which still keys off the
// last segment), keeps them apart and keeps the disc's letter agreeing with the printed name.
test("two seats that share a last segment but differ in namespace print distinct names and discs", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("advisor/claude", "one"),
    turn("julian/claude", "two"),
  ], "nik"));
  const turns = [...host.querySelectorAll(".zoom-turn")];
  expect(turns.map((t) => t.querySelector(".zoom-turn-name")!.textContent)).toEqual(["advisor", "julian"]);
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
test("a person, a staff seat and you get three different discs", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("nik", "a"), turn("advisor/claude", "b"), turn("julian", "c"),
  ], "julian"));
  expect([...host.querySelectorAll(".zoom-disc")].map((d) => d.className.replace("zoom-disc ", "")))
    .toEqual(["zoom-disc-person", "zoom-disc-staff", "zoom-disc-you"]);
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

test("an empty conversation renders the head and no turns", () => {
  const host = document.createElement("div");
  renderConversation(host, model([]));
  expect(host.querySelector(".zoom-convo-head")).not.toBeNull();
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(0);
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
