/// <reference lib="dom" />
// The figure island — a fixed TWO-slot shape (a read-only `media` slot + an editable
// `caption` slot) and one declared attribute (`width`, a mark, which the view's resize handle
// changes with `ctx.setAttr`). It registers nothing: core
// reads it like any island type, every stored slot under its key. The package exports one
// value, `figure` (its definition, its view and its paste reader), which a host lists in
// `views`, and caption editing "just works": the view declares the caption with `ctx.slot`
// and the mount binds it — the mount never names `figure` or `caption`.
//
// Imports ONLY the public `@zettel/model` / `@zettel/projection` package seams + the
// `@zettel/view-dom/island-view` cross-package subpath view seam — never a core-internal
// path, never a `../` escape. Carries the `dom` lib reference so the DOM-typed view still
// type-checks when this module is pulled into a DOM-less upstream program
// (model/projection/fuzz) via `@zettel/test-islands`.
import { bindImageStatus } from "./asset-status.js";
import { defineIsland, doc, island } from "@zettel/model";
import type { PositionId, SlotId, Doc, IslandRun } from "@zettel/model";
import { view, type IslandView } from "@zettel/view-dom/island-view";

const isImageWidth = (width: number | undefined): width is number =>
  width !== undefined && Number.isInteger(width) && width > 0 && width <= 10000;

// A figure has exactly two named slots. `media` is read-only
// (rendered but never bound as an editing host); `caption` is the single editable host.
const MEDIA: SlotId = "media";
const CAPTION: SlotId = "caption";

/** A figure island run at `id`: `media` is drawn read-only and `caption` is its one editable
 *  region. A host inserts it with a splice. */
export const figureIsland = (id: PositionId, media: Doc, caption: Doc): IslandRun => ({
  kind: "island",
  id,
  islandType: "figure",
  props: {},
  slots: { [MEDIA]: media, [CAPTION]: caption },
});

