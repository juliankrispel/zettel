// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { discKindFor, mountTopBar, owedSentence, type TopBarModel } from "./topbar.ts";
import { floatShouldShow } from "./select.ts";

const bars: { destroy(): void }[] = [];
afterEach(() => {
  bars.splice(0).forEach((bar) => bar.destroy());
  document.body.replaceChildren();
});

const model = (over: Partial<TopBarModel> = {}): TopBarModel => ({
  title: "Insulin",
  present: [],
  self: "julian",
  owed: { count: 0, first: null },
  degraded: false,
  trail: [],
  ...over,
});

const setup = () => {
  const host = document.createElement("header");
  document.body.append(host);
  const opened: string[] = [];
  const backs: number[] = [];
  const steps: number[] = [];
  const bar = mountTopBar({
    host,
    openOwed: (thread) => opened.push(thread),
    openDocument: () => { backs.push(backs.length); },
    openTrail: (index) => { steps.push(index); },
  });
  bars.push(bar);
  return { host, bar, opened, backs, steps };
};

test("a waiting agent uses the same disc and says listening; a work claim says answering", () => {
  const { host, bar } = setup();
  const seat = { agent: "cc/test", since: 1, status: "listening" as const };
  bar.render(model({ present: [seat] }));
  expect(host.querySelectorAll(".zoom-disc-agent")).toHaveLength(1);
  expect(host.querySelector(".zoom-presence-status")?.textContent).toBe("listening");
  expect(host.querySelector(".zoom-disc")?.getAttribute("aria-label")).toBe("cc/test · listening");
  bar.render(model({ present: [{ ...seat, workingThread: "julian,1" }] }));
  expect(host.querySelector(".zoom-presence-status")?.textContent).toBe("answering");
  bar.render(model());
  expect(host.querySelectorAll(".zoom-disc")).toHaveLength(0);
});

test("the crumb starts at the record, with no preceding link", () => {
  const { host, bar } = setup();
  bar.render(model());
  expect(host.querySelector(".zoom-crumb-library")).toBeNull();
  expect(host.querySelector(".zoom-crumb-here")!.textContent).toBe("Insulin");
  expect([...host.querySelector(".zoom-crumb")!.children]
    .filter((el) => el.id !== "zoom-nav-toggle" && !(el as HTMLElement).hidden)[0]?.textContent).toBe("Insulin");
});

// FIX 4b (owner findings, 2026-09-08): board 1PH-0's Level 2 crumb -- `<record> ›
// <label>`, the record segment a door back to the document, the label the current level and not
// one. Before this fix the crumb read `<record>` at every level, so at Level 2 the
// record segment was not a door at all.
test("a conversation open adds a crumb segment and makes the record segment a real control; it is not one at Level 0", () => {
  const { host, bar, backs } = setup();

  bar.render(model());
  const recordAtDoc = host.querySelector<HTMLButtonElement>(".zoom-crumb-record")!;
  expect(recordAtDoc, "the record segment must exist").not.toBeNull();
  expect(recordAtDoc.hidden, "hidden -- not a real control -- at Level 0").toBe(true);
  expect(host.querySelector(".zoom-crumb-here")!.textContent).toBe("Insulin");

  bar.render(model({ trail: ["strongly inhibited…"] }));
  const record = host.querySelector<HTMLButtonElement>(".zoom-crumb-record")!;
  expect(record.hidden, "a real control once a conversation is open").toBe(false);
  expect(record.tagName).toBe("BUTTON");
  expect(record.textContent).toBe("Insulin");
  expect(host.querySelector(".zoom-crumb-here")!.textContent).toBe("strongly inhibited…");

  record.click();
  expect(backs, "activating it must reach opts.openDocument()").toEqual([0]);

  // And the record segment retracts, inert again, once the conversation closes.
  bar.render(model());
  expect(host.querySelector<HTMLButtonElement>(".zoom-crumb-record")!.hidden).toBe(true);
});

