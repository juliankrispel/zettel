// @vitest-environment jsdom
// The sheet's behaviour, and above all the two promises it makes to a reader who changes their
// mind: Escape closes it, and the caret goes back where it was.
import { beforeEach, expect, test, vi } from "vitest";
import { mountQuickFind } from "./find.ts";
import type { FindCandidate } from "./find-rank.ts";

const candidates: readonly FindCandidate[] = [
  { kind: "act", key: "new-record", text: "New record", where: "make one and open it", here: false },
  { kind: "record", key: "insulin", text: "Insulin", where: "on this host", here: false, order: 0 },
  { kind: "record", key: "glycogen", text: "Glycogen notes", where: "on this host", here: false, order: 1 },
  { kind: "passage", key: "b1", text: "It has a short half-life of 4–6 minutes", where: "Insulin", record: "insulin", here: true, order: 0 },
  { kind: "conversation", key: "t1", text: "Is the half-life per injection?", where: "Insulin · archivist", record: "insulin", here: true, owed: true, order: 0 },
];

let host: HTMLElement;
const key = (init: KeyboardEventInit & { key: string }): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  document.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  document.body.replaceChildren();
  host = document.createElement("div");
  host.id = "zoom-find";
  document.body.append(host);
});

const mount = (go: (key: string) => void = () => {}) => mountQuickFind({
  host, win: window, candidates: () => candidates,
  go: (row) => go(row.key),
});

test("⌘P opens it, and beats the browser's own Print", () => {
  const find = mount();
  const event = key({ key: "p", metaKey: true });
  expect(find.isOpen()).toBe(true);
  expect(event.defaultPrevented).toBe(true);
  find.destroy();
});

test("nothing typed lists the records — the sidebar, under a key", () => {
  const find = mount();
  find.open();
  expect([...host.querySelectorAll(".zoom-find-row .zoom-find-words")].map((node) => node.textContent))
    .toEqual(["Insulin", "Glycogen notes"]);
  find.destroy();
});

test("typing ranks every kind, marks the matched letters, and counts the records reached", () => {
  const find = mount();
  find.open();
  const field = host.querySelector<HTMLInputElement>(".zoom-find-input")!;
  field.value = "half";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const kinds = [...host.querySelectorAll(".zoom-find-row")].map((row) => (row as HTMLElement).dataset["kind"]);
  // The conversation leads because it is waiting on this seat — the rise OWED is for. Both are
  // in the record being read, so HERE cancels out and the obligation is what is left.
  expect(kinds).toEqual(["conversation", "passage"]);
  expect(host.querySelector(".zoom-find-hit")?.textContent).toBe("half");
  expect(host.querySelector(".zoom-find-count")?.textContent).toBe("2 in 1 record");
  expect(host.querySelector(".zoom-find-owed")).not.toBeNull();
  find.destroy();
});

test("the arrows move the selection and wrap, and Enter goes to the selected row", () => {
  const went: string[] = [];
  const find = mount((key) => went.push(key));
  find.open();
  key({ key: "ArrowDown" });
  expect(host.querySelectorAll(".zoom-find-row")[1]?.getAttribute("aria-selected")).toBe("true");
  key({ key: "ArrowUp" });
  key({ key: "ArrowUp" });
  expect(host.querySelectorAll(".zoom-find-row")[1]?.getAttribute("aria-selected")).toBe("true");
  key({ key: "Enter" });
  expect(went).toEqual(["glycogen"]);
  expect(find.isOpen()).toBe(false);
  find.destroy();
});

