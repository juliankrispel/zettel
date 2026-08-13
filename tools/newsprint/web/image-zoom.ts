import { h, render } from "preact";
import {
  ImageZoomDoor,
  ImageZoomView,
  type ImageZoomSnapshot,
} from "./image-zoom-view.tsx";

const ZOOM_STEPS = [1, 1.5, 2, 3, 4] as const;

export interface ImageZoomController {
  readonly dialog: HTMLDialogElement;
  open(image: HTMLImageElement): void;
  close(): void;
  destroy(): void;
}

/** Browser/editor Adapter around a Preact-owned body-level viewer and figure doors. */
export const installImageZoom = (host: HTMLElement): ImageZoomController => {
  const doc = host.ownerDocument;
  const dialog = doc.createElement("dialog");
  dialog.className = "image-zoom-dialog";
  doc.body.append(dialog);

  let source: HTMLImageElement | null = null;
  let returnFocus: HTMLElement | null = null;
  let zoomIndex = 0;
  let snapshot: ImageZoomSnapshot = {
    title: "Image",
    caption: "",
    alt: "",
    src: "",
    zoomIndex: 0,
    scale: 1,
    canZoomIn: true,
  };
  const enhancedImages = new Set<HTMLImageElement>();
  const enhancedFigures = new Map<HTMLElement, string | null>();

  const stage = (): HTMLElement | null => dialog.querySelector(".image-zoom-stage");
  const canvas = (): HTMLElement | null => dialog.querySelector(".image-zoom-canvas");
  const sizer = (): HTMLElement | null => dialog.querySelector(".image-zoom-sizer");
  const viewerImage = (): HTMLImageElement | null => dialog.querySelector(".image-zoom-image");

  const layout = (): void => {
    if (!dialog.open && !dialog.hasAttribute("open")) return;
    const stageEl = stage();
    const canvasEl = canvas();
    const sizerEl = sizer();
    const imageEl = viewerImage();
    if (stageEl === null || canvasEl === null || sizerEl === null || imageEl === null) return;
    const naturalWidth = imageEl.naturalWidth || source?.naturalWidth || 1;
    const naturalHeight = imageEl.naturalHeight || source?.naturalHeight || 1;
    const availableWidth = Math.max(1, stageEl.clientWidth - 48);
    const availableHeight = Math.max(1, stageEl.clientHeight - 48);
    const fit = Math.min(1, availableWidth / naturalWidth, availableHeight / naturalHeight);
    const width = Math.max(1, naturalWidth * fit * snapshot.scale);
    const height = Math.max(1, naturalHeight * fit * snapshot.scale);
    canvasEl.style.width = `${width}px`;
    canvasEl.style.height = `${height}px`;
    sizerEl.style.width = `${Math.max(stageEl.clientWidth, width + 48)}px`;
    sizerEl.style.height = `${Math.max(stageEl.clientHeight, height + 48)}px`;
    stageEl.scrollLeft = Math.max(0, (stageEl.scrollWidth - stageEl.clientWidth) / 2);
    stageEl.scrollTop = Math.max(0, (stageEl.scrollHeight - stageEl.clientHeight) / 2);
  };

  const scheduleLayout = (): void => {
    const win = doc.defaultView;
    if (win !== null && typeof win.requestAnimationFrame === "function") win.requestAnimationFrame(layout);
    else setTimeout(layout, 0);
  };

  let closeDialog = (): void => {};
  const paint = (): void => render(h(ImageZoomView, {
    snapshot,
    onZoomOut: () => setZoom(zoomIndex - 1),
    onZoomIn: () => setZoom(zoomIndex + 1),
    onReset: () => setZoom(0),
    onClose: () => closeDialog(),
    onImageLoad: scheduleLayout,
    onStageClick: (event) => {
      const target = event.target;
      if (target instanceof HTMLElement
        && (target.classList.contains("image-zoom-stage") || target.classList.contains("image-zoom-sizer"))) {
        closeDialog();
      }
    },
  }), dialog);

  const setZoom = (next: number): void => {
    zoomIndex = Math.max(0, Math.min(ZOOM_STEPS.length - 1, next));
    const scale = ZOOM_STEPS[zoomIndex]!;
    snapshot = { ...snapshot, zoomIndex, scale, canZoomIn: zoomIndex < ZOOM_STEPS.length - 1 };
    dialog.dataset["scale"] = String(scale);
    paint();
    layout();
  };

  closeDialog = (): void => {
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
    const caption = figure?.querySelector("figcaption")?.textContent?.trim() ?? "";
    const label = next.alt.trim() || caption || "Image";
    zoomIndex = 0;
    snapshot = {
      title: label,
      caption,
      alt: next.alt,
      src: next.currentSrc || next.src,
      zoomIndex: 0,
      scale: 1,
      canZoomIn: true,
    };
    dialog.setAttribute("aria-label", `${label} image viewer`);
    dialog.dataset["scale"] = "1";
    paint();
    doc.body.classList.add("is-image-zoom-open");
    try {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } catch {
      dialog.setAttribute("open", "");
    }
    scheduleLayout();
    dialog.querySelector<HTMLElement>(".image-zoom-close")?.focus({ preventScroll: true });
  };

  paint();
  const onDialogClick = (event: MouseEvent): void => {
    if (event.target === dialog) closeDialog();
  };
  const onCancel = (event: Event): void => {
    event.preventDefault();
    closeDialog();
  };
  const onDialogKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") { event.preventDefault(); closeDialog(); return; }
    if (event.key === "+" || event.key === "=") { event.preventDefault(); setZoom(zoomIndex + 1); return; }
    if (event.key === "-") { event.preventDefault(); setZoom(zoomIndex - 1); return; }
    if (event.key === "0") { event.preventDefault(); setZoom(0); }
  };
  dialog.addEventListener("click", onDialogClick);
  dialog.addEventListener("cancel", onCancel);
  dialog.addEventListener("keydown", onDialogKeyDown);

  const addDoor = (figure: HTMLElement): void => {
    if (figure.querySelector(":scope > .image-zoom-door") !== null) return;
    const mount = doc.createElement("span");
    render(h(ImageZoomDoor, {
      onOpen: () => {
        const candidate = figure.querySelector<HTMLImageElement>(":scope > .fig-media img");
        if (candidate !== null) openImage(candidate);
      },
    }), mount);
    const door = mount.firstElementChild;
    if (door instanceof HTMLButtonElement) figure.append(door);
  };

  const enhance = (): void => {
    for (const candidate of host.querySelectorAll<HTMLImageElement>(".fig-media img")) {
      candidate.dataset["imageZoom"] = "available";
      enhancedImages.add(candidate);
      const figure = candidate.closest("figure");
      if (!(figure instanceof HTMLElement)) continue;
      if (!enhancedFigures.has(figure)) enhancedFigures.set(figure, figure.getAttribute("aria-keyshortcuts"));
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
      dialog.removeEventListener("click", onDialogClick);
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("keydown", onDialogKeyDown);
      for (const candidate of enhancedImages) delete candidate.dataset["imageZoom"];
      for (const [figure, previousShortcut] of enhancedFigures) {
        figure.querySelector(":scope > .image-zoom-door")?.remove();
        if (previousShortcut === null) figure.removeAttribute("aria-keyshortcuts");
        else figure.setAttribute("aria-keyshortcuts", previousShortcut);
      }
      render(null, dialog);
      dialog.remove();
    },
  };
};