// LEVEL 3 (board 22W-0): `Insulin › Regulation › you, Sep 2 › archivist, 10:15`. The
// crumb grows by one segment per level, so a two-segment trail must render TWO segments -- the
// failure this catches is a crumb that keeps only the last one and silently says a branch is a
// child of the record.
//
// THE MIDDLE SEGMENT IS A DOOR AND THE LAST IS NOT, which is board 1PH-0's rule extended rather
// than restated: parent segments activate, the current node does not. Asserted as two facts, not
// one, so neither can absorb the other.
test("a two-level trail prints both segments, the parent one activatable and the last one not", () => {
  const { host, bar, steps } = setup();
  bar.render(model({ trail: ["a discussed passage", "archivist, 3h ago"] }));

  const record = host.querySelector<HTMLButtonElement>(".zoom-crumb-record")!;
  expect(record.hidden).toBe(false);
  expect(record.textContent).toBe("Insulin");

  const step = host.querySelector<HTMLButtonElement>(".zoom-crumb-step")!;
  expect(step, "the passage must still be on the crumb at Level 3").not.toBeNull();
  expect(step.textContent).toBe("a discussed passage");
  expect(step.tagName, "a parent segment is a door a keyboard can reach").toBe("BUTTON");
  step.click();
  expect(steps, "activating it must name its own index").toEqual([0]);

  const here = host.querySelector<HTMLElement>(".zoom-crumb-here")!;
  expect(here.textContent).toBe("archivist, 3h ago");
  expect(here.tagName, "the current node is not a control").toBe("SPAN");
  expect(here.getAttribute("aria-current")).toBe("page");

  // One separator per segment after the record.
  expect(host.querySelectorAll(".zoom-crumb-sep")).toHaveLength(2);
});

// And the crumb shrinks back. A tail rebuilt by appending would leave Level 3's segments standing
// behind Level 2's -- the shape a `hidden`-toggled static element could not produce and a rebuilt
// one can.
test("climbing back to Level 2 and Level 0 leaves no orphaned segment behind", () => {
  const { host, bar } = setup();
  bar.render(model({ trail: ["a discussed passage", "archivist, 3h ago"] }));
  expect(host.querySelectorAll(".zoom-crumb-step")).toHaveLength(1);

  bar.render(model({ trail: ["a discussed passage"] }));
  expect(host.querySelectorAll(".zoom-crumb-step"), "no step survives the climb").toHaveLength(0);
  expect(host.querySelector(".zoom-crumb-here")!.textContent).toBe("a discussed passage");
  expect(host.querySelectorAll(".zoom-crumb-sep")).toHaveLength(1);

  bar.render(model());
  expect(host.querySelector(".zoom-crumb-here")!.textContent).toBe("Insulin");
  expect(host.querySelector<HTMLButtonElement>(".zoom-crumb-record")!.hidden).toBe(true);
  expect(host.querySelectorAll(".zoom-crumb-sep")).toHaveLength(0);
});

// The nav toggle lives in the same element the tail rebuild clears out of, and `sidebar.ts` binds
// its own listener to that exact node at mount. A rebuild that started one child too early would
// take the button with it -- and the sidebar would stop opening, with nothing else failing.
test("the nav toggle survives every crumb rebuild, as the same node", () => {
  const { host, bar } = setup();
  // READ BEFORE THE FIRST RENDER, AND ASSERTED PRESENT AT EVERY STEP. Read after one instead, and
  // a rebuild that deletes the toggle outright makes this vacuous -- both sides are `null`, `toBe`
  // is satisfied, and the test passes over exactly the defect it exists to catch. Measured: a
  // mutation that cleared the whole crumb left this green in its first form (2026-09-09).
  const toggle = host.querySelector("#zoom-nav-toggle");
  expect(toggle, "topbar builds the toggle at mount, before any render").not.toBeNull();
  for (const trail of [[], ["a passage"], ["a passage", "archivist, 3h ago"], []]) {
    bar.render(model({ trail }));
    expect(host.querySelector("#zoom-nav-toggle"), "the same node, not a rebuilt one").toBe(toggle);
  }
});

