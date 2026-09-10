// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountPassageTravel } from "./travel.ts";
import type { Level } from "./levels.ts";

const documentLevel: Level = { kind: "document" };
const conversation: Level = { kind: "conversation", handle: "1.YQ" };
const passage: Level = { kind: "passage", handle: "1.YQ" };

const scene = (reduced = false, suspended = () => false) => {
  // THE MARK LIVES IN A PARAGRAPH, WITH A HEADING DIRECTLY ABOVE IT -- which is the real shape, and
  // the one the 0.102.0 crop is about. The previous fixture put the mark straight inside #editor
  // with no block around it, so a rule that bounds context by the passage's own block had nothing
  // to find. The heading is here to prove the context band cannot reach across into it.
  document.body.innerHTML = '<div id="editor"><h2 id="heading">Overview</h2>'
    + '<p id="block">Before <mark class="zthread-1.YQ">Passage</mark> after, on three lines.</p>'
    + '<p>Everything else.</p></div>'
    + '<div id="zoom-conversation"><div class="zoom-convo-head"></div><hr class="zoom-convo-rule"></div>';
  const editorHost = document.querySelector<HTMLElement>("#editor")!;
  editorHost.style.setProperty("--aperture-scale", "1.1");
  editorHost.style.lineHeight = "24px";
  const arrivalHost = document.querySelector<HTMLElement>("#zoom-conversation")!;
  const header = arrivalHost.querySelector<HTMLElement>(".zoom-convo-head")!;
  vi.spyOn(editorHost, "getBoundingClientRect").mockReturnValue({ left: 100, top: 80, width: 600, height: 900 } as DOMRect);
  vi.spyOn(editorHost.querySelector("mark")!, "getBoundingClientRect").mockReturnValue({ left: 140, top: 300, width: 400, height: 24 } as DOMRect);
  // The paragraph: the editor's full 600px column, three 24px lines, the passage on the middle one.
  vi.spyOn(editorHost.querySelector("#block")!, "getBoundingClientRect").mockReturnValue({ left: 100, top: 276, width: 600, height: 72 } as DOMRect);
  // The heading sits immediately above the paragraph -- one line-height is all it would take to leak.
  vi.spyOn(editorHost.querySelector("#heading")!, "getBoundingClientRect").mockReturnValue({ left: 100, top: 228, width: 600, height: 48 } as DOMRect);
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue({ left: 156, top: 134, width: 600, height: 27 } as DOMRect);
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
    duration: () => 240, easing: () => "linear", suspended });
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
  // The paragraph's full column (0 either side), one line above and below the passage, and at
  // scale 1 -- a full-width crop is never magnified past the document, and never shrunk below it.
  expect(s.editorHost.style.clipPath).toBe("inset(196px 0px 632px 0px)");
  expect(s.editorHost.style.transform).toBe("translate(0px, -142px) scale(1)");
  expect(s.header.style.height, "a 72px crop at scale 1 (the old 79.2 was 72 x 1.1)").toBe("72px");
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
  // THE LANDED BOX AT SCALE 1. This mock was 660 x 990 -- the old 1.1 scale baked into the numbers
  // (600 x 1.1, 900 x 1.1) -- which under the new rule describes a frame the page can no longer
  // produce. A full-column crop lands at scale 1, with no sideways offset.
  vi.mocked(s.editorHost.getBoundingClientRect).mockReturnValue({ left: 100, top: -108, width: 600, height: 900 } as DOMRect);
  s.travel.render(documentLevel, s.paint);
  expect(s.editorHost.hidden).toBe(false);
  // The router restores scroll immediately after render; measure that destination on the next frame.
  vi.mocked(s.editorHost.getBoundingClientRect).mockReturnValue({ left: 100, top: -400, width: 600, height: 900 } as DOMRect);
  vi.mocked(s.editorHost.querySelector("mark")!.getBoundingClientRect).mockReturnValue({ left: 140, top: -180, width: 400, height: 24 } as DOMRect);
  s.frame();
  expect(s.editorHost.animate).toHaveBeenLastCalledWith([
    { clipPath: "inset(196px 0px 632px 0px)", "--aperture-focus": "1", transform: "translate(0px, 292px) scale(1)" },
    { clipPath: "inset(0px 0px 0px 0px)", transform: "none", "--aperture-focus": "0" },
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
  vi.mocked(s.header.getBoundingClientRect).mockReturnValue({ left: 156, top: 65, width: 600, height: 27 } as DOMRect);
  window.dispatchEvent(new Event("scroll"));
  // -211: the slot sits 15px above the box here, and the crop starts 196px down at scale 1. The
  // old -230.6 was the same arithmetic at scale 1.1 (-15 - 196 x 1.1).
  expect(s.editorHost.style.transform).toContain("-211");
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
  // AN EDIT MOVES THE PARAGRAPH TOO. The first version of this test moved only the mark's mocked
  // rect, which under a block-bounded crop clamped the band to a paragraph that had not grown -- a
  // 22px window that did not even contain the passage. In the page a live edit reflows the whole
  // block; the mock has to say so, or the test measures its own staleness.
  vi.mocked(s.editorHost.querySelector("#block")!.getBoundingClientRect)
    .mockReturnValue({ left: 100, top: 276, width: 600, height: 144 } as DOMRect);
  s.travel.refresh();
  // Remeasured: the passage now spans two lines from 270, so one line above is 246 and the band's
  // foot is the paragraph's own foot at 340 (the unclamped 342 would overrun it).
  expect(s.editorHost.style.clipPath).toBe("inset(246px 0px 560px 0px)");
  expect(Number.parseFloat(s.header.style.height)).toBeCloseTo(94);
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
    { clipPath: "inset(0px 0px 0px 0px)", transform: "translate(0px, -32px)", "--aperture-focus": "0" },
    { clipPath: s.editorHost.style.clipPath, transform: s.editorHost.style.transform, "--aperture-focus": "1" },
  ]);
  s.travel.destroy();
});

