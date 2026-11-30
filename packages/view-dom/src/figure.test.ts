// @vitest-environment jsdom
import { test, expect, beforeEach, afterEach } from "vitest";
import {
  doc, marker, text, island, pid, materialize, positionCount, docAtPath, applyOp, spliceAt,
  apply, tx, setIslandAttr, type Doc, type Skip,
} from "@zettel/model";
import { testSchema } from "@zettel/test-islands";
import { project } from "@zettel/projection";
import { render } from "./render.js";
import { reconcile } from "./reconcile.js";
import { mount, type MountHandle } from "./mount.js";
import { figureIsland, figureView } from "@zettel/island-figure";

// `figure` is a SECOND island type — a structurally-different 2-slot shape (read-only
// `media` + editable `caption`, NO structural ops) that works end-to-end through the
// UNCHANGED mount/createBinding machinery. It registers nothing: core reads it like any
// island type, and its view is an object passed in `views`.

const views = { figure: figureView };

const FIG = pid("f", 0);

// A figure whose media slot holds "IMG" and caption slot holds "CAP".
const mediaDoc = () => doc(marker(pid("mm", 0), "paragraph"), text(pid("mx", 0), "IMG"));
const captionDoc = () => doc(marker(pid("cm", 0), "paragraph"), text(pid("cx", 0), "CAP"));
const figureDoc = () => doc(marker(pid("p", 0), "paragraph"), figureIsland(FIG, mediaDoc(), captionDoc()));
const uploadedFigureDoc = () => doc(
  marker(pid("p", 0), "paragraph"),
  island(FIG, "figure", { asset: `assets/${"a".repeat(64)}.png`, alt: "Architecture map" }, {}),
);

const FIG_ZID = `${FIG.peer}:${FIG.counter}`; // "f:0"

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

// GATE 1 — RENDER
test("a figure renders <figure ce=false> with .fig-media (ce=false, media text) + <figcaption ce=true data-z-slot> (caption text)", () => {
  const d = figureDoc();
  const { root: out } = render(d, project(d), { views });

  const fig = out.querySelector("figure")!;
  expect(fig).toBeTruthy();
  expect(fig.getAttribute("contenteditable")).toBe("false");
  expect(fig.getAttribute("data-z-island")).toBe(FIG_ZID);

  const media = fig.querySelector<HTMLElement>(".fig-media")!;
  expect(media).toBeTruthy();
  expect(media.getAttribute("contenteditable")).toBe("false");
  expect(media.textContent).toContain("IMG");

  const cap = fig.querySelector<HTMLElement>("figcaption")!;
  expect(cap).toBeTruthy();
  expect(cap.getAttribute("contenteditable")).toBe("true");
  expect(cap.getAttribute("data-z-slot")).toBe(`${FIG_ZID}|caption`);
  expect(cap.tabIndex).toBe(0);
  expect(cap.getAttribute("aria-label")).toBe("Figure caption");
  expect(cap.getAttribute("aria-placeholder")).toBe("Add caption");
  expect(cap.textContent).toContain("CAP");
});

test("a content-addressed figure renders its record asset as an image", () => {
  const asset = `assets/${"a".repeat(64)}.png`;
  const stored = { ...figureIsland(FIG, mediaDoc(), captionDoc()), props: { asset, alt: "Architecture map" } };
  const d = doc(marker(pid("p", 0), "paragraph"), stored);
  const { root: out } = render(d, project(d), { views });
  const image = out.querySelector<HTMLImageElement>(".fig-media img")!;
  expect(image).toBeTruthy();
  expect(image.getAttribute("src")).toBe(asset);
  expect(image.alt).toBe("Architecture map");
  expect(image.loading).toBe("lazy");
});

test("an uploaded figure with no persisted caption slot exposes an empty editable caption", () => {
  handle = mount(root, uploadedFigureDoc(), { views });
  let cap = root.querySelector<HTMLElement>(`figcaption[data-z-slot="${FIG_ZID}|caption"]`)!;
  cap.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  cap = root.querySelector<HTMLElement>(`figcaption[data-z-slot="${FIG_ZID}|caption"]`)!;
  const paragraph = cap.querySelector("p")!;

  const range = document.createRange();
  range.setStart(paragraph, 0);
  range.collapse(true);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  cap.dispatchEvent(new InputEvent("beforeinput", {
    inputType: "insertText",
    data: "A useful caption",
    cancelable: true,
    bubbles: true,
  }));

  expect(materialize(docAtPath(handle.getDoc(), [{ islandId: FIG, slotId: "caption" }]))).toContain("A useful caption");
  expect(root.querySelector("figcaption")?.textContent).toContain("A useful caption");
  expect(handle.escapes()).toBe(0);
});

