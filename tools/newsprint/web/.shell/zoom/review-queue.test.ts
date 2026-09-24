// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads, unansweredFor } from "@zettel/marginalia";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { mountReviewQueue, reviewReplies, type ReviewReply } from "./review-queue.ts";
registerCommentIsland();
const mounted: ReturnType<typeof mountReviewQueue>[] = [];
afterEach(() => { mounted.splice(0).forEach(q => q.destroy()); document.body.replaceChildren(); localStorage.clear(); vi.restoreAllMocks(); });
const fixture = () => {
  const base = serialize(doc(marker(pid("owner", 0), "paragraph"), text(pid("owner", 1), "A passage to review.")));
  const me = new Client("julian", base);
  const thread = me.comment(1, 8, "test").handle;
  me.replyMarkdown(thread, "What changed?", "test");
  const peer = new Client("cc/review", base, me.files());
  const post = (value: string, parent?: string) => {
    peer.integrate(me.files()); peer.replyMarkdown(thread, value, "test", Date.now(), ["julian"], parent);
    me.integrate(peer.files());
    return readThreads(me.doc).find(t => t.handle === thread)!.replies.at(-1)!.handle;
  };
  const first = post("First fix is ready.");
  const second = post("Second fix needs a decision.", first);
  return { me, peer, thread, first, second, post };
};
const mount = (f: ReturnType<typeof fixture>, record = "r", deep = false) => {
  document.body.innerHTML = '<main id="zoom-conversation"><div id="zoom-passage"></div><div id="zoom-convo-body"></div></main>';
  const trigger = document.body.appendChild(document.createElement("button"));
  const opened: ReviewReply[] = [];
  const paint = (rows: readonly ReviewReply[]) => {
    document.getElementById("zoom-convo-body")!.innerHTML = rows.map(r => `<article class="zoom-turn" data-handle="${r.handle}"><div class="zoom-turn-actions"></div></article>`).join("");
  };
  const q = mountReviewQueue({ trigger, seat: "julian", deepThreads: deep, open: r => {
    opened.push(r);
    const target = { thread: r.thread, replyTo: r.level.kind === "turn" ? r.level.handle : null, answering: null };
    paint(reviewReplies(f.me.doc, "julian", deep).filter(i => i.level.kind === r.level.kind && i.level.kind !== "document" && "handle" in i.level && "handle" in r.level && i.level.handle === r.level.handle));
    q.setView(target);
  }, changed: vi.fn() });
  mounted.push(q); q.update(f.me.doc, record);
  return { q, trigger, opened, paint, update: () => q.update(f.me.doc, record) };
};
const click = (label: string) => {
  const b = [...document.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].find(b => b.textContent === label);
  expect(b, label).toBeDefined(); b!.click();
};
const nav = () => document.querySelector<HTMLElement>(".zoom-review-navigation")!;
test("updates open in context, count individual replies and end on the last reply without marking read", () => {
  const f = fixture(); const third = f.post("One more answer", f.second);
  const { q, opened } = mount(f); const before = f.me.files(); q.start();
  expect(opened.at(-1)?.handle).toBe(f.first);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(nav().textContent).toContain("Reply 1 of 3");
  click("Next reply →"); expect(opened.at(-1)?.handle).toBe(f.second);
  expect(nav().textContent).toContain("Reply 2 of 3");
  click("Next reply →"); expect(opened.at(-1)?.handle).toBe(third);
  expect(nav().hidden).toBe(true); expect(q.count()).toBe(3);
  expect(f.me.files()).toEqual(before);
  expect(document.querySelector(".zoom-review-boundary")?.textContent).toBe("New since you last read");
});
// THE TURN IS THE CONTROL (Julian, 2026-09-21: "I'd like to be able to mark something as read by
// clicking on it"). The per-turn "Mark read" button is gone: the whole turn takes the click, and
// reading still writes nothing to the record.
const turnEl = (handle: string) => document.querySelector<HTMLElement>(`.zoom-turn[data-handle="${handle}"]`)!;