// A record with no waiting conversations needs no waiting button.
test("the waiting button updates its count and disappears at zero", () => {
  const { host, bar } = setup();
  const dot = () => host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;

  bar.render(model());
  expect(dot().hidden).toBe(true);

  bar.render(model({ owed: { count: 2, first: "42.YWdlbnQ" } }));
  expect(dot().hidden).toBe(false);
  expect(dot().textContent).toBe("2 waiting on you→");
  bar.render(model());
  expect(dot().hidden).toBe(true);
});

// The count is visible without hovering; the accessible name explains the destination.
test("the waiting button shows its count and names its destination", () => {
  const { host, bar } = setup();
  bar.render(model({ owed: { count: 1, first: "42.YWdlbnQ" } }));
  const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;

  expect(owedSentence(1)).toBe("1 waiting on you · Open the first waiting conversation");
  expect(dot.getAttribute("aria-label")).toBe("1 waiting on you · Open the first waiting conversation");
  expect(dot.title).toBe("1 waiting on you · Open the first waiting conversation");
  expect(dot.textContent).toBe("1 waiting on you→");
  expect(dot.lastElementChild?.getAttribute("aria-hidden")).toBe("true");
});

test("activating the dot goes to the first thing it counts", () => {
  const { host, bar, opened } = setup();
  bar.render(model({ owed: { count: 3, first: "42.YWdlbnQ" } }));
  host.querySelector<HTMLButtonElement>(".zoom-state-dot")!.click();
  expect(opened).toEqual(["42.YWdlbnQ"]);
});

test("other records extend the dot's accessible sentence and tooltip, without adding a control", () => {
  const { host, bar, opened } = setup();
  bar.render(model({ owed: { count: 1, first: "42.YWdlbnQ" } }));
  const controls = host.querySelectorAll("button").length;
  bar.render(model({ owed: { count: 1, first: "42.YWdlbnQ" }, changedRecords: 2 }));
  const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;
  const sentence = "1 waiting on you · Open the first waiting conversation · 2 records changed";
  expect(dot.getAttribute("aria-label")).toBe(sentence);
  expect(dot.title).toBe(sentence);
  // The CLAUSE is never printed -- the button's own label is a separate decision, unchanged here.
  expect(host.textContent).not.toContain("records changed");
  expect(host.querySelectorAll(".zoom-state-dot")).toHaveLength(1);
  expect(host.querySelectorAll("button")).toHaveLength(controls);
  dot.click();
  expect(opened).toEqual(["42.YWdlbnQ"]);
});

test("a zero or absent projection removes the cross-record clause instead of claiming zero", () => {
  const { host, bar } = setup();
  for (const changedRecords of [1, 0, 2, undefined]) {
    bar.render(model({ unread: 1, changedRecords }));
    const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;
    const sentence = "1 unread responses · Review updates for you"
      + (changedRecords ? ` · ${changedRecords} record${changedRecords === 1 ? "" : "s"} changed` : "");
    expect(dot.getAttribute("aria-label")).toBe(sentence);
    expect(dot.title).toBe(sentence);
    // The printed label is untouched by this slice: the clause lives in the sentence alone.
    expect(dot.textContent).toBe("1 update for you→");
  }
});

// THE CLAUSE ENRICHES A SENTENCE; IT DOES NOT SUMMON A CONTROL. Activating the dot goes to the
// first thing it COUNTS, and other records are not among them -- they are one keystroke away in
// the shelf, which says which ones and who changed them, per row. So a record with no news of its
// own shows no dot, exactly as before this slice: a control that would navigate nowhere.
test("a cross-record fact alone never raises a control that leads nowhere", () => {
  const { host, bar, opened } = setup();
  bar.render(model({ changedRecords: 1 }));
  const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;
  expect(dot.hidden).toBe(true);
  dot.click();
  expect(opened).toEqual([]);
});

