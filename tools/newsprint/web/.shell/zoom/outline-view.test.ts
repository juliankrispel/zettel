// @vitest-environment jsdom
import { expect, test } from "vitest";
import { renderOutline } from "./outline-view.ts";

const entry = (over: Partial<{ key: string; level: 1 | 2 | 3; title: string; ordinal: number; threads: number; waiting: boolean }> = {}) =>
  ({ key: "k1", level: 1 as const, title: "The Margin", threads: 0, waiting: false, ...over });

test("a row per heading, at its nesting, with the ordinal when there is one", () => {
  const host = document.createElement("div");
  renderOutline(host, [
    entry({ key: "a", level: 1, title: "The Margin", ordinal: 1 }),
    entry({ key: "b", level: 2, title: "The one house rule" }),
    entry({ key: "c", level: 3, title: "The detail" }),
  ], null, () => {});

  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-outline-row")];
  expect(rows).toHaveLength(3);
  expect(rows[0]!.dataset["level"]).toBe("1");
  expect(rows[1]!.dataset["level"]).toBe("2");
  expect(rows[2]!.dataset["level"]).toBe("3");
  expect(rows[2]!.textContent).toBe("The detail");
  expect(rows[0]!.textContent).toBe("§01 The Margin");
  expect(rows[1]!.textContent).toBe("The one house rule");
});

// THE RULING. The derivation carries `threads` and `waiting`; the Outline renders neither.
test("a section with threads and waiting renders no dot and no count", () => {
  const host = document.createElement("div");
  renderOutline(host, [entry({ threads: 7, waiting: true })], null, () => {});
  expect(host.querySelectorAll(".zoom-doc-dot, .zoom-outline-dot")).toHaveLength(0);
  expect(host.textContent).not.toMatch(/\b7\b/);
  expect(host.textContent).not.toMatch(/waiting|owed|open, not yours/i);
});

test("the current section is marked by weight, not by a second hue", () => {
  const host = document.createElement("div");
  renderOutline(host, [entry({ key: "a" }), entry({ key: "b", title: "Regulation" })], "b", () => {});
  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-outline-row")];
  expect(rows[1]!.getAttribute("aria-current")).toBe("true");
  expect(rows[0]!.getAttribute("aria-current")).toBeNull();
});

test("activating a row opens it by key", () => {
  const host = document.createElement("div");
  const opened: string[] = [];
  renderOutline(host, [entry({ key: "a" })], null, (k) => opened.push(k));
  host.querySelector<HTMLButtonElement>(".zoom-outline-row")!.click();
  expect(opened).toEqual(["a"]);
});

test("an empty document renders an empty list, not an error", () => {
  const host = document.createElement("div");
  renderOutline(host, [], null, () => {});
  expect(host.childElementCount).toBe(0);
});

test("the ordinal pads to two digits and does not truncate past nine", () => {
  const host = document.createElement("div");
  renderOutline(host, [
    entry({ key: "a", title: "First", ordinal: 1 }),
    entry({ key: "j", title: "Tenth", ordinal: 10 }),
  ], null, () => {});
  const rows = [...host.querySelectorAll<HTMLElement>(".zoom-outline-row")];
  expect(rows.map((r) => r.textContent)).toEqual(["§01 First", "§10 Tenth"]);
});