test("a figure whose caption is not stored: empty region without a mount; one empty block under a mount; typing creates the caption", () => {
  const d = uploadedFigureDoc();
  const { root: out } = render(d, project(d), { views });
  const inert = out.querySelector<HTMLElement>("figcaption")!;
  expect(inert.getAttribute("data-z-slot")).toBe(`${FIG_ZID}|caption`);
  expect(inert.childNodes).toHaveLength(0);

  handle = mount(root, d, { views });
  let cap = root.querySelector<HTMLElement>("figcaption")!;
  expect(cap.children).toHaveLength(1);
  expect(cap.children[0]!.tagName).toBe("P");
  expect(cap.textContent).toBe("");

  cap.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
  cap = root.querySelector<HTMLElement>("figcaption")!;
  const range = document.createRange();
  range.setStart(cap.querySelector("p")!, 0);
  range.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  cap.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "hello", cancelable: true, bubbles: true }));
  expect(materialize(docAtPath(handle.getDoc(), [{ islandId: FIG, slotId: "caption" }]))).toContain("hello");
});

test("the first pointerdown on an unpersisted caption keeps focus in the materialised caption", () => {
  const previous = document.createElement("button");
  document.body.append(previous);
  previous.focus();
  handle = mount(root, uploadedFigureDoc(), { views });

  const cap = root.querySelector<HTMLElement>(`figcaption[data-z-slot="${FIG_ZID}|caption"]`)!;
  const pointerdown = new MouseEvent("pointerdown", { button: 0, bubbles: true, cancelable: true });
  cap.dispatchEvent(pointerdown);

  const liveCap = root.querySelector<HTMLElement>(`figcaption[data-z-slot="${FIG_ZID}|caption"]`)!;
  const selection = window.getSelection()!;
  const anchor = selection.anchorNode;
  expect(pointerdown.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(liveCap);
  expect(anchor === liveCap || (anchor !== null && liveCap.contains(anchor))).toBe(true);

  previous.remove();
});

test("focusing a never-written caption is not an undo step", () => {
  handle = mount(root, uploadedFigureDoc(), { views });
  root.querySelector<HTMLElement>("figcaption")!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  const seeded = handle.getDoc();
  expect(() => handle!.undo()).not.toThrow();
  expect(handle.getDoc()).toBe(seeded);
  const cap = root.querySelector<HTMLElement>("figcaption")!;
  cap.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "hello", cancelable: true, bubbles: true }));
  expect(materialize(docAtPath(handle.getDoc(), [{ islandId: FIG, slotId: "caption" }]))).toBe(" hello");
  expect(cap.textContent).toBe("hello");
});

test.each(["Backspace", "Delete"])("clicking uploaded figure media selects it visibly and %s removes it", (key) => {
  handle = mount(root, uploadedFigureDoc(), { views });
  const figure = root.querySelector<HTMLElement>("figure")!;
  root.querySelector<HTMLElement>(".fig-media")!.click();

  expect(handle.selectionOffsets()).toEqual({ from: 1, to: 2 });
  expect(document.activeElement).toBe(figure);
  expect(figure.tabIndex).toBe(0);
  figure.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true }));

  expect(root.querySelector("figure")).toBeNull();
  expect(positionCount(handle.getDoc())).toBe(1);
  expect(handle.escapes()).toBe(0);
});