test("Escape closes it and the caret goes back to the word it left", () => {
  const prose = document.createElement("div");
  prose.contentEditable = "true";
  // jsdom does not make a contenteditable focusable on its own; the tabindex is the harness's,
  // not the page's. What is under test is that focus is RESTORED, not what the browser focuses.
  prose.tabIndex = 0;
  prose.textContent = "a passage being read";
  document.body.append(prose);
  const range = document.createRange();
  range.setStart(prose.firstChild!, 2);
  range.setEnd(prose.firstChild!, 9);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  prose.focus();

  const find = mount();
  key({ key: "p", metaKey: true });
  expect(document.activeElement).toBe(host.querySelector(".zoom-find-input"));
  const escape = key({ key: "Escape" });

  expect(find.isOpen()).toBe(false);
  // preventDefault is the signal main.ts's level router bails on: one Escape never both closes
  // this and climbs a level.
  expect(escape.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(prose);
  // THE SELECTION'S HALF OF THIS IS GATED IN A BROWSER, NOT HERE. jsdom restores focus but does
  // not carry a re-added Range across a focus change (measured: the offsets come back 0,0), so a
  // jsdom assertion about the caret would test the harness. `shell-quick-find.e2e.ts` presses ⌘P
  // mid-selection in Chromium and reads the selection back.
  find.destroy();
});

test("a matchless query says so rather than showing everything", () => {
  const find = mount();
  find.open();
  const field = host.querySelector<HTMLInputElement>(".zoom-find-input")!;
  field.value = "zzzz";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  expect(host.querySelectorAll(".zoom-find-row")).toHaveLength(0);
  expect(host.querySelector(".zoom-find-count")?.textContent).toBe("nothing by that name");
  find.destroy();
});

test("destroy leaves no listener behind", () => {
  const find = mount();
  find.destroy();
  key({ key: "p", metaKey: true });
  expect(host.hidden).toBe(true);
  expect(host.children).toHaveLength(0);
});

test("candidates are read again on every keystroke, never cached at open", () => {
  const read = vi.fn(() => candidates);
  const find = mountQuickFind({ host, win: window, candidates: read, go: () => {} });
  find.open();
  const before = read.mock.calls.length;
  const field = host.querySelector<HTMLInputElement>(".zoom-find-input")!;
  field.value = "in";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  expect(read.mock.calls.length).toBeGreaterThan(before);
  find.destroy();
});

// WAS "Staff is a destination in the finder, and its row says it is a page". The one `place` row was
// the staff page, retired with the in-app runner (board row 180); the claim it carried -- a row that
// belongs to no record is still reachable by name, and its line says what kind of thing it is -- now
// rides on the verb, which is the only such row left.
test("New record is reachable in the finder, and its row says it is an action", () => {
  const went: string[] = [];
  const find = mount((key) => went.push(key));
  find.open();
  const field = host.querySelector<HTMLInputElement>(".zoom-find-input")!;
  field.value = "new rec";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const row = host.querySelector<HTMLElement>(".zoom-find-row[data-kind='act']")!;
  expect(row).not.toBeNull();
  expect(row.querySelector(".zoom-find-words")?.textContent).toBe("New record");
  expect(row.querySelector(".zoom-find-kind")?.textContent).toBe("action");
  key({ key: "Enter" });
  expect(went).toEqual(["new-record"]);
  find.destroy();
});

test("archive titles are loaded only on explicit inclusion, with the current query kept", async () => {
  let title = 'old-name';
  let release!: () => void;
  const load = vi.fn(async () => { await new Promise<void>(r => { release = r; }); title = 'Old notes'; });
  const find = mountQuickFind({ host, win: window, go: () => {}, loadArchives: load,
    candidates: () => [...candidates, { kind: 'record', key: 'old', text: title, where: 'archived', here: false, archived: true }],
  });
  find.open();
  const field = host.querySelector<HTMLInputElement>('.zoom-find-input')!;
  field.value = 'old'; field.dispatchEvent(new Event('input'));
  expect(load).not.toHaveBeenCalled();
  expect(host.querySelectorAll('.zoom-find-row')).toHaveLength(0);
  host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  expect(load).toHaveBeenCalledTimes(1);
  expect(host.querySelector('.zoom-loading')?.getAttribute('aria-label')).toBe('Loading archived records');
  expect(host.textContent).not.toContain('Loading');
  release();
  await vi.waitFor(() => expect(host.textContent).toContain('Old notes'));
  expect(field.value).toBe('old');
  find.close(); find.open();
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(false);
  expect(load).toHaveBeenCalledTimes(1);
  find.destroy();
});
