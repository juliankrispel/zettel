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
const mount = (f: ReturnType<typeof fixture>, record = "r") => {
  document.body.innerHTML = '<main id="zoom-conversation"><div id="zoom-passage"></div><div id="zoom-convo-body"></div></main>';
  const trigger = document.body.appendChild(document.createElement("button"));
  const opened: ReviewReply[] = [];
  const paint = (rows: readonly ReviewReply[]) => {
    document.getElementById("zoom-convo-body")!.innerHTML = rows.map(r => `<article class="zoom-turn" data-handle="${r.handle}"><div class="zoom-turn-actions"></div></article>`).join("");
  };
  const q = mountReviewQueue({ trigger, seat: "julian", open: r => {
    opened.push(r);
    const target = { thread: r.thread, replyTo: r.level.kind === "turn" ? r.level.handle : null, answering: null };
    paint(reviewReplies(f.me.doc, "julian").filter(i => i.level.kind === r.level.kind && i.level.kind !== "document" && "handle" in i.level && "handle" in r.level && i.level.handle === r.level.handle));
    q.setView(target);
  }, changed: vi.fn() });
  mounted.push(q); q.update(f.me.doc, record, f.me.files());
  return { q, trigger, opened, update: () => q.update(f.me.doc, record, f.me.files()) };
};
const click = (label: string) => {
  const b = [...document.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')].find(b => b.textContent === label);
  expect(b, label).toBeDefined(); b!.click();
};
const choose = (handle: string) => document.querySelector<HTMLButtonElement>(`[data-reply="${handle}"]`)!.click();
test("opening only discloses choices; choosing closes the popover and offers navigation on the page", () => {
  const f = fixture(); const { q, opened, trigger } = mount(f); q.toggle();
  expect(opened).toHaveLength(0); expect(q.count()).toBe(2);
  choose(f.first); expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(opened.at(-1)?.handle).toBe(f.first);
  expect(document.querySelector(".zoom-review-navigation")?.textContent).toContain("Update 1 of 2");
  click("Next →"); expect(opened.at(-1)?.handle).toBe(f.second); expect(q.count()).toBe(2);
});
test("mark read lives with the response, disappears after use, and never resolves or writes the record", () => {
  const f = fixture(), before = f.me.files(); const { q, opened } = mount(f); q.toggle(); choose(f.first);
  const mark = document.querySelector<HTMLButtonElement>(".zoom-turn .zoom-review-read")!;
  expect(mark.textContent).toBe("Mark read"); mark.focus(); mark.click();
  expect(q.count()).toBe(1); expect(opened).toHaveLength(1);
  expect(document.querySelector(".zoom-review-read")).toBeNull();
  expect(document.activeElement?.className).toBe("zoom-turn");
  expect(document.body.textContent).not.toContain("Mark unread");
  expect(unansweredFor(f.me.doc, "julian")).toHaveLength(1); expect(f.me.files()).toEqual(before);
  click("Next →"); click("Mark read"); expect(q.count()).toBe(0);
  q.toggle(); expect(document.body.textContent).toContain("You’re caught up."); click("All");
  expect(document.querySelectorAll(".zoom-review-preview")).toHaveLength(2);
  click("Awaiting reply 1"); expect(document.querySelectorAll(".zoom-review-preview")).toHaveLength(1);
});
test("successful reply acknowledges only its level from the pre-send snapshot; other branches and later arrivals stay unread", () => {
  const f = fixture(); const { q, update } = mount(f);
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
test("new arrivals do not move the current review; removed responses leave no stale navigation", () => {
  const f = fixture(); const { q, opened, update } = mount(f); q.toggle(); choose(f.first);
  f.post("Third"); update(); expect(opened.at(-1)?.handle).toBe(f.first);
  click("Next →"); expect(opened.at(-1)?.handle).toBe(f.second);
  expect(document.querySelector<HTMLButtonElement>('.zoom-review-navigation button:last-child')?.disabled).toBe(true);
  f.me.resolve(f.thread, "test"); update(); expect(q.count()).toBe(0);
  expect(document.querySelector<HTMLElement>(".zoom-review-navigation")?.hidden).toBe(true);
});
test("Escape and outside clicks dismiss without acknowledging or opening a conversation", () => {
  const f = fixture(); const { q, trigger, opened } = mount(f); q.toggle();
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  window.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("false"); expect(document.activeElement).toBe(trigger);
  q.toggle(); document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(trigger.getAttribute("aria-expanded")).toBe("false"); expect(opened).toHaveLength(0); expect(q.count()).toBe(2);
});
test("unavailable storage keeps markers for the session; cross-tab reads remain scoped to the seat", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("blocked"); });
  const f = fixture(); const { q, update } = mount(f); q.toggle(); choose(f.first); click("Mark read");
  f.post("Late"); update(); expect(q.count()).toBe(2); q.toggle(); expect(document.body.textContent).toContain("this session");
  window.dispatchEvent(new StorageEvent("storage", { key: 'colophon:review:["r","julian"]:' + f.second, newValue: "read" }));
  expect(q.count()).toBe(1);
  window.dispatchEvent(new StorageEvent("storage", { key: 'colophon:review:["r","nik"]:' + f.post("Another"), newValue: "read" }));
  expect(q.count()).toBe(1);
});
test("derives the parent level of a branch response", () => {
  const f = fixture(); const rows = reviewReplies(f.me.doc, "julian");
  expect(rows.map(r => r.handle)).toEqual([f.first, f.second]);
  expect(rows[1]!.level).toEqual({ kind: "turn", handle: f.first });
  expect(reviewReplies(f.me.doc, "stranger")).toEqual([]);
});

test("a flat thread offers one catch-up entry at its first unread reply", () => {
  const f = fixture();
  const third = f.post("Answer to the answer", f.second);
  const { q, opened } = mount(f);
  q.toggle();
  expect(document.querySelectorAll(".zoom-review-preview")).toHaveLength(2);
  const branch = document.querySelector<HTMLButtonElement>(`[data-reply="${f.second}"]`)!;
  expect(branch.textContent).toContain("2 new replies");
  branch.click();
  expect(opened.at(-1)?.handle).toBe(f.second);
  expect(opened.at(-1)?.level).toEqual({ kind: "turn", handle: f.first });
  expect(document.querySelector(".zoom-review-boundary")?.textContent).toBe("New since your last visit");
  expect(document.querySelector(`[data-handle="${third}"]`)).not.toBeNull();
  expect(q.count()).toBe(3);
});