test("clicking a turn marks it read, writes nothing to the record, and leaves no button behind", () => {
  const f = fixture(), before = f.me.files(); const { q, opened } = mount(f); q.start();
  expect(document.querySelector(".zoom-review-read"), "no per-turn button any more").toBeNull();
  turnEl(f.first).click();
  expect(q.count()).toBe(1); expect(opened).toHaveLength(1);
  expect(unansweredFor(f.me.doc, "julian")).toHaveLength(1); expect(f.me.files()).toEqual(before);
  click("Next reply →"); turnEl(f.second).click(); expect(q.count()).toBe(0);
  q.start(); expect(opened).toHaveLength(2); expect(nav().hidden).toBe(true);
});

// ONE WAY ONLY (ruled 2026-09-21): "marking something as unread should be reversible, at least not
// via clicking again... it should go in something that provides more friction".
test("a second click does not put a turn back to unread", () => {
  const f = fixture(); const { q } = mount(f); q.start();
  turnEl(f.first).click();
  const after = q.count();
  turnEl(f.first).click();
  turnEl(f.first).click();
  expect(q.count()).toBe(after);
  expect(turnEl(f.first).dataset["read"]).toBe("true");
});

// A CLICK ON A CONTROL IS THAT CONTROL'S. Opening a branch or pressing Reply must not also spend
// the read marker of the turn it sits in.
test("a click on a control inside a turn does not mark the turn read", () => {
  const f = fixture(); const { q } = mount(f); q.start();
  const before = q.count();
  const inner = document.createElement("button");
  inner.textContent = "2 replies ›";
  turnEl(f.first).append(inner);
  inner.click();
  expect(q.count()).toBe(before);
  expect(turnEl(f.first).dataset["read"]).toBe("false");
});

// SELECTING A QUOTE IS READING, NOT ACKNOWLEDGING. The click that ends a drag-selection would
// otherwise silently spend the marker of the turn you were quoting from.
test("a click that ends a text selection does not mark the turn read", () => {
  const f = fixture(); const { q } = mount(f); q.start();
  const before = q.count();
  const turn = turnEl(f.first);
  turn.append(document.createTextNode("First fix is ready."));
  const range = document.createRange();
  range.selectNodeContents(turn);
  getSelection()!.removeAllRanges(); getSelection()!.addRange(range);
  turn.click();
  expect(q.count()).toBe(before);
  getSelection()!.removeAllRanges();
});

// EVERY TURN SAYS WHICH IT IS, not only the ones above the divider: `data-read` is what the ink
// weight in zoom.css keys off, and a turn read out of order must look read where it stands.
test("every turn carries its read state", () => {
  const f = fixture(); const sibling = f.post("A second answer in the same list.");
  const { q } = mount(f); q.start();
  expect(turnEl(f.first).dataset["read"]).toBe("false");
  expect(turnEl(sibling).dataset["read"]).toBe("false");
  // Read out of order: the LATER turn is clicked, and only it changes.
  turnEl(sibling).click();
  expect(turnEl(sibling).dataset["read"]).toBe("true");
  expect(turnEl(f.first).dataset["read"]).toBe("false");
});

