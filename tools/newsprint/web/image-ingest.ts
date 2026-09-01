const SUPPORTED_IMAGE = /^image\/(png|jpeg|gif|webp)$/i;
// A copied record asset is cloned losslessly by view-dom's rich-HTML paste; re-uploading it here
// would insert the same figure twice. Remote/data images still take this module's upload path.
const INTERNAL_ASSET = /^(?:https?:\/\/[^/]+\/|\/)?assets\/[a-f0-9]{64}\.(?:png|jpg|gif|webp)(?:[?#].*)?$/i;

export interface HtmlImageSource {
  readonly src: string;
  readonly alt: string;
}

export interface StoredImage {
  readonly path: string;
  readonly mime: string;
  readonly bytes: number;
}

export interface PendingImage {
  readonly id: string;
  readonly alt: string;
  readonly previewSrc?: string;
}

export interface ImageIngestOptions {
  readonly host: HTMLElement;
  /**
   * The record server an upload's bytes go to, ASKED PER UPLOAD and never captured.
   *
   * This listener is installed once, on `#editor`, for the life of the page -- the element
   * survives a record swap and so does the listener. A base captured at install would put every
   * later paste's asset in the record the page booted in, and then insert a `![](...)` pointing
   * at it from a record that does not hold it.
   *
   * PER UPLOAD IS NOT PER GESTURE, and the difference is visible. This is read inside the loop
   * below, after each preceding upload has already awaited, so a multi-image paste that straddles
   * a navigation puts image 1 in the record it was pasted into and image 2 in the record the
   * reader has moved to. Asking once per gesture would be worse -- it would upload every later
   * image into a record the reader has left -- so the ask stays here, and what keeps the RECORD
   * honest is `gesture` below: an insert is only minted while the record the gesture was made in
   * is still the record on screen, whichever server the bytes went to.
   */
  readonly butler: () => string;
  readonly fetch?: typeof globalThis.fetch;
  getInsertionAnchor?(event: ClipboardEvent | DragEvent): string | undefined;
  /**
   * WHICH RECORD THIS GESTURE WAS MADE IN -- an opaque stamp, read ONCE when the drop or paste is
   * accepted and handed back to `onInsert` for every image in that gesture.
   *
   * A host whose page shows one record for its whole life has nothing to stamp and omits this.
   * A host whose page can swap records under a gesture in flight needs it: the uploads are
   * asynchronous, the insert is not, and without a stamp `onInsert` cannot tell an image pasted
   * into the record on screen from one pasted into the record before it. Absent, `onInsert`
   * receives `undefined` -- which a host that supplies a stamp will not match, so forgetting to
   * pass it refuses inserts loudly rather than accepting them silently.
   */
  gesture?(): number;
  onPending?(image: PendingImage): void;
  onSettled?(id: string): void;
  onInsert(image: StoredImage, alt: string, afterBlock?: string, gesture?: number): string | void | Promise<string | void>;
  onError(error: Error): void;
}

/** The file-bearing browser ingress paths reduced to the same image-only payload list. */
export const imageFilesFromTransfer = (transfer: DataTransfer | null): File[] =>
  transfer === null ? [] : [...transfer.files].filter((file) => SUPPORTED_IMAGE.test(file.type));

/** Images embedded in pasted HTML, in document order. */
export const imageSourcesFromHtml = (html: string): HtmlImageSource[] => {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return [...doc.images].flatMap((image) => {
    const src = (image.getAttribute("src") ?? "").trim();
    return src === "" || INTERNAL_ASSET.test(src) ? [] : [{ src, alt: image.getAttribute("alt") ?? "" }];
  });
};

const errorMessage = async (response: Response): Promise<string> => {
  try {
    const body = await response.json() as { error?: unknown };
    if (typeof body.error === "string") return body.error;
  } catch { /* a non-JSON error response still gets its status below */ }
  return `upload failed (${response.status})`;
};

export const uploadImage = async (
  butler: string,
  blob: Blob,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<StoredImage> => {
  if (!SUPPORTED_IMAGE.test(blob.type)) throw new Error("only PNG, JPEG, GIF, and WebP images are supported");
  const response = await fetchImpl(`${butler.replace(/\/$/, "")}/asset`, {
    method: "POST",
    headers: { "content-type": blob.type.toLowerCase() },
    body: blob,
  });
  if (!response.ok) throw new Error(await errorMessage(response));
  const value = await response.json() as Partial<StoredImage>;
  if (typeof value.path !== "string" || !/^assets\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/.test(value.path))
    throw new Error("the asset server returned an invalid image path");
  return {
    path: value.path,
    mime: typeof value.mime === "string" ? value.mime : blob.type,
    bytes: typeof value.bytes === "number" ? value.bytes : blob.size,
  };
};

/**
 * Owns drag/drop and clipboard image ingestion for one editor host. Work is serialised so a
 * multi-image gesture keeps its source order. Clipboard file payloads win over matching HTML
 * payloads (browsers commonly expose both), while ordinary pasted text is left to the editor.
 */
export const installImageIngest = (options: ImageIngestOptions): { destroy(): void } => {
  const { host } = options;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  let queue = Promise.resolve();
  let nextPendingId = 0;

  const report = (reason: unknown): void =>
    options.onError(reason instanceof Error ? reason : new Error(String(reason)));

  interface QueuedImage { readonly id: string; readonly blob: Blob; readonly alt: string; readonly previewSrc?: string }

  const pendingBlob = (blob: Blob, alt: string): QueuedImage => {
    const id = `image-upload-${++nextPendingId}`;
    const previewSrc = typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : undefined;
    const image = { id, blob, alt, ...(previewSrc === undefined ? {} : { previewSrc }) };
    options.onPending?.(image);
    return image;
  };

  const settle = (image: { readonly id: string; readonly previewSrc?: string }): void => {
    options.onSettled?.(image.id);
    if (image.previewSrc?.startsWith("blob:") && typeof URL.revokeObjectURL === "function")
      URL.revokeObjectURL(image.previewSrc);
  };

  const enqueueBlobs = (images: readonly { blob: Blob; alt: string }[], event: ClipboardEvent | DragEvent): void => {
    const queued = images.map((image) => pendingBlob(image.blob, image.alt));
    const initialAnchor = options.getInsertionAnchor?.(event);
    // Read HERE, with the anchor, and for the same reason: both are facts about the moment the
    // gesture was made, and neither survives being asked again from inside the queue.
    const gesture = options.gesture?.();
    queue = queue.then(async () => {
      const errors: unknown[] = [];
      let insertionAnchor = initialAnchor;
      for (const image of queued) {
        try {
          const stored = await uploadImage(options.butler(), image.blob, fetchImpl);
          const insertedBlock = await options.onInsert(stored, image.alt, insertionAnchor, gesture);
          if (typeof insertedBlock === "string") insertionAnchor = insertedBlock;
        } catch (error) {
          errors.push(error);
        } finally {
          settle(image);
        }
      }
      // Report after the whole gesture: a later successful optimistic write calls the surface's
      // healthy hook, so reporting inline would let that success erase an earlier image failure.
      for (const error of errors) report(error);
    });
  };

  const enqueueHtml = (sources: readonly HtmlImageSource[], event: ClipboardEvent): void => {
    const queued = sources.map((source) => {
      const id = `image-upload-${++nextPendingId}`;
      const image = { ...source, id, previewSrc: source.src };
      options.onPending?.(image);
      return image;
    });
    const initialAnchor = options.getInsertionAnchor?.(event);
    const gesture = options.gesture?.();
    queue = queue.then(async () => {
      const errors: unknown[] = [];
      let insertionAnchor = initialAnchor;
      for (const source of queued) {
        try {
          const response = await fetchImpl(source.src);
          if (!response.ok) throw new Error(`could not read pasted image (${response.status})`);
          const blob = await response.blob();
          const stored = await uploadImage(options.butler(), blob, fetchImpl);
          const insertedBlock = await options.onInsert(stored, source.alt, insertionAnchor, gesture);
          if (typeof insertedBlock === "string") insertionAnchor = insertedBlock;
        } catch (error) {
          errors.push(error);
        } finally {
          settle(source);
        }
      }
      for (const error of errors) report(error);
    });
  };

  const onDragOver = (event: DragEvent): void => {
    if (imageFilesFromTransfer(event.dataTransfer).length === 0) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    host.classList.add("is-image-dragover");
  };
  const onDragLeave = (event: DragEvent): void => {
    if (!host.contains(event.relatedTarget as Node | null)) host.classList.remove("is-image-dragover");
  };
  const onDrop = (event: DragEvent): void => {
    const files = imageFilesFromTransfer(event.dataTransfer);
    host.classList.remove("is-image-dragover");
    if (files.length === 0) return;
    event.preventDefault();
    enqueueBlobs(files.map((file) => ({ blob: file, alt: file.name.replace(/\.[^.]+$/, "") })), event);
  };
  const onPaste = (event: ClipboardEvent): void => {
    const transfer = event.clipboardData;
    const files = imageFilesFromTransfer(transfer);
    if (files.length > 0) {
      if ((transfer?.getData("text/plain") ?? "") === "") event.preventDefault();
      enqueueBlobs(files.map((file) => ({ blob: file, alt: file.name.replace(/\.[^.]+$/, "") })), event);
      return;
    }
    const sources = imageSourcesFromHtml(transfer?.getData("text/html") ?? "");
    if (sources.length === 0) return;
    if ((transfer?.getData("text/plain") ?? "") === "") event.preventDefault();
    enqueueHtml(sources, event);
  };

  host.addEventListener("dragover", onDragOver);
  host.addEventListener("dragleave", onDragLeave);
  host.addEventListener("drop", onDrop);
  host.addEventListener("paste", onPaste);
  return {
    destroy() {
      host.removeEventListener("dragover", onDragOver);
      host.removeEventListener("dragleave", onDragLeave);
      host.removeEventListener("drop", onDrop);
      host.removeEventListener("paste", onPaste);
      host.classList.remove("is-image-dragover");
    },
  };
};
