// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountPassageTravel } from "./travel.ts";
import type { Level } from "./levels.ts";

const documentLevel: Level = { kind: "document" };
const conversation: Level = { kind: "conversation", handle: "1.YQ" };
const passage: Level = { kind: "passage", handle: "1.YQ" };

const scene = (reduced = false) => {
  document.body.innerHTML = '<div id="editor"><mark class="zthread-1.YQ">Passage</mark><p>Everything else.</p></div>'
    + '<div id="zoom-conversation"><div class="zoom-convo-head"></div><hr class="zoom-convo-rule"></div>';
  const editorHost = document.querySelector<HTMLElement>("#editor")!;
  editorHost.style.setProperty("--aperture-scale", "1.1");
  const arrivalHost = document.querySelector<HTMLElement>("#zoom-conversation")!;
  const header = arrivalHost.querySelector<HTMLElement>(".zoom-convo-head")!;
  vi.spyOn(editorHost, "getBoundingClientRect").mockReturnValue({ left: 100, top: 80, width: 600, height: 900 } as DOMRect);
  vi.spyOn(editorHost.querySelector("mark")!, "getBoundingClientRect").mockReturnValue({ left: 140, top: 300, width: 400, height: 24 } as DOMRect);
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue({ left: 156, top: 134, width: 488, height: 27 } as DOMRect);
  const animations: (Animation & { cancel: ReturnType<typeof vi.fn> })[] = [];
  editorHost.animate = vi.fn(() => {
    const animation = Object.assign(new EventTarget(), { cancel: vi.fn() }) as unknown as typeof animations[number];
    animations.push(animation);
    return animation;
  });
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  let pending: FrameRequestCallback | undefined;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((fn) => { pending = fn; return 1; });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => { pending = undefined; });
  const frame = () => { const fn = pending; pending = undefined; fn?.(0); };
  const travel = mountPassageTravel({ win: window, editorHost, arrivalHost, headerOf: () => arrivalHost.hidden ? null : header,
    duration: () => 240, easing: () => "linear" });
  const paint = (level: Level) => {
    editorHost.hidden = level.kind !== "document";
    arrivalHost.hidden = level.kind === "document" || level.kind === "turn";
  };
  return { travel, paint, editorHost, arrivalHost, header, animations, frame };
};
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

test.each([conversation, passage])("$kind keeps the original document and mark rendered, clipped and inert after landing", (level) => {
  const s = scene();
  const mark = s.editorHost.firstChild;
  s.travel.render(documentLevel, s.paint);
  s.travel.render(level, s.paint);
  s.frame();
  expect(s.editorHost.hidden).toBe(false);
  expect(s.editorHost.inert).toBe(true);
  expect(s.editorHost.firstChild).toBe(mark);
  expect(s.editorHost.querySelector("[data-lifted]")).toBeNull();
  expect(s.header.textContent).toBe("");
  expect(s.editorHost.style.clipPath).toBe("inset(220px 160px 656px 40px)");
  expect(s.editorHost.style.transform).toBe("translate(12px, -188.00000000000003px) scale(1.1)");
  expect(s.header.style.height).toBe("26.400000000000002px");
  expect(s.editorHost.animate).toHaveBeenCalledOnce();
  s.animations[0]!.dispatchEvent(new Event("finish"));
  expect(s.editorHost.hidden).toBe(false);
  expect(s.editorHost.inert).toBe(true);
  expect(s.editorHost.style.clipPath).not.toBe("");
  s.travel.destroy();
});

test("reduced motion and a fresh link reach exactly the same aperture without a flight", () => {
  const moving = scene();
  moving.travel.render(documentLevel, moving.paint);
  moving.travel.render(conversation, moving.paint);
  moving.frame();
  const end = [moving.editorHost.style.clipPath, moving.editorHost.style.transform, moving.header.style.height];
  moving.travel.destroy();
  for (const direct of [false, true]) {
    const s = scene(true);
    if (!direct) s.travel.render(documentLevel, s.paint);
    s.travel.render(conversation, s.paint);
    s.frame();
    expect([s.editorHost.style.clipPath, s.editorHost.style.transform, s.header.style.height]).toEqual(end);
    expect(s.editorHost.hidden).toBe(false);
    expect(s.editorHost.inert).toBe(true);
    expect(s.editorHost.animate).not.toHaveBeenCalled();
    s.travel.destroy();
  }
});