// One hue; the difference is shape, never a palette (spec §5). The three dresses are decided by
// seat SHAPE -- a namespaced seat is an agent -- and by who you are.
test("a person, an agent seat and you get three different discs", () => {
  expect(discKindFor("nik", "julian")).toBe("person");
  expect(discKindFor("advisor/claude", "julian")).toBe("agent");
  expect(discKindFor("julian", "julian")).toBe("you");
  // You are still you even when your seat is namespaced.
  expect(discKindFor("cc/zoom", "cc/zoom")).toBe("you");
});

// Row 158 ruled the UI word is AGENTS, not staff, and row 180 renamed the class with it. The
// retired name is asserted absent as well as the new one present, because a stray `.zoom-disc-staff`
// would simply go unstyled -- there is no rule left to make it visible.
test("an agent seat's disc is classed agent, not staff", () => {
  const { host, bar } = setup();
  bar.render(model({ present: [{ agent: "cc/brought", since: 1 }] }));
  expect(host.querySelectorAll(".zoom-disc-agent")).toHaveLength(1);
  expect(host.querySelector(".zoom-disc-staff")).toBeNull();
});

test("discs carry the seat as their second level, not as their label", () => {
  const { host, bar } = setup();
  bar.render(model({
    present: [
      { agent: "nik", since: 1 },
      { agent: "advisor/claude", since: 2 },
      { agent: "julian", since: 3 },
    ],
  }));
  const discs = [...host.querySelectorAll<HTMLElement>(".zoom-disc")];
  expect(discs.map((d) => d.textContent)).toEqual(["N", "C", "J"]);
  expect(discs.map((d) => d.className.replace("zoom-disc ", ""))).toEqual([
    "zoom-disc-person", "zoom-disc-agent", "zoom-disc-you",
  ]);
  // The initial alone names nobody; the seat is the disc's second level.
  expect(discs.map((d) => d.title)).toEqual(["nik", "advisor/claude", "julian"]);
  expect(discs[2]!.getAttribute("aria-label")).toBe("You, julian");
});

// No connection words. A single "Degraded" appears only in that state -- and nothing at all,
// not even an empty element with a reserved box, otherwise.
test("Degraded is the only connection word, and only in that state", () => {
  const { host, bar } = setup();
  const word = () => host.querySelector<HTMLElement>(".zoom-degraded")!;

  bar.render(model());
  expect(word().hidden).toBe(true);

  bar.render(model({ degraded: true }));
  expect(word().hidden).toBe(false);
  expect(word().textContent).toBe("Degraded");

  // Nothing anywhere in the bar says "Connected", "Connecting", or "Live".
  expect(host.textContent).not.toMatch(/connect|live|offline|sync/i);
});

/*
 * THE FLOAT'S VISIBILITY RULES, as a table.
 *
 * Tested through the predicate rather than through a live selection: driving jsdom's selection to
 * produce a real composition or a real read-only host tests jsdom, not the rule. Each clause has
 * its own row so a regression names which one broke.
 */
test("the float shows only for a real selection in an editable, settled editor", () => {
  const ok = { collapsed: false, insideEditor: true, editable: true, composing: false, measurable: true };
  expect(floatShouldShow(ok)).toBe(true);

  expect(floatShouldShow({ ...ok, collapsed: true }), "a caret is not a selection").toBe(false);
  expect(floatShouldShow({ ...ok, insideEditor: false }), "another surface's selection").toBe(false);
  expect(floatShouldShow({ ...ok, editable: false }), "a read-only host takes no edits").toBe(false);
  expect(floatShouldShow({ ...ok, composing: true }), "mid-IME the text is not settled").toBe(false);
  // The clause that keeps the float from surviving a zoom: a selection outlives the text being
  // hidden, so "still selected" is not the same question as "still on screen".
  expect(floatShouldShow({ ...ok, measurable: false }), "the passage is not on screen").toBe(false);
});