// The figure VIEW (listed in `views`, not registered): build a fresh `<figure>` shell for a "figure" IslandNode:
//   (a) a `<div class="fig-media" ce=false>` holding the media slot tree, rendered
//       read-only — `ctx.slot` with `editable: false` paints it without declaring a region, so
//       the mount never binds it as an editing host (rich media is a VIEW upgrade; the model
//       still accepts media edits).
//   (b) a `<figcaption>` holding the caption slot tree — the single region the view
//       declares (`ctx.slot`).
const definition = defineIsland("figure", { attrs: { width: "number" } });
const renderFigure: IslandView<typeof definition.attrs> = (node, ctx) => {
  const el = document.createElement("figure");
  const islandZid = ctx.zid(node.id);
  if (ctx.editable) el.tabIndex = 0;
  el.style.marginInline = "0";
  el.style.maxWidth = "100%";

  const media = document.createElement("div");
  media.className = "fig-media";
  media.setAttribute("contenteditable", "false");
  const asset = typeof node.props["asset"] === "string" ? node.props["asset"] : null;
  if (asset !== null && /^assets\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(asset)) {
    const image = document.createElement("img");
    image.src = asset;
    image.alt = typeof node.props["alt"] === "string" ? node.props["alt"] : "";
    image.loading = "lazy";
    // Containment belongs to the shared renderer, including reply and nested editors.
    image.style.cssText = "display:block;max-width:100%;height:auto";
    media.style.cssText = "position:relative;width:fit-content;max-width:100%";
    const width = node.attrs.width;
    if (isImageWidth(width)) image.style.width = `${width}px`;

    media.append(image);
    if (ctx.editable) {
      const failure = document.createElement("span");
      failure.hidden = true;
      failure.className = "asset-image-error";
      media.append(failure);
    }
  } else {
    ctx.slot(MEDIA, media, { editable: false });
  }
  el.appendChild(media);

  // As output: the image, and the caption when it has text. No handle, status or listener.
  if (!ctx.editable) {
    const caption = document.createElement("figcaption");
    ctx.slot(CAPTION, caption);
    if (caption.textContent !== "") el.appendChild(caption);
    return el;
  }

  // The media is the figure's atomic selection target. Native contenteditable does not
  // select a ce=false descendant when it is clicked, so Delete/Backspace otherwise has no
  // model range to act on. Selecting the shell gives mount the figure's one-position range;
  // the editable caption deliberately sits outside this handler.
  const selectFigure = (): void => {
    el.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (selection === null) return;
    const range = document.createRange();
    range.selectNode(el);
    selection.removeAllRanges();
    selection.addRange(range);
  };
  media.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    // Own selection before the browser's contenteditable hit-testing can restore the old
    // text caret on mouseup/click. The click listener remains as the keyboard/synthetic path.
    event.preventDefault();
    selectFigure();
  });
  media.addEventListener("click", selectFigure);

  const image = media.querySelector("img");
  if (image !== null) {
    const resize = document.createElement("button");
    resize.type = "button";
    resize.className = "figure-resize";
    resize.setAttribute("aria-label", "Resize image");
    resize.title = "Drag to resize; arrow keys adjust width";
    resize.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight ArrowUp ArrowDown");
    resize.textContent = "↘";
    resize.style.cssText = "position:absolute;right:0;bottom:0;width:24px;height:24px;padding:0;cursor:nwse-resize;touch-action:none;border:1px solid currentColor;border-radius:3px;background:var(--paper,white);color:var(--action,currentColor)";
    const commit = (width: number): void => {
      if (!el.isConnected) return;
      const root = el.parentElement;
      selectFigure();
      ctx.setAttr("width", width);
      // A width change rebuilds the shell; keyboard resizing keeps its focus.
      for (const next of root?.querySelectorAll<HTMLElement>("figure[data-z-island]") ?? []) {
        if (next.dataset["zIsland"] === islandZid) next.querySelector<HTMLElement>(".figure-resize")?.focus();
      }
    };
    let drag: { x: number; width: number; previous: string } | null = null;
    const clamp = (width: number): number => Math.max(1, Math.min(10000, Math.round(width), el.clientWidth));
    resize.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      drag = { x: event.clientX, width: image.getBoundingClientRect().width, previous: image.style.width };
      resize.setPointerCapture(event.pointerId);
    });
    resize.addEventListener("pointermove", event => {
      if (drag !== null) image.style.width = `${clamp(drag.width + event.clientX - drag.x)}px`;
    });
    resize.addEventListener("pointerup", event => {
      if (drag === null) return;
      const width = clamp(drag.width + event.clientX - drag.x);
      image.style.width = drag.previous;
      drag = null;
      resize.releasePointerCapture(event.pointerId);
      commit(width);
    });
    resize.addEventListener("lostpointercapture", () => {
      if (drag !== null) image.style.width = drag.previous;
      drag = null;
    });
    resize.addEventListener("click", event => event.stopPropagation());
    resize.addEventListener("keydown", event => {
      const direction = event.key === "ArrowLeft" || event.key === "ArrowDown" ? -1
        : event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : 0;
      if (direction === 0) return;
      event.preventDefault();
      event.stopPropagation();
      commit(clamp(image.getBoundingClientRect().width + direction * (event.shiftKey ? 50 : 10)));
    });
    media.append(resize);
  }

  const caption = document.createElement("figcaption");
  ctx.slot(CAPTION, caption);
  caption.tabIndex = 0;
  caption.setAttribute("data-placeholder", "Add caption");
  caption.setAttribute("aria-label", "Figure caption");
  caption.setAttribute("aria-placeholder", "Add caption");
  el.appendChild(caption);

  const assetImage = media.querySelector("img");
  if (assetImage) bindImageStatus(assetImage);
  return el;
};

/** The figure a host lists in `views` and its schema declares. Its one attribute, `width` (in
 *  pixels), is set by dragging the view's resize handle or with its arrow keys. It claims a pasted `<img>`, or a
 *  `<figure>` holding one, whose source is an asset; the `<figcaption>` becomes its caption. */
export const figure = view(definition, renderFigure, {
  fromHtml: (el) => {
    const image = el.tagName === "IMG" ? el : el.tagName === "FIGURE" ? el.querySelector("img") : null;
    const asset = /^(?:https?:\/\/[^/]+\/|\/)?(assets\/[a-f0-9]{64}\.(?:png|jpg|gif|webp))(?:[?#].*)?$/i.exec(image?.getAttribute("src") ?? "")?.[1];
    if (!asset) return null;
    const alt = image!.getAttribute("alt");
    return (ctx) => island(ctx.alloc.alloc(1)[0]!, "figure", { asset, ...(alt ? { alt } : {}) },
      { [CAPTION]: ctx.slot(el.querySelector("figcaption")?.childNodes ?? []), [MEDIA]: doc() });
  },
});

export { file, isFileProps, fileCardHtml, type FileProps } from "./file.js";

export { bindImageStatus, bindFileStatus, bindAttachmentStatus, retryAttachments } from "./asset-status.js";