test("pointerdown owns the figure selection and Cmd+Down places a caret after a final figure", () => {
  handle = mount(root, uploadedFigureDoc(), { views });
  const figure = root.querySelector<HTMLElement>("figure")!;
  const media = root.querySelector<HTMLElement>(".fig-media")!;
  const pointerdown = new MouseEvent("pointerdown", { button: 0, cancelable: true, bubbles: true });

  media.dispatchEvent(pointerdown);
  expect(pointerdown.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(figure);
  expect(handle.selectionOffsets()).toEqual({ from: 1, to: 2 });

  figure.dispatchEvent(new KeyboardEvent("keydown", {
    key: "ArrowDown",
    metaKey: true,
    cancelable: true,
    bubbles: true,
  }));

  expect(handle.selectionOffsets()).toEqual({ from: 2, to: 2 });
  const selection = window.getSelection()!;
  const range = selection.getRangeAt(0);
  expect(range.startContainer).toBe(root.querySelector("p"));
  expect(range.startOffset).toBe(1);
});

test("a non-registered island type still renders the ￼ placeholder (no <figure>)", () => {
  const d = doc(marker(pid("p", 0), "paragraph"), island(pid("z", 0), "mystery", {}, {}));
  const { root: out } = render(d, project(d));
  expect(out.querySelector("figure")).toBeNull();
  expect(out.textContent).toContain("￼");
});

// GATE 2 — CAPTION EDIT → PATH OP (through the region the figure view declares with ctx.slot)
test("a beforeinput insertText in the <figcaption> lifts a path-scoped splice onto the caption slot; media unchanged; top-level offset space unchanged; escapes()===0", () => {
  handle = mount(root, figureDoc(), { views });
  const cap = root.querySelector<HTMLElement>(`figcaption[data-z-slot="${FIG_ZID}|caption"]`)!;
  expect(cap).toBeTruthy();
  expect(cap.textContent).toBe("CAP");

  const topBefore = positionCount(handle.getDoc());
  const mediaBefore = materialize(docAtPath(handle.getDoc(), [{ islandId: FIG, slotId: "media" }]));

  // caret after "CAP" in the caption's <p> text node
  const p = cap.querySelector("p")!;
  const tn = p.firstChild as Text;
  const range = document.createRange();
  range.setStart(tn, tn.data.length);
  range.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  cap.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "X", cancelable: true, bubbles: true }));

  // (a) a path-scoped splice reached the caption slot
  const capSlot = docAtPath(handle.getDoc(), [{ islandId: FIG, slotId: "caption" }]);
  expect(materialize(capSlot)).toContain("CAPX");

  // (b) the media slot doc is UNCHANGED
  expect(materialize(docAtPath(handle.getDoc(), [{ islandId: FIG, slotId: "media" }]))).toBe(mediaBefore);

  // (c) the top-level offset space still counts the figure as one position
  expect(positionCount(handle.getDoc())).toBe(topBefore);

  // (d) no browser mutation slipped past preventDefault
  expect(handle.escapes()).toBe(0);
});

// GATE 3 — the figure has no model facet: an op:island addressed to it skips, and nothing throws.
test("an op:island addressed to the figure skips as unregistered-island-type and changes nothing", () => {
  const d = figureDoc();
  const skips: Skip[] = [];
  let d2: Doc | undefined;
  expect(() => { d2 = applyOp(d, { op: "island", islandId: FIG, change: { kind: "anything" } }, (s) => skips.push(s)); }).not.toThrow();
  expect(skips.map((s) => s.code)).toEqual(["unregistered-island-type"]);
  expect(d2).toBe(d);
});

const widthOf = (d: Doc): string => {
  const { root: out } = render(d, project(d, undefined, { schema: testSchema }), { views });
  return out.querySelector("img")!.style.width;
};

test("a width mark of 240 draws the image 240px wide; with no mark it has no inline width", () => {
  const d = uploadedFigureDoc();
  expect(widthOf(d)).toBe("");
  expect(widthOf(apply(d, tx({ peer: "a", origin: "test" }, setIslandAttr(FIG, "width", 240, pid("a", 1)))))).toBe("240px");
});

test.each([20000, 1.5])("a width mark of %s is a number the reader keeps and the view refuses to draw", (width) => {
  const d = apply(uploadedFigureDoc(), tx({ peer: "a", origin: "test" }, setIslandAttr(FIG, "width", width, pid("a", 1))));
  expect(widthOf(d)).toBe("");
});

test("a width mark of Infinity renders and reconciles without throwing, and the image has no inline width", () => {
  const before = uploadedFigureDoc();
  const wide = apply(before, tx({ peer: "a", origin: "test" }, setIslandAttr(FIG, "width", Infinity, pid("a", 1))));
  const { root: out } = render(before, project(before, undefined, { schema: testSchema }), { views });
  expect(() => reconcile(out, project(wide, undefined, { schema: testSchema }), undefined, undefined, { views })).not.toThrow();
  expect(out.querySelector("img")!.style.width).toBe("");
  expect(widthOf(wide)).toBe("");
});

// GATE 4 — MEDIA IS VIEW POLICY (review #3): the model ACCEPTS a media edit; only the
// view declines to bind it (media stays ce=false).
test("a programmatic splice into the media slot is accepted by the model; re-render shows the new media, still contenteditable=false", () => {
  const d = figureDoc();
  const media = docAtPath(d, [{ islandId: FIG, slotId: "media" }]);
  const op = spliceAt(media, positionCount(media), 0, [text(pid("newm", 0), "ZZ")], undefined, [{ islandId: FIG, slotId: "media" }]);
  const d2 = applyOp(d, op);

  // the model accepted the media edit
  expect(materialize(docAtPath(d2, [{ islandId: FIG, slotId: "media" }]))).toContain("ZZ");

  // re-project + re-render: media shows the NEW content AND is still un-editable
  const { root: out } = render(d2, project(d2), { views });
  const mediaEl = out.querySelector<HTMLElement>(".fig-media")!;
  expect(mediaEl.textContent).toContain("ZZ");
  expect(mediaEl.getAttribute("contenteditable")).toBe("false");
});
