// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountDepartures } from "./departures.ts";

const scene = () => {
  const host = document.body.appendChild(document.createElement("div"));
  const departure = mountDepartures(host);
  const a = document.createElement("article");
  a.className = "zoom-turn";
  a.dataset["handle"] = "88.anVsaWFu";
  a.textContent = "original ink";
  departure.paint([a.dataset["handle"]], () => host.append(a));
  let finish!: () => void;
  const animation = { finished: new Promise<void>((done) => { finish = done; }), cancel: vi.fn() };
  Object.defineProperty(a, "getAnimations", { value: () => [animation] });
  return { host, departure, a, animation, finish };
};
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

test("undo cancels a departure and a late completion cannot remove the restored original", async () => {
  const { host, departure, a, animation, finish } = scene();
  departure.paint([], () => host.replaceChildren());
  expect(a.inert).toBe(true);
  departure.paint([a.dataset["handle"]!], () => host.replaceChildren(a));
  expect(a.hasAttribute("data-leaving")).toBe(false);
  expect(animation.cancel).toHaveBeenCalledOnce();
  finish();
  await new Promise<void>((done) => setTimeout(done, 0));
  expect(host.firstChild).toBe(a);
});

test("reset cancels queued work; navigation paints synchronously without retaining old history", async () => {
  const { host, departure, a, finish } = scene();
  const obsolete = vi.fn();
  departure.paint([], obsolete);
  departure.reset();
  departure.paint([], () => { host.textContent = "another page"; });
  finish();
  await new Promise<void>((done) => setTimeout(done, 0));
  expect(obsolete).not.toHaveBeenCalled();
  expect(host.textContent).toBe("another page");
  expect(a.hasAttribute("data-leaving")).toBe(false);
});

test("reduced motion paints the final reading immediately, without inert or departure residue", () => {
  const { host, departure, a } = scene();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  departure.paint([], () => { host.textContent = "This turn is gone."; });
  expect(host.textContent).toBe("This turn is gone.");
  expect(a.isConnected).toBe(false);
  expect(a.hasAttribute("data-leaving")).toBe(false);
});

test("a second departure queued during the first still gets its own original and completes", async () => {
  const { host, departure, a, finish } = scene();
  const b = document.createElement("article");
  b.className = "zoom-turn";
  b.dataset["handle"] = "89.anVsaWFu";
  host.append(b);
  let finishB!: () => void;
  Object.defineProperty(b, "getAnimations", { value: () => [{
    finished: new Promise<void>((done) => { finishB = done; }), cancel: () => {},
  }] });
  departure.paint([b.dataset["handle"]], () => host.replaceChildren(b));
  departure.paint([], () => host.replaceChildren());
  finish();
  await vi.waitFor(() => expect(b.dataset["leaving"]).toBe(""));
  expect(a.isConnected).toBe(false);
  expect(b.isConnected).toBe(true);
  finishB();
  await vi.waitFor(() => expect(host.childElementCount).toBe(0));
});

test("a send's scroll waits for the latest paint, and navigation cancels a queued scroll", async () => {
  const { host, departure, finish } = scene();
  departure.paint([], () => { host.textContent = "new reply"; });
  const scroll = vi.fn(() => expect(host.textContent).toBe("new reply"));
  departure.afterPaint(scroll);
  expect(scroll).not.toHaveBeenCalled();
  finish();
  await new Promise<void>((done) => setTimeout(done, 0));
  expect(scroll).toHaveBeenCalledOnce();

  const other = scene();
  other.departure.paint([], () => other.host.replaceChildren());
  const obsolete = vi.fn();
  other.departure.afterPaint(obsolete);
  other.departure.reset();
  other.finish();
  await new Promise<void>((done) => setTimeout(done, 0));
  expect(obsolete).not.toHaveBeenCalled();
});
