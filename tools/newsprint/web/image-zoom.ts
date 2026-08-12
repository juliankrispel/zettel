const ZOOM_STEPS = [1, 1.5, 2, 3, 4] as const;

const svgIcon = (paths: readonly string[]): SVGSVGElement => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("image-zoom-control-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  for (const d of paths) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
};

const iconButton = (className: string, label: string, paths: readonly string[]): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(svgIcon(paths));
  return button;
};

export interface ImageZoomController {
  readonly dialog: HTMLDialogElement;
  open(image: HTMLImageElement): void;
  close(): void;
  destroy(): void;
}

/**
 * Install one delegated image viewer over the document surface.
 *
 * Figures remain owned by view-dom: this never wraps, replaces, or reparents their images.
 * The viewer clones only the image URL into a body-level dialog, so opening, zooming, and
 * closing are presentation state and cannot enter the collaborative record.
 */
export const installImageZoom = (host: HTMLElement): ImageZoomController => {
  const doc = host.ownerDocument;
  const dialog = doc.createElement("dialog");
  dialog.className = "image-zoom-dialog";

  const shell = doc.createElement("div");
  shell.className = "image-zoom-shell";
  const header = doc.createElement("header");
  header.className = "image-zoom-header";
  const title = doc.createElement("span");
  title.className = "image-zoom-title";
  const actions = doc.createElement("div");
  actions.className = "image-zoom-actions";

  const zoomOut = iconButton("image-zoom-control image-zoom-out", "Zoom out", ["M5 12h14"]);
  const readout = doc.createElement("button");
  readout.type = "button";
  readout.className = "image-zoom-reset";
  readout.setAttribute("aria-label", "Reset image zoom");
  readout.title = "Reset image zoom";
  const zoomIn = iconButton("image-zoom-control image-zoom-in", "Zoom in", ["M12 5v14", "M5 12h14"]);
  const close = iconButton("image-zoom-control image-zoom-close", "Close image viewer", ["M18 6 6 18", "M6 6l12 12"]);
  actions.append(zoomOut, readout, zoomIn, close);
  header.append(title, actions);

  const stage = doc.createElement("div");
  stage.className = "image-zoom-stage";
  stage.tabIndex = 0;
  const sizer = doc.createElement("div");
  sizer.className = "image-zoom-sizer";
  const canvas = doc.createElement("div");
  canvas.className = "image-zoom-canvas";
  const image = doc.createElement("img");
  image.className = "image-zoom-image";
  image.draggable = false;
  canvas.append(image);
  sizer.append(canvas);
  stage.append(sizer);
  const caption = doc.createElement("p");
  caption.className = "image-zoom-caption";
  shell.append(header, stage, caption);
  dialog.append(shell);
  doc.body.append(dialog);

  let source: HTMLImageElement | null = null;
  let returnFocus: HTMLElement | null = null;
  let zoomIndex = 0;
  const enhancedImages = new Set<HTMLImageElement>();
  const enhancedFigures = new Map<HTMLElement, string | null>();

  const layout = (): void => {
    if (!dialog.open && !dialog.hasAttribute("open")) return;
    const naturalWidth = image.naturalWidth || source?.naturalWidth || 1;
    const naturalHeight = image.naturalHeight || source?.naturalHeight || 1;
    const availableWidth = Math.max(1, stage.clientWidth - 48);
    const availableHeight = Math.max(1, stage.clientHeight - 48);
    const fit = Math.min(1, availableWidth / naturalWidth, availableHeight / naturalHeight);
    const scale = ZOOM_STEPS[zoomIndex]!;
    const width = Math.max(1, naturalWidth * fit * scale);
    const height = Math.max(1, naturalHeight * fit * scale);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    sizer.style.width = `${Math.max(stage.clientWidth, width + 48)}px`;
    sizer.style.height = `${Math.max(stage.clientHeight, height + 48)}px`;
    stage.scrollLeft = Math.max(0, (stage.scrollWidth - stage.clientWidth) / 2);
    stage.scrollTop = Math.max(0, (stage.scrollHeight - stage.clientHeight) / 2);
  };

  const scheduleLayout = (): void => {
    const win = doc.defaultView;
    if (win !== null && typeof win.requestAnimationFrame === "function") win.requestAnimationFrame(layout);
    else setTimeout(layout, 0);
  };

  const setZoom = (next: number): void => {
    zoomIndex = Math.max(0, Math.min(ZOOM_STEPS.length - 1, next));
    const scale = ZOOM_STEPS[zoomIndex]!;
    dialog.dataset["scale"] = String(scale);
    readout.textContent = `${Math.round(scale * 100)}%`;
    zoomOut.disabled = zoomIndex === 0;
    zoomIn.disabled = zoomIndex === ZOOM_STEPS.length - 1;
    image.classList.toggle("can-zoom-in", !zoomIn.disabled);
    layout();
  };

  const closeDialog = (): void => {
    if (!dialog.open && !dialog.hasAttribute("open")) return;
    try {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    } catch {
      dialog.removeAttribute("open");
    }
    doc.body.classList.remove("is-image-zoom-open");
    const target = returnFocus;
    returnFocus = null;
    const restoreFocus = (): void => {
      if (target?.isConnected) target.focus({ preventScroll: true });
    };
    restoreFocus();
    doc.defaultView?.requestAnimationFrame(restoreFocus);
  };

  const openImage = (next: HTMLImageElement): void => {
    source = next;
    const figure = next.closest("figure");
    returnFocus = figure instanceof HTMLElement
      ? figure
      : doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
    const figureCaption = figure?.querySelector("figcaption")?.textContent?.trim() ?? "";
    const label = next.alt.trim() || figureCaption || "Image";
    title.textContent = label;
    caption.textContent = figureCaption;
    caption.hidden = figureCaption === "";
    dialog.setAttribute("aria-label", `${label} image viewer`);
    image.alt = next.alt;
    image.src = next.currentSrc || next.src;
    zoomIndex = 0;
    doc.body.classList.add("is-image-zoom-open");
    try {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } catch {
      dialog.setAttribute("open", "");
    }
    setZoom(0);
    scheduleLayout();
    close.focus({ preventScroll: true });
  };

  zoomOut.addEventListener("click", () => setZoom(zoomIndex - 1));
  zoomIn.addEventListener("click", () => setZoom(zoomIndex + 1));
  readout.addEventListener("click", () => setZoom(0));
  close.addEventListener("click", closeDialog);
  image.addEventListener("load", scheduleLayout);
  image.addEventListener("click", () => { if (!zoomIn.disabled) setZoom(zoomIndex + 1); });
  stage.addEventListener("click", (event) => {
    if (event.target === stage || event.target === sizer) closeDialog();
  });
  dialog.addEventListener("click", (event) => { if (event.target === dialog) closeDialog(); });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); closeDialog(); });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); closeDialog(); return; }
    if (event.key === "+" || event.key === "=") { event.preventDefault(); setZoom(zoomIndex + 1); return; }
    if (event.key === "-") { event.preventDefault(); setZoom(zoomIndex - 1); return; }
    if (event.key === "0") { event.preventDefault(); setZoom(0); }
  });

  const addDoor = (figure: HTMLElement): void => {
    if (figure.querySelector(":scope > .image-zoom-door") !== null) return;

    const door = iconButton("image-zoom-door", "Open image viewer", [
      "M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z",
      "m21 21-4.35-4.35",
    ]);
    door.contentEditable = "false";
    door.addEventListener("pointerdown", (event) => {
      // The editor owns pointer selection on the surrounding figure. Opening the
      // presentation-only viewer must not replace that atomic selection.
      event.preventDefault();
      event.stopPropagation();
    });
    door.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const candidate = figure.querySelector<HTMLImageElement>(":scope > .fig-media img");
      if (candidate !== null) openImage(candidate);
    });
    figure.append(door);
  };

  const enhance = (): void => {
    for (const candidate of host.querySelectorAll<HTMLImageElement>(".fig-media img")) {
      candidate.dataset["imageZoom"] = "available";
      enhancedImages.add(candidate);
      const figure = candidate.closest("figure");
      if (!(figure instanceof HTMLElement)) continue;
      if (!enhancedFigures.has(figure)) {
        enhancedFigures.set(figure, figure.getAttribute("aria-keyshortcuts"));
      }
      figure.setAttribute("aria-keyshortcuts", "Enter");
      addDoor(figure);
    }
  };
  const observer = new MutationObserver(enhance);
  observer.observe(host, { childList: true, subtree: true });
  enhance();

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter") return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches("figure")) return;
    const targetImage = target.querySelector<HTMLImageElement>(":scope > .fig-media img");
    if (targetImage === null) return;
    event.preventDefault();
    event.stopPropagation();
    openImage(targetImage);
  };
  const onResize = (): void => scheduleLayout();
  host.addEventListener("keydown", onKeyDown);
  doc.defaultView?.addEventListener("resize", onResize);

  return {
    dialog,
    open: openImage,
    close: closeDialog,
    destroy() {
      closeDialog();
      observer.disconnect();
      host.removeEventListener("keydown", onKeyDown);
      doc.defaultView?.removeEventListener("resize", onResize);
      for (const candidate of enhancedImages) delete candidate.dataset["imageZoom"];
      for (const [figure, previousShortcut] of enhancedFigures) {
        figure.querySelector(":scope > .image-zoom-door")?.remove();
        if (previousShortcut === null) figure.removeAttribute("aria-keyshortcuts");
        else figure.setAttribute("aria-keyshortcuts", previousShortcut);
      }
      dialog.remove();
    },
  };
};