test("a focused turn takes Enter and Space for the same act, and is reachable by Tab", () => {
  const f = fixture(); const sibling = f.post("A second answer in the same list.");
  const { q } = mount(f); q.start();
  const before = q.count();
  expect(turnEl(f.first).tabIndex, "an unread turn is in the tab order").toBe(0);
  turnEl(f.first).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(q.count()).toBe(before - 1);
  expect(turnEl(f.first).tabIndex, "a read turn leaves it -- reading is one-way").toBe(-1);
  turnEl(sibling).dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
  expect(q.count()).toBe(before - 2);
});
test("successful reply acknowledges only its level from the pre-send snapshot; other branches and later arrivals stay unread", () => {
  const f = fixture(); const { q, update } = mount(f, "r", true);
  const before = f.me.doc;
  f.me.replyMarkdown(f.thread, "Thanks", "test"); update();
  f.post("Arriving after the send"); update();
  q.replied({ thread: f.thread, replyTo: null, answering: null }, before);
  expect(q.count()).toBe(2); // nested response + later arrival
  const branchBefore = f.me.doc;
  q.replied({ thread: f.thread, replyTo: f.first, answering: "cc/review" }, branchBefore);
  expect(q.count()).toBe(1);
});
test("read markers persist, records are independent, and first-use history keeps its baseline", () => {
  const f = fixture(); f.me.replyMarkdown(f.thread, "Already seen", "test");
  f.post("New since then"); const first = mount(f); expect(first.q.count()).toBe(1);
  first.q.replied({ thread: f.thread, replyTo: null, answering: null }, f.me.doc); first.q.destroy();
  const next = mount(f); expect(next.q.count()).toBe(0);
  expect(mount(f, "another").q.count()).toBe(1);
});
test("new arrivals do not move or extend the current review; resolved responses leave no stale navigation", () => {
  const f = fixture(); const { q, opened, update } = mount(f); q.start();
  f.post("Third"); update(); expect(opened.at(-1)?.handle).toBe(f.first);
  expect(nav().textContent).toContain("Reply 1 of 2");
  click("Next reply →"); expect(opened.at(-1)?.handle).toBe(f.second); expect(nav().hidden).toBe(true);
  expect(q.count()).toBe(3);
  f.me.resolve(f.thread, "test"); update(); expect(q.count()).toBe(0);
  expect(nav().hidden).toBe(true);
});
test("leaving a conversation hides navigation without acknowledging replies", () => {
  const f = fixture(); const { q, opened } = mount(f); q.start();
  q.setView(null); expect(nav().hidden).toBe(true); expect(q.count()).toBe(2);
  window.dispatchEvent(new Event("scroll"));
  document.dispatchEvent(new WheelEvent("wheel", { deltaY: 1000, bubbles: true }));
  window.dispatchEvent(new Event("scroll"));
  expect(q.count()).toBe(2); expect(opened).toHaveLength(1);
});
test("unavailable storage keeps markers for the session; cross-tab reads remain scoped to the seat", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("blocked"); });
  const f = fixture(); const { q, trigger, update } = mount(f); q.start();
  document.querySelector<HTMLElement>(".zoom-turn[data-handle]")!.click();
  f.post("Late"); update(); expect(q.count()).toBe(2); q.start(); expect(trigger.getAttribute("aria-description")).toContain("this session");
  window.dispatchEvent(new StorageEvent("storage", { key: 'colophon:review:["r","julian"]:' + f.second, newValue: "read" }));
  expect(q.count()).toBe(1);
  window.dispatchEvent(new StorageEvent("storage", { key: 'colophon:review:["r","nik"]:' + f.post("Another"), newValue: "read" }));
  expect(q.count()).toBe(1);
});
test("derives the parent level of a branch response", () => {
  // BRANCH LEVELS, ASKED FOR. DEEP_THREADS is off (2026-09-24), so a reply's level is its
  // conversation unless the second level is requested -- this test is about that derivation.
  const f = fixture(); const rows = reviewReplies(f.me.doc, "julian", true);
  expect(rows.map(r => r.handle)).toEqual([f.first, f.second]);
  expect(rows[1]!.level).toEqual({ kind: "turn", handle: f.first });
  expect(reviewReplies(f.me.doc, "stranger")).toEqual([]);
});

test("four replies across three conversations retain record order and leave no review UI after teardown", () => {
  const f = fixture();
  for (const question of ["Second question", "Third question"]) {
    const thread = f.me.comment(1, 8, "test").handle;
    f.me.replyMarkdown(thread, question, "test");
    f.peer.integrate(f.me.files()); f.peer.replyMarkdown(thread, "New answer to " + question, "test");
    f.me.integrate(f.peer.files());
  }
  const { q, opened } = mount(f); q.start();
  const expected = reviewReplies(f.me.doc, "julian").map(r => r.handle);
  expect(q.count()).toBe(4);
  for (let i = 1; i < 4; i++) {
    expect(nav().textContent).toContain(`Reply ${i} of 4`); click("Next reply →");
  }
  expect(opened.map(r => r.handle)).toEqual(expected);
  expect(nav().hidden).toBe(true); expect(q.count()).toBe(4);
  q.destroy(); expect(document.querySelector(".zoom-review-navigation")).toBeNull();
  expect(document.querySelector(".zoom-review-read")).toBeNull();
});

