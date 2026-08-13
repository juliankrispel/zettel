// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createRemovedPassagePresenter } from "./removed-passage.ts";

afterEach(() => {
  document.body.replaceChildren();
});

test("a removed passage lands on its surviving neighbour and says plainly what happened", () => {
  const host = document.createElement("div");
  host.hidden = true;
  const neighbour = document.createElement("p");
  const scrollIntoView = vi.fn();
  neighbour.scrollIntoView = scrollIntoView;
  document.body.append(neighbour, host);
  const removed = createRemovedPassagePresenter({
    host,
    locate: (position) => position === 17 ? neighbour : null,
  });

  removed.show(17);

  expect(scrollIntoView).toHaveBeenCalledOnce();
  expect(host.hidden).toBe(false);
  const status = host.querySelector<HTMLElement>("[role=status]");
  expect(status?.textContent).toBe("This passage was removed.");
  expect(status?.hidden).toBe(false);
});

test("showing another removed passage keeps one stable notice", () => {
  const host = document.createElement("div");
  const neighbour = document.createElement("p");
  neighbour.scrollIntoView = vi.fn();
  document.body.append(neighbour, host);
  const removed = createRemovedPassagePresenter({ host, locate: () => neighbour });

  removed.show(3);
  const first = host.querySelector("[role=status]");
  removed.show(8);

  expect(host.querySelectorAll("[role=status]")).toHaveLength(1);
  expect(host.querySelector("[role=status]")).toBe(first);
});

test("clearing the removed-passage presentation removes and hides the notice", () => {
  const host = document.createElement("div");
  const neighbour = document.createElement("p");
  neighbour.scrollIntoView = vi.fn();
  document.body.append(neighbour, host);
  const removed = createRemovedPassagePresenter({ host, locate: () => neighbour });
  removed.show(4);

  removed.clear();

  expect(host.querySelector("[role=status]")).toBeNull();
  expect(host.hidden).toBe(true);
});

test("destroying the presenter leaves no reader-local notice behind", () => {
  const host = document.createElement("div");
  const neighbour = document.createElement("p");
  neighbour.scrollIntoView = vi.fn();
  document.body.append(neighbour, host);
  const removed = createRemovedPassagePresenter({ host, locate: () => neighbour });
  removed.show(4);

  removed.destroy();

  expect(host.childElementCount).toBe(0);
  expect(host.hidden).toBe(true);
});