// The frame owns context; the mark stays the subject, including every overlapping fragment.
test("the context is whole lines of the passage's own paragraph, and never reaches the heading above it", () => {
  const s = scene();
  // THE PASSAGE ON ITS PARAGRAPH'S FIRST LINE, with the heading immediately above. This placement
  // is what makes the clamp testable: on the paragraph's second line, "one line above" lands
  // exactly on the paragraph's top, the clamp never bites, and a crop that ignored block
  // boundaries entirely would pass. Here the unclamped band would start at 172 -- 24px into the
  // heading, which is the "half of Overview in the frame" the owner saw on a real record.
  vi.mocked(s.editorHost.querySelector("mark")!.getBoundingClientRect)
    .mockReturnValue({ left: 140, top: 276, width: 400, height: 24 } as DOMRect);
  s.travel.render(documentLevel, s.paint);
  s.travel.render(conversation, s.paint);
  s.frame();
  const [top, right, bottom, left] = s.editorHost.style.clipPath.match(/[\d.]+/g)!.map(Number);
  expect(top, "clamped to the paragraph's top, not a line into the heading").toBe(196);
  expect(bottom, "one line below the passage").toBe(900 - (196 + 48));
  // WHOLE LINES. The first crop was the passage's width plus 32px, so a short phrase got a window
  // about 225px wide and every context line was sliced mid-word at both edges.
  expect(left, "from the paragraph's own left edge").toBe(0);
  expect(right, "to the paragraph's own right edge").toBe(0);
  expect(s.editorHost.querySelector("mark")!.hasAttribute("data-aperture-subject")).toBe(true);
  expect(s.editorHost.style.getPropertyValue("--aperture-focus")).toBe("1");
  const keys = vi.mocked(s.editorHost.animate).mock.calls[0]![0] as Keyframe[];
  expect(keys[0]!["--aperture-focus"]).toBe("0");
  expect(keys[1]!["--aperture-focus"]).toBe("1");
  s.travel.destroy();
  expect(s.editorHost.querySelector("[data-aperture-subject]")).toBeNull();
});

