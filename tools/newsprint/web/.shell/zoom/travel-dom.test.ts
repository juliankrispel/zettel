// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountPassageTravel } from "./travel.ts";
import type { Level } from "./levels.ts";

const documentLevel: Level = { kind: "document" };
const conversation: Level = { kind: "conversation", handle: "1.YQ" };
const passage: Level = { kind: "passage", handle: "1.YQ" };

const scene = (reduced = false) => {
  document.body.innerHTML = '<div id="editor"><mark class="zthread-1.YQ">Passage</mark><p>Everything else.</p></div>'
    + '<div id="zoom-conversation"><mark class="zoom-convo-passage">Passage</mark><hr class="zoom-convo-rule"><div id="zoom-convo-body"></div></div>';
  const editorHost = document.querySelector<HTMLElement>("#editor")!;
  const arrivalHost = document.querySelector<HTMLElement>("#zoom-conversation")!;
  const header = arrivalHost.querySelector<HTMLElement>("mark")!;
  const box = { left: 100, top: 129, width: 400, height: 24 } as DOMRect;
  vi.spyOn(editorHost, "getBoundingClientRect").mockReturnValue({ ...box, height: 600 });
  vi.spyOn(editorHost.querySelector("mark")!, "getBoundingClientRect").mockReturnValue(box);
  vi.spyOn(header, "getBoundingClientRect").mockReturnValue({ ...box, top: 134 });
  const animation = Object.assign(new EventTarget(), { cancel: vi.fn() });
  header.animate = vi.fn(() => animation as unknown as Animation);
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  const travel = mountPassageTravel({ win: window, editorHost, arrivalHost, headerOf: () => header,
    duration: () => 240, easing: () => "linear" });
  const paint = (level: Level) => {
    editorHost.hidden = level.kind !== "document";
    arrivalHost.hidden = level.kind === "document";
  };
  return { travel, paint, editorHost, arrivalHost, header, animation };
};
const ended = (target: HTMLElement, animationName: string) => {
  target.dispatchEvent(Object.assign(new Event("animationend", { bubbles: true }), { animationName }));
};
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

test.each([conversation, passage])("five-pixel descent to $kind keeps the document for its fade and releases it at landing", (level) => {
  const s = scene();
  s.travel.render(documentLevel, s.paint);
  s.travel.render(level, s.paint);
  expect(s.editorHost.hasAttribute("data-falling")).toBe(true);
  expect(s.editorHost.style.getPropertyValue("--fall-top")).toBe("129px");
  expect(s.editorHost.inert).toBe(true);
  expect(s.editorHost.querySelector("mark")!.hasAttribute("data-lifted")).toBe(true);
  expect(s.arrivalHost.hasAttribute("data-zoom-arrival")).toBe(true);
  expect(s.header.animate).toHaveBeenCalledOnce();
  ended(s.editorHost, "zoom-document-away");
  expect(s.editorHost.hasAttribute("data-falling")).toBe(false);
  expect(s.editorHost.hidden).toBe(true);
  expect(s.editorHost.inert).toBeFalsy();
  expect(s.editorHost.querySelector("mark")!.hasAttribute("data-lifted")).toBe(false);
  expect(s.editorHost.style.getPropertyValue("--fall-top")).toBe("");
  ended(s.arrivalHost.querySelector<HTMLElement>("hr")!, "zoom-rule-draw");
  expect(s.arrivalHost.hasAttribute("data-zoom-arrival")).toBe(false);
});

test("fresh links stay still; interrupted descents and destroy leave no outgoing layer or delayed arrival", () => {
  const s = scene();
  s.travel.render(conversation, s.paint);
  expect(s.arrivalHost.hasAttribute("data-zoom-arrival")).toBe(false);
  expect(s.header.animate).not.toHaveBeenCalled();
  s.travel.render(documentLevel, s.paint);
  s.travel.render(conversation, s.paint);
  expect(s.editorHost.hasAttribute("data-falling")).toBe(true);
  s.travel.render(documentLevel, s.paint);
  expect(s.editorHost.hidden).toBe(false);
  expect(s.editorHost.hasAttribute("data-falling")).toBe(false);
  expect(s.arrivalHost.hasAttribute("data-zoom-arrival")).toBe(false);
  expect(s.animation.cancel).toHaveBeenCalled();
  s.travel.render(conversation, s.paint);
  s.travel.destroy();
  expect(s.editorHost.hasAttribute("data-falling")).toBe(false);
  expect(s.arrivalHost.hasAttribute("data-zoom-arrival")).toBe(false);
});

test("reduced motion paints the destination immediately without retaining the outgoing document", () => {
  const s = scene(true);
  s.travel.render(documentLevel, s.paint);
  s.travel.render(conversation, s.paint);
  expect(s.editorHost.hidden).toBe(true);
  expect(s.arrivalHost.hidden).toBe(false);
  expect(s.header.textContent).toBe("Passage");
  expect(s.editorHost.hasAttribute("data-falling")).toBe(false);
  expect(s.arrivalHost.hasAttribute("data-zoom-arrival")).toBe(false);
  expect(s.header.animate).not.toHaveBeenCalled();
});
