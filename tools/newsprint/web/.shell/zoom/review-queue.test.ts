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
const mount = (f: ReturnType<typeof fixture>, seat = "julian", record = "r") => {
  const trigger = document.body.appendChild(document.createElement("button"));
  const opened: ReviewReply[] = [];
  const q = mountReviewQueue({ trigger, seat, open: r => opened.push(r), changed: vi.fn() });
  mounted.push(q); q.update(f.me.doc, record, f.me.files());
  return { q, trigger, opened, update: () => q.update(f.me.doc, record, f.me.files()) };
};
const click = (label: string) => {
  const b = [...document.querySelectorAll<HTMLButtonElement>(".zoom-review-queue button")].find(b => b.textContent === label);
  expect(b, label).toBeDefined(); b!.click();
};
test("the sidebar stays open while reading and marking read never changes the current response", () => {
  const f = fixture(); const { q, opened, trigger } = mount(f); q.toggle();
  const conversation = document.body.appendChild(document.createElement("main"));
  conversation.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  click("Mark read");
  expect(q.count()).toBe(1); expect(opened).toHaveLength(1);
  expect(document.querySelector('[aria-current="true"]')?.getAttribute("data-reply")).toBe(f.first);
  click("Mark unread"); expect(q.count()).toBe(2); expect(opened).toHaveLength(1);
  click("Next →"); expect(opened.at(-1)?.handle).toBe(f.second); expect(q.count()).toBe(2);
});
test("derives separate replies and navigates into the parent of a branch reply", () => {
  const f = fixture(); const rows = reviewReplies(f.me.doc, "julian");
  expect(rows.map(r => r.handle)).toEqual([f.first, f.second]);
  expect(rows[0]!.level).toEqual({ kind: "conversation", handle: f.thread });
  expect(rows[1]!.level).toEqual({ kind: "turn", handle: f.first });
  expect(reviewReplies(f.me.doc, "stranger")).toEqual([]);
});
test("opening, skipping, acknowledging one, and undo never write to or resolve the record", () => {
  const f = fixture(); const before = f.me.files(); const { q, opened } = mount(f);
  expect(q.count()).toBe(2); q.toggle(); expect(opened.at(-1)?.handle).toBe(f.first);
  click("Next →"); expect(opened.at(-1)?.handle).toBe(f.second); expect(q.count()).toBe(2);
  click("Mark read"); expect(q.count()).toBe(1);
  expect(document.querySelector(".zoom-review-current-label")!.textContent).toBe("Reading · marked read");
  expect(unansweredFor(f.me.doc, "julian")).toHaveLength(1);
  click("Undo"); expect(q.count()).toBe(2); expect(opened.at(-1)?.handle).toBe(f.second);
  expect(f.me.files()).toEqual(before);
});
test("read and next reaches the exact response, finishes without leaving, and retains unanswered access", () => {
  const f = fixture(); const { q, opened } = mount(f); q.toggle();
  click("Mark read"); click("Next →"); expect(q.count()).toBe(1); expect(opened.at(-1)?.handle).toBe(f.second);
  click("Mark read"); expect(q.count()).toBe(0); expect(opened).toHaveLength(2);
  expect(document.body.textContent).toContain("You’re caught up.");
  click("Awaiting reply 1"); expect(opened.at(-1)?.handle).toBe(f.second);
  expect(document.querySelector('[data-review-action="awaiting"]')?.getAttribute("aria-pressed")).toBe("true");
});
test("read markers survive remount; records are independent; late replies stay unread", () => {
  const f = fixture(); const first = mount(f); first.q.toggle(); click("Mark read"); first.q.destroy();
  const next = mount(f); expect(next.q.count()).toBe(1);
  expect(mount(f, "julian", "another").q.count()).toBe(2);
  f.post("A late update"); next.update(); expect(next.q.count()).toBe(2);
});
test("first-use baseline excludes old history but later human replies do not auto-acknowledge", () => {
  const f = fixture(); f.me.replyMarkdown(f.thread, "I saw the first two", "test"); f.peer.integrate(f.me.files());
  const last = f.post("New after that"); const { q, update } = mount(f);
  expect(q.count()).toBe(1); q.toggle(); expect(document.querySelector(".zoom-review-preview")!.textContent).toContain("New after that");
  f.me.replyMarkdown(f.thread, "Replying does not mark it read", "test"); update();
  expect(q.count()).toBe(1); expect(reviewReplies(f.me.doc, "julian").some(r => r.handle === last)).toBe(true);
});
test("new arrivals append without moving the selection; removed replies leave no stale next action", () => {
  const f = fixture(); const { q, opened, update } = mount(f); q.toggle();
  const late = f.post("Third"); update(); expect(opened.at(-1)?.handle).toBe(f.first);
  click("Next →"); expect(opened.at(-1)?.handle).toBe(f.second);
  click("Next →"); expect(opened.at(-1)?.handle).toBe(late);
  f.me.resolve(f.thread, "test"); update(); expect(q.count()).toBe(0);
  expect(document.querySelectorAll(".zoom-review-preview")).toHaveLength(0);
});
test("Escape closes only the queue, restores focus, and never acknowledges", () => {
  const f = fixture(); const { q, trigger } = mount(f); q.toggle();
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  window.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("false"); expect(document.activeElement).toBe(trigger); expect(q.count()).toBe(2);
});
test("unavailable storage preserves explicit markers for this session", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw Error("blocked"); });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("blocked"); });
  const f = fixture(); const { q, update } = mount(f); q.toggle(); click("Mark read");
  f.post("Late"); update(); expect(q.count()).toBe(2);
  expect(document.body.textContent).toContain("this session");
});

test("a read marker from another tab syncs without clearing other unread responses", () => {
  const f = fixture(); const { q } = mount(f); q.toggle();
  window.dispatchEvent(new StorageEvent("storage", { key: 'colophon:review:["r","julian"]:' + f.first, newValue: "read" }));
  expect(q.count()).toBe(1);
  window.dispatchEvent(new StorageEvent("storage", { key: 'colophon:review:["r","nik"]:' + f.second, newValue: "read" }));
  expect(q.count()).toBe(1);
});