test.each([false, true])("the original turn travels into its branch and back after scroll restore (reduced=%s)", (reduced) => {
  const s = scene(reduced);
  const turn = s.arrivalHost.appendChild(document.createElement("article"));
  turn.className = "zoom-turn";
  turn.dataset["handle"] = "88.anVsaWFu";
  turn.textContent = "The shared turn";
  let top = 420;
  vi.spyOn(turn, "getBoundingClientRect").mockImplementation(() => ({ left: 156, top, width: 488, height: 90 }) as DOMRect);
  const animation = Object.assign(new EventTarget(), { cancel: vi.fn() }) as unknown as Animation;
  turn.animate = vi.fn(() => animation);
  const branch: Level = { kind: "turn", handle: "88.anVsaWFu" };
  const paint = (level: Level) => {
    s.editorHost.hidden = level.kind !== "document";
    s.arrivalHost.hidden = false;
    turn.toggleAttribute("data-head", level.kind === "turn");
    top = level.kind === "turn" ? 100 : 420;
  };
  s.travel.render(conversation, paint);
  s.frame();
  s.travel.render(branch, paint);
  top = 80; // the router resets/restores scroll after paint
  s.frame();
  expect(s.arrivalHost.querySelector(".zoom-turn")).toBe(turn);
  if (reduced) expect(turn.animate).not.toHaveBeenCalled();
  else {
    expect(turn.animate).toHaveBeenLastCalledWith([
      { transform: "translate(0px, 340px)" }, { transform: "none" },
    ], { duration: 240, easing: "linear" });
    expect(turn.hasAttribute("data-branch-subject")).toBe(true);
    animation.dispatchEvent(new Event("finish"));
  }
  s.travel.render(conversation, paint);
  top = 300;
  s.frame();
  if (!reduced) expect(turn.animate).toHaveBeenLastCalledWith([
    { transform: "translate(0px, -220px)" }, { transform: "none" },
  ], { duration: 200, easing: "linear" });
  // A new descent cancelled before its measurement must never animate a later page.
  const count = vi.mocked(turn.animate).mock.calls.length;
  s.travel.render(branch, paint);
  s.travel.destroy();
  s.frame();
  expect(vi.mocked(turn.animate).mock.calls).toHaveLength(count);
  expect(turn.style.transform).toBe("");
  expect(turn.hasAttribute("data-branch-subject")).toBe(false);
});

// RENAMED FROM "a wide context band fits the slot". It no longer does, and deliberately: fitting a
// full-column crop into the narrower slot meant scaling the text DOWN (to 0.83 on the real record),
// so zooming in made the words smaller. The cap is now the document's own column.
test("text is never shrunk to fit a narrow slot, and every live fragment retains subject ink", () => {
  const s = scene(true);
  const second = s.editorHost.appendChild(document.createElement("span"));
  second.className = "zthread-1.YQ";
  second.textContent = "The passage continues here";
  vi.spyOn(second, "getBoundingClientRect").mockReturnValue({ left: 100, top: 324, width: 500, height: 24 } as DOMRect);
  vi.mocked(s.header.getBoundingClientRect).mockReturnValue({ left: 156, top: 134, width: 300, height: 27 } as DOMRect);
  s.travel.render(passage, s.paint);
  s.frame();
  expect(s.editorHost.style.clipPath).toBe("inset(196px 0px 632px 0px)");
  const scale = Number(s.editorHost.style.transform.match(/scale\(([^)]+)\)/)![1]);
  // The slot here is only 300px wide and the crop 600px. The old rule answered 0.5.
  expect(scale, "never below the document's own size").toBeGreaterThanOrEqual(1);
  expect(s.editorHost.querySelectorAll("[data-aperture-subject]")).toHaveLength(2);
  second.className = ""; // a live re-decoration no longer makes it part of this passage
  s.travel.refresh();
  expect(second.hasAttribute("data-aperture-subject")).toBe(false);
  s.travel.destroy();
});


test("record drift cannot be baked into the aperture's fixed coordinates by a refresh", () => {
  let suspended = false;
  const s = scene(false, () => suspended);
  s.travel.render(conversation, s.paint);
  s.frame();
  const left = s.editorHost.style.getPropertyValue("--aperture-left");
  suspended = true;
  vi.mocked(s.editorHost.getBoundingClientRect).mockReturnValue({ left: 124, top: 80, width: 600, height: 900 } as DOMRect);
  s.travel.refresh();
  expect(s.editorHost.style.getPropertyValue("--aperture-left")).toBe(left);
  suspended = false;
  s.travel.refresh();
  expect(s.editorHost.style.getPropertyValue("--aperture-left")).toBe("124px");
  s.travel.destroy();
});