// I4 (final review). `topbar.ts` owns only the ELEMENT now -- `#zoom-nav-toggle` is the crumb's
// first child, a real button -- and wires no click of its own to it: `sidebar.ts` binds the one
// listener that opens and closes the sidebar (sidebar.test.ts covers that behaviour against the
// real button). A second, no-op listener here used to exist and bought nothing but a round of
// review to notice it was disarmed.
test("the nav toggle is the crumb's first child, and topbar wires no click of its own to it", () => {
  const { host, bar } = setup();
  bar.render(model());
  const toggle = host.querySelector<HTMLButtonElement>("#zoom-nav-toggle")!;
  expect(toggle.parentElement).toBe(host.querySelector(".zoom-crumb"));
  expect(toggle.parentElement!.firstElementChild).toBe(toggle);
  expect(toggle.type).toBe("button");
});

test("the top bar leaves nothing behind when destroyed", () => {
  const { host, bar } = setup();
  bar.render(model({ owed: { count: 1, first: "x" }, present: [{ agent: "nik", since: 1 }] }));
  expect(host.childElementCount).toBeGreaterThan(0);
  bar.destroy();
  expect(host.childElementCount).toBe(0);
});

// ---- Per-segment motion (0.104.0) ----
//
// The crumb used to delete and rebuild every segment on every render. That made per-segment motion
// impossible in both directions -- nothing could animate leaving because it was already gone, and
// an arrival animation would have fired on every segment every time because every segment was new.
// These pin the two identities that motion depends on. jsdom runs no animations, so what is gated
// here is WHICH NODE is where; the motion itself is gated in motion.test.ts against a real browser.

test("a segment that persists across a render keeps its node, so it cannot re-enter", () => {
  const { host, bar } = setup();
  bar.render(model({ trail: ["a discussed passage"] }));
  const passage = host.querySelector(".zoom-crumb-seg")!;
  bar.render(model({ trail: ["a discussed passage", "archivist, 3h ago"] }));
  expect(host.querySelector(".zoom-crumb-seg"), "the same node, not a rebuilt twin").toBe(passage);
  expect(passage.hasAttribute("data-entering"), "a segment that was already there does not enter").toBe(false);
  const added = host.querySelectorAll(".zoom-crumb-seg")[1]!;
  expect(added.hasAttribute("data-entering"), "only the new one enters").toBe(true);
});

test("a departing segment leaves as its ORIGINAL node, and is no longer part of the crumb", () => {
  const { host, bar } = setup();
  bar.render(model({ trail: ["a discussed passage", "archivist, 3h ago"] }));
  const leaving = host.querySelectorAll(".zoom-crumb-seg")[1]!;
  bar.render(model({ trail: ["a discussed passage"] }));
  // jsdom has no Web Animations, so `retire` removes it at once -- which is exactly the reduced-motion
  // path. What matters is that it is gone from the crumb's vocabulary the instant render returns.
  expect(host.querySelectorAll(".zoom-crumb-step"), "no door survives the climb").toHaveLength(0);
  expect(host.querySelector(".zoom-crumb-here")!.textContent).toBe("a discussed passage");
  expect(leaving.classList.contains("zoom-crumb-seg"), "reclassed out of the crumb").toBe(false);
  expect(leaving.getAttribute("aria-hidden"), "and hidden from assistive tech").toBe("true");
});

test("the first render never animates, so a deep link does not cascade its whole trail in", () => {
  const { host, bar } = setup();
  bar.render(model({ trail: ["a discussed passage", "archivist, 3h ago"] }));
  expect(host.querySelectorAll(".zoom-crumb-seg[data-entering]")).toHaveLength(0);
});