const arrivalScene = (deep = false) => {
  const positions = new Map<string, number>(), heights = new Map<string, number>();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    return new DOMRect(0, this.matches(".zoom-turn") ? positions.get(this.dataset["handle"]!) ?? 1200 : 0, 600, this.matches(".zoom-turn") ? heights.get(this.dataset["handle"]!) ?? 100 : 0);
  });
  const f = fixture(), scene = mount(f, "r", deep);
  scene.q.setView({ thread: f.thread, replyTo: null, answering: null });
  const render = async () => { scene.paint(reviewReplies(f.me.doc, "julian", deep)); await Promise.resolve(); };
  return { f, ...scene, positions, heights, render };
};
test("below-fold arrivals get one local door; visiting or reaching them does not mark them read", async () => {
  const { f, q, opened, update, render, positions, heights } = arrivalScene();
  await render(); expect(nav().hidden).toBe(true); // Existing unread replies are not arrivals.
  const first = f.post("Arrived below"); heights.set(first, 0); update(); await render();
  expect(nav().hidden).toBe(true);
  heights.set(first, 100);
  document.getElementById("zoom-convo-body")!.dispatchEvent(new Event("animationend"));
  expect(nav().textContent).toContain("↓ 1 new reply"); expect(opened).toHaveLength(0);
  const second = f.post("Another below"); update(); await render();
  expect(nav().textContent).toContain("↓ 2 new replies");
  const before = f.me.files(); click("↓ 2 new replies"); expect(opened.at(-1)?.handle).toBe(first);
  expect(q.count()).toBe(4); expect(f.me.files()).toEqual(before);
  positions.set(first, 200); window.dispatchEvent(new Event("scroll"));
  expect(nav().textContent).toContain("↓ 1 new reply");
  positions.set(second, 400); window.dispatchEvent(new Event("scroll"));
  expect(nav().hidden).toBe(true); expect(q.count()).toBe(4);
});
test("in-view replies, own replies and another branch do not advertise below-fold news", async () => {
  // "another branch" is only a thing when branches are a level: DEEP_THREADS is off by default.
  const { f, q, update, render, positions } = arrivalScene(true);
  const visible = f.post("Already in sight"); positions.set(visible, 200); update(); await render();
  f.me.replyMarkdown(f.thread, "My answer", "test"); update(); await render();
  f.post("Elsewhere", f.first); update(); await render();
  expect(nav().hidden).toBe(true);
  q.setView(null); expect(document.getElementById("zoom-conversation")?.hasAttribute("data-update-space")).toBe(false);
});
test("arrivals yield to a frozen review sequence and disappear when leaving or resolving", async () => {
  const { f, q, update, render } = arrivalScene(); q.start();
  f.post("Below while reviewing"); update(); await render();
  expect(nav().textContent).toContain("Reply 1 of 2");
  expect(document.querySelector<HTMLButtonElement>(".zoom-review-arrivals")!.hidden).toBe(true);
  q.setView(null); expect(nav().hidden).toBe(true);
  q.setView({ thread: f.thread, replyTo: null, answering: null });
  // The global sequence may return, but the old live-arrival notification does not.
  expect(document.querySelector<HTMLButtonElement>(".zoom-review-arrivals")!.hidden).toBe(true);
  f.me.resolve(f.thread, "test"); update(); expect(nav().hidden).toBe(true);
});

// ---- slice 4: the line says what it walks, and offers a way out -------------------------------

test("the line names replies rather than 'updates', and its Next names them too", () => {
  const f = fixture();
  const { q } = mount(f); q.start();
  expect(nav().textContent).toContain("Reply 1 of 2");
  expect(nav().textContent).toContain("Next reply →");
  // The old vocabulary is gone, not merely joined: "update" said nothing about what was being
  // walked, and the derivation was always replies (row 164).
  expect(nav().textContent).not.toContain("Update");
});

// CLOSING KEEPS YOUR PLACE. It ends the sequence, not the reading: the reader stays on the turn
// they were looking at, nothing is marked read by the act of leaving, and the count on the state
// dot is untouched -- so the same review can be started again from where it was.
test("Close review takes the line away without marking anything read", () => {
  const f = fixture();
  const { q } = mount(f); q.start();
  const before = q.count();

  click("Close review");

  expect(nav().hidden).toBe(true);
  expect(q.count()).toBe(before);
});
