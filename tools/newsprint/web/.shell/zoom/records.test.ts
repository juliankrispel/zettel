// @vitest-environment jsdom
import { expect, test, vi } from "vitest";
import { mountRecordTravel } from "./records.ts";

const scene = (reduced = false) => {
  document.body.innerHTML = '<main id="zoom-page"><div id="editor"><p>Original ink</p></div></main>';
  for (const [key, value] of Object.entries({ travel: "240ms", tint: "90ms", drift: "24px", ease: "ease", "ease-travel": "ease-in-out" })) {
    document.documentElement.style.setProperty(`--${key}`, value);
  }
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  const animations: { finish(): void; cancel: ReturnType<typeof vi.fn>; frames: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
  const host = document.getElementById("zoom-page")!;
  const original = host.querySelector("p")!;
  host.firstElementChild!.animate = ((frames: Keyframe[], options: KeyframeAnimationOptions) => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const animation = { finish, cancel: vi.fn(finish), finished, frames, options };
    animations.push(animation);
    return animation as unknown as Animation;
  }) as typeof Element.prototype.animate;
  const travel = mountRecordTravel(host);
  return { host, original, travel, animations, status: document.getElementById("zoom-record-status")! };
};

test.each(["forward", "back"] as const)("%s departure holds original ink until travel finishes; arrival cleans up", async (direction) => {
  const s = scene();
  const sign = direction === "forward" ? 1 : -1;
  const departure = s.travel.leave("next", direction);
  expect(s.original.isConnected).toBe(true);
  expect(s.status.hidden).toBe(true);
  expect(s.animations[0]!.frames[1]!.translate).toBe(`${-sign * 24}px`);
  expect(s.animations[1]!.options.delay).toBe(150);
  for (const animation of s.animations) animation.finish();
  await departure;
  expect(s.status.hidden).toBe(false);
  expect(s.status.textContent).toBe("");
  expect(s.status.querySelector(".zoom-loading")?.getAttribute("aria-label")).toBe("Opening record next");
  expect(s.host.hasAttribute("data-record-pending")).toBe(true);
  expect(s.status.closest("[inert]")).toBeNull();
  s.travel.arrive();
  expect(s.host.hasAttribute("data-record-pending")).toBe(false);
  expect(s.host.inert).toBe(true);
  expect(s.animations[2]!.frames[0]!.translate).toBe(`${sign * 24}px`);
  s.travel.destroy();
  expect(s.animations.every((animation) => animation.cancel.mock.calls.length > 0)).toBe(true);
  vi.unstubAllGlobals();
});

test("reduced motion reaches the same pending, failure and mounted states, without leaving inert content", async () => {
  const s = scene(true);
  await s.travel.leave("next", "back");
  expect(s.host.hasAttribute("data-record-pending")).toBe(true);
  expect(s.status.hidden).toBe(false);
  expect(s.original.isConnected).toBe(true);
  s.travel.fail("answered 404");
  expect(s.status.textContent).toContain("answered 404");
  await s.travel.leave("retry", "forward");
  expect(s.status.textContent).toBe("");
  expect(s.status.querySelector(".zoom-loading")?.getAttribute("aria-label")).toBe("Opening record retry");
  s.travel.arrive();
  expect(s.host.hasAttribute("data-record-pending")).toBe(false);
  expect(s.host.hasAttribute("aria-busy")).toBe(false);
  expect(s.host.inert).not.toBe(true);
  expect(s.original.isConnected).toBe(true);
  expect(s.status.hidden).toBe(true);
  expect(s.animations).toHaveLength(0);
  s.travel.destroy();
  vi.unstubAllGlobals();
});

test("superseding a departure or destroying in flight releases every wait without a stale pending state", async () => {
  const s = scene();
  const first = s.travel.leave("first", "forward");
  const second = s.travel.leave("second", "back");
  await first;
  expect(s.status.hidden).toBe(true);
  expect(s.status.textContent).toBe("");
  expect(s.status.querySelector(".zoom-loading")?.getAttribute("aria-label")).toBe("Opening record second");
  s.travel.destroy();
  await second;
  expect(s.host.hasAttribute("data-record-pending")).toBe(false);
  expect(s.status.isConnected).toBe(false);
  expect(s.host.inert).not.toBe(true);
  vi.unstubAllGlobals();
});