test("a segment changing role between door and here keeps its wrapper and separator", () => {
  const { host, bar } = setup();
  bar.render(model({ trail: ["a discussed passage", "archivist, 3h ago"] }));
  const wrap = host.querySelector(".zoom-crumb-seg")!;
  const sep = wrap.querySelector(".zoom-crumb-sep")!;
  expect(wrap.querySelector(".zoom-crumb-step"), "a door while something sits below it").not.toBeNull();
  bar.render(model({ trail: ["a discussed passage"] }));
  expect(host.querySelector(".zoom-crumb-seg"), "the same wrapper").toBe(wrap);
  expect(wrap.querySelector(".zoom-crumb-sep"), "and the same separator").toBe(sep);
  expect(wrap.querySelector(".zoom-crumb-here"), "now the page the reader is on").not.toBeNull();
});

test("an arrived segment stops saying it is entering, but only after render has returned", async () => {
  const { host, bar } = setup();
  bar.render(model({ trail: ["a discussed passage"] }));
  bar.render(model({ trail: ["a discussed passage", "archivist, 3h ago"] }));
  const added = host.querySelectorAll(".zoom-crumb-seg")[1]!;
  // Still marked when render returns -- the enter animation needs the attribute to be there to run.
  expect(added.hasAttribute("data-entering")).toBe(true);
  // jsdom runs no animations, which is the reduced-motion path: nothing to wait for, so it is
  // cleared a microtask later rather than left describing an arrival that is over.
  await Promise.resolve();
  expect(added.hasAttribute("data-entering")).toBe(false);
});

// WAS "Staff names its own root and returns to the record crumb without confusing a passage named
// Staff". `root: "staff"` was the bar's one non-record root and it retired with the staff page
// (board row 180). What that test also pinned, and what is kept here, is that a PASSAGE called
// "Staff" is just a passage: the record segment stays a door and its separator stays visible.
test("a passage named Staff is a passage: the record crumb stays a door beside it", () => {
  const { host, bar, backs } = setup();
  const record = host.querySelector<HTMLButtonElement>(".zoom-crumb-record")!;
  bar.render(model({ trail: ["Staff"] }));
  expect(record.hidden).toBe(false);
  expect(host.querySelector(".zoom-crumb-here")?.textContent).toBe("Staff");
  expect(host.querySelector<HTMLElement>(".zoom-crumb-sep")!.hidden).toBe(false);
  record.click();
  expect(backs).toHaveLength(1);
  bar.render(model());
  expect(host.querySelector(".zoom-crumb-here")?.textContent).toBe("Insulin");
});

test("the avatar group is one keyboard-accessible People door that survives repaints", () => {
  const host = document.createElement("header"); document.body.append(host);
  let visits = 0;
  const bar = mountTopBar({ host, openOwed: () => {}, openDocument: () => {}, openTrail: () => {}, people: () => { visits++; } });
  bars.push(bar);
  bar.render(model({ present: [{ agent: "julian", since: 1 }] }));
  const trigger = host.querySelector<HTMLButtonElement>(".zoom-people-trigger")!;
  expect(trigger.getAttribute("aria-label")).toBe("People on this document");
  expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
  trigger.focus(); trigger.click();
  bar.render(model({ present: [{ agent: "julian", since: 1 }, { agent: "cc/board", since: 2 }] }));
  expect(document.activeElement).toBe(trigger); expect(visits).toBe(1);
  expect(trigger.querySelectorAll(".zoom-disc")).toHaveLength(2);
});

test("archived state stays beside the record across levels, and clears on restore", () => {
  const { host, bar } = setup();
  for (const trail of [[], ["A passage"], ["A passage", "A reply"]]) {
    bar.render(model({ archived: true, trail }));
    const label = host.querySelector<HTMLElement>(".zoom-record-archived")!;
    expect(label.hidden).toBe(false);
    expect(label.textContent).toBe("Archived");
  }
  bar.render(model());
  expect(host.querySelector<HTMLElement>(".zoom-record-archived")!.hidden).toBe(true);
});