test("the climb opens the same document in 200ms, after synchronous paint and scroll restoration", () => {
  const s = scene();
  s.travel.render(conversation, s.paint);
  s.frame();
  vi.mocked(s.editorHost.getBoundingClientRect).mockReturnValue({ left: 112, top: -108, width: 660, height: 990 } as DOMRect);
  s.travel.render(documentLevel, s.paint);
  expect(s.editorHost.hidden).toBe(false);
  // The router restores scroll immediately after render; measure that destination on the next frame.
  vi.mocked(s.editorHost.getBoundingClientRect).mockReturnValue({ left: 100, top: -400, width: 600, height: 900 } as DOMRect);
  vi.mocked(s.editorHost.querySelector("mark")!.getBoundingClientRect).mockReturnValue({ left: 140, top: -180, width: 400, height: 24 } as DOMRect);
  s.frame();
  expect(s.editorHost.animate).toHaveBeenLastCalledWith([
    { clipPath: "inset(220px 160px 656px 40px)", transform: "translate(12px, 292px) scale(1.1)" },
    { clipPath: "inset(0px 0px 0px 0px)", transform: "none" },
  ], { duration: 200, easing: "linear" });
  s.animations.at(-1)!.dispatchEvent(new Event("finish"));
  expect(s.editorHost.style.clipPath).toBe("");
  expect(s.editorHost.style.transform).toBe("");
  expect(s.editorHost.inert).toBeFalsy();
  s.travel.destroy();
});

test("scroll follows the sticky slot; refresh, branches and destroy release the aperture safely", () => {
  const s = scene();
  s.travel.render(conversation, s.paint);
  s.frame();
  vi.mocked(s.header.getBoundingClientRect).mockReturnValue({ left: 156, top: 65, width: 488, height: 27 } as DOMRect);
  window.dispatchEvent(new Event("scroll"));
  expect(s.editorHost.style.transform).toContain("-257");
  s.travel.render(passage, s.paint);
  s.frame();
  expect(s.editorHost.hidden).toBe(false);
  expect(s.editorHost.animate).not.toHaveBeenCalled();
  s.travel.render({ kind: "turn", handle: "r1" }, s.paint);
  s.frame();
  expect(s.editorHost.hidden).toBe(true);
  expect(s.editorHost.style.clipPath).toBe("");
  s.travel.render(conversation, s.paint);
  s.travel.destroy();
  s.frame();
  expect(s.editorHost.style.clipPath).toBe("");
  expect(s.editorHost.inert).toBeFalsy();
});

test("destroy cancels a queued descent before it can animate a later page", () => {
  const s = scene();
  s.travel.render(documentLevel, s.paint);
  s.travel.render(conversation, s.paint);
  s.travel.destroy();
  s.frame();
  expect(s.editorHost.animate).not.toHaveBeenCalled();
  expect(s.editorHost.style.clipPath).toBe("");
});

test("a vanished passage releases its window on refresh; a live edit remeasures its crop", () => {
  const s = scene();
  s.travel.render(conversation, s.paint);
  s.frame();
  const mark = s.editorHost.querySelector("mark")!;
  vi.mocked(mark.getBoundingClientRect).mockReturnValue({ left: 140, top: 350, width: 400, height: 48 } as DOMRect);
  s.travel.refresh();
  expect(s.editorHost.style.clipPath).toBe("inset(270px 160px 582px 40px)");
  expect(Number.parseFloat(s.header.style.height)).toBeCloseTo(52.8);
  mark.remove();
  s.travel.refresh();
  expect(s.editorHost.hidden).toBe(true);
  expect(s.editorHost.inert).toBeFalsy();
  expect(s.editorHost.style.clipPath).toBe("");
  expect(s.header.style.height).toBe("0px");
  s.travel.destroy();
});

test("fixing the editor cannot jump a first block's collapsed margin on the opening frame", () => {
  const s = scene();
  vi.mocked(s.editorHost.querySelector("mark")!.getBoundingClientRect).mockImplementation(() => ({
    left: 140, top: s.editorHost.hasAttribute("data-aperture") ? 332 : 300, width: 400, height: 24,
  } as DOMRect));
  s.travel.render(documentLevel, s.paint);
  s.travel.render(conversation, s.paint);
  s.frame();
  expect(vi.mocked(s.editorHost.animate).mock.calls[0]![0]).toEqual([
    { clipPath: "inset(0px 0px 0px 0px)", transform: "translate(0px, -32px)" },
    { clipPath: s.editorHost.style.clipPath, transform: s.editorHost.style.transform },
  ]);
  s.travel.destroy();
});
