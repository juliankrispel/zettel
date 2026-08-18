// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createPassageArrivalController } from "./passage-arrival.ts";

afterEach(() => {
  document.body.replaceChildren();
});

test("a deliberate hash arrival navigates to and marks the resolved passage", () => {
  const element = document.createElement("p");
  element.id = "9.d3JpdGVy";
  document.body.append(element);
  const mark = vi.fn();
  const navigate = vi.fn();
  const controller = createPassageArrivalController({
    resolve: (handle) => handle === element.id
      ? { kind: "live", handle, blockKey: "writer:9", element }
      : { kind: "unknown", handle },
    navigate,
    marker: { mark, clear: vi.fn() },
  });

  expect(controller.arrive(element.id, "hash")).toBe("live");
  expect(navigate).toHaveBeenCalledWith(
    { kind: "live", handle: element.id, blockKey: "writer:9", element },
    "hash",
    expect.any(Function),
  );
  expect(mark, "the marker waits for the navigation to settle").not.toHaveBeenCalled();
  navigate.mock.calls[0]![2]();
  expect(mark).toHaveBeenCalledWith(element);
});

test("an exact range arrival navigates by its owning element but highlights only the range", () => {
  const element = document.createElement("p");
  element.textContent = "before exact words after";
  document.body.append(element);
  const text = element.firstChild as Text;
  const highlight = document.createRange();
  highlight.setStart(text, 7);
  highlight.setEnd(text, 18);
  const target = { kind: "live" as const, handle: "9.d3JpdGVy", blockKey: "writer:9", element, highlight };
  const mark = vi.fn();
  const navigate = vi.fn((...args: unknown[]) => { (args[2] as () => void)(); });
  const controller = createPassageArrivalController({
    resolve: () => ({ kind: "live", handle: target.handle, blockKey: target.blockKey, element }),
    navigate,
    marker: { mark, clear: vi.fn() },
  });

  expect(controller.arriveAt(target, "in-page-link")).toBe("live");
  expect(navigate).toHaveBeenCalledWith(target, "in-page-link", expect.any(Function));
  expect(mark).toHaveBeenCalledWith(highlight);
});

test("arrival source affects navigation but never the marker", () => {
  const element = document.createElement("p");
  const mark = vi.fn();
  const navigate = vi.fn((...args: unknown[]) => { (args[2] as () => void)(); });
  const controller = createPassageArrivalController({
    resolve: (handle) => ({ kind: "live", handle, blockKey: "writer:9", element }),
    navigate,
    marker: { mark, clear: vi.fn() },
  });

  controller.arrive("9.d3JpdGVy", "notification");
  controller.arrive("9.d3JpdGVy", "hash");
  controller.arrive("9.d3JpdGVy", "in-page-link");

  expect(navigate.mock.calls.map(([, source]) => source)).toEqual([
    "notification",
    "hash",
    "in-page-link",
  ]);
  expect(mark.mock.calls).toEqual([[element], [element], [element]]);
});

test("a superseded scroll cannot mark after a newer passage arrives", () => {
  const first = document.createElement("p");
  const second = document.createElement("p");
  const completions: Array<() => void> = [];
  const mark = vi.fn();
  const controller = createPassageArrivalController({
    resolve: (handle) => ({
      kind: "live",
      handle,
      blockKey: handle,
      element: handle === "first" ? first : second,
    }),
    navigate: (...args: unknown[]) => { completions.push(args[2] as () => void); },
    marker: { mark, clear: vi.fn() },
  });

  controller.arrive("first", "hash");
  controller.arrive("second", "hash");
  completions[0]!();
  expect(mark).not.toHaveBeenCalled();

  completions[1]!();
  expect(mark).toHaveBeenCalledOnce();
  expect(mark).toHaveBeenCalledWith(second);
});

test("history restoration navigates without replaying the arrival marker", () => {
  const first = document.createElement("p");
  const restored = document.createElement("p");
  const mark = vi.fn();
  const clear = vi.fn();
  const navigate = vi.fn((...args: unknown[]) => { (args[2] as () => void)(); });
  const controller = createPassageArrivalController({
    resolve: (handle) => ({
      kind: "live",
      handle,
      blockKey: handle === "first" ? "writer:1" : "writer:2",
      element: handle === "first" ? first : restored,
    }),
    navigate,
    marker: { mark, clear },
  });

  controller.arrive("first", "hash");
  expect(controller.restore("second")).toBe("live");

  expect(navigate).toHaveBeenLastCalledWith(
    { kind: "live", handle: "second", blockKey: "writer:2", element: restored },
    "history-restore",
    expect.any(Function),
  );
  expect(mark).toHaveBeenCalledTimes(1);
  expect(clear).toHaveBeenCalledTimes(1);
});

test("a transaction footprint clears only when it touches the marked block", () => {
  const element = document.createElement("p");
  const clear = vi.fn();
  const controller = createPassageArrivalController({
    resolve: (handle) => ({ kind: "live", handle, blockKey: "writer:9", element }),
    navigate: vi.fn(),
    marker: { mark: vi.fn(), clear },
  });

  controller.arrive("9.d3JpdGVy", "notification");
  expect(controller.clearIfAffected(["peer:2", "writer:8"])).toBe(false);
  expect(clear).not.toHaveBeenCalled();

  expect(controller.clearIfAffected(["peer:2", "writer:9"])).toBe(true);
  expect(clear).toHaveBeenCalledTimes(1);
  expect(controller.clearIfAffected(["writer:9"])).toBe(false);
  expect(clear).toHaveBeenCalledTimes(1);
});

test("deleting the marked block clears even when its footprint names the collapse neighbour", () => {
  const element = document.createElement("p");
  const clear = vi.fn();
  let deleted = false;
  const controller = createPassageArrivalController({
    resolve: (handle) => deleted
      ? { kind: "removed", handle, position: 4 }
      : { kind: "live", handle, blockKey: "writer:9", element },
    navigate: vi.fn(),
    marker: { mark: vi.fn(), clear },
  });

  controller.arrive("9.d3JpdGVy", "notification");
  deleted = true;

  expect(controller.clearIfAffected(["writer:1"])).toBe(true);
  expect(clear).toHaveBeenCalledTimes(1);
});

test("a removed passage clears the old mark and navigates to its collapse point", () => {
  const live = document.createElement("p");
  const clear = vi.fn();
  const navigate = vi.fn();
  const controller = createPassageArrivalController({
    resolve: (handle) => handle === "removed"
      ? { kind: "removed", handle, position: 17 }
      : { kind: "live", handle, blockKey: "writer:9", element: live },
    navigate,
    marker: { mark: vi.fn(), clear },
  });

  controller.arrive("live", "notification");
  expect(controller.arrive("removed", "hash")).toBe("removed");

  expect(clear).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenLastCalledWith(
    { kind: "removed", handle: "removed", position: 17 },
    "hash",
    expect.any(Function),
  );
});