test("other records do not redirect the update door or enable it when this record is caught up", () => {
  const host = document.body.appendChild(document.createElement("header"));
  let visits = 0;
  const bar = mountTopBar({ host, openOwed: () => {}, openDocument: () => {}, openTrail: () => {}, openUpdates: () => { visits++; } });
  bars.push(bar); bar.render(model({ unread: 2, changedRecords: 2 }));
  const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;
  expect(dot.getAttribute("aria-label")).toBe("2 unread responses · Review updates for you · 2 records changed");
  expect(dot.textContent).toBe("2 updates for you→");
  dot.click(); expect(visits).toBe(1);
  // NOTHING HERE, with other records changed: the dot GOES. It used to stay and print "Caught
  // up" -- a claim scoped to this record, made by a disabled button, sitting beside a shelf that
  // was showing two changed records (owner, on screen, 2026-09-23). The changed records are the
  // shelf's to show; this control's only honest move is silence.
  bar.render(model({ unread: 0, changedRecords: 2 }));
  expect(dot.hidden).toBe(true);
  dot.click(); expect(visits).toBe(1);
});

// ---- what the dot claims (owner, on screen, 2026-09-23: "the attention mechanism in the top
// right seems to be completely untethered from this") ------------------------------------------

// THE DEFECT. `mount.ts` always passes `unread: review.count()`, a number -- so the owed branch
// was DEAD in the running app, and a record with three conversations waiting on you printed
// "Caught up" with the door disabled. Two states of one record contradicting each other in one
// control, with the shelf's own WAITING ON YOU band saying the opposite two panes away.
test("a record with conversations waiting on you never claims to be caught up", () => {
  const { host, bar, opened } = setup();
  bar.render(model({ unread: 0, owed: { count: 3, first: "42.YWdlbnQ" } }));
  const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;

  expect(dot.textContent).toBe("3 waiting on you→");
  expect(dot.hidden).toBe(false);
  expect(dot.disabled).toBe(false);
  dot.click();
  expect(opened).toEqual(["42.YWdlbnQ"]);
});

// AN OBLIGATION OUTRANKS NEWS, and it outranks it the same way the shelf ranks them: the WAITING
// ON YOU band sits above changed records there, so the dot cannot invert that ordering here.
test("waiting outranks unread, and the door goes where the words point", () => {
  const host = document.body.appendChild(document.createElement("header"));
  let reviews = 0;
  const opened: string[] = [];
  const bar = mountTopBar({ host, openOwed: (t) => opened.push(t), openDocument: () => {}, openTrail: () => {}, openUpdates: () => { reviews++; } });
  bars.push(bar);

  bar.render(model({ unread: 2, owed: { count: 1, first: "7.YWdlbnQ" } }));
  const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;
  expect(dot.textContent).toBe("1 waiting on you→");
  dot.click();
  expect(opened).toEqual(["7.YWdlbnQ"]);
  expect(reviews).toBe(0);
});

// SILENCE, NOT REASSURANCE. A quiet record says nothing at all: "Caught up" was a claim this
// control is not scoped to make -- the shelf next to it may be showing five changed records -- and
// it was a dead button making it. The spec's own rule is one state dot whose sentence is never
// printed, so when there is no state there is no dot.
test("a record with nothing owed and nothing unread shows no dot at all", () => {
  const { host, bar } = setup();
  bar.render(model({ unread: 0, owed: { count: 0, first: null }, changedRecords: 5 }));
  const dot = host.querySelector<HTMLButtonElement>(".zoom-state-dot")!;

  expect(dot.hidden).toBe(true);
  expect(dot.textContent).not.toContain("Caught up");
});
