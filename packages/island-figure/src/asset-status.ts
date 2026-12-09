/// <reference lib="dom" />
// Attachment readiness belongs to the view, never to the collaborative document.
const actions = new WeakMap<Element, () => void>();
const assetPath = (value: string, doc: Document): URL | null => {
  try {
    const url = new URL(value, doc.baseURI);
    return url.origin === new URL(doc.baseURI).origin
      && /\/assets\/[a-f0-9]{64}\.(?:bin|png|jpg|gif|webp)$/.test(url.pathname) ? url : null;
  } catch { return null; }
};

const statusFor = (parent: HTMLElement, retry: () => void, existing?: HTMLElement | null) => {
  const status = existing ?? parent.ownerDocument.createElement("span");
  status.classList.add("asset-status");
  status.setAttribute("role", "status");
  status.style.cssText = "font:14px/1.4 var(--font-talk,system-ui);padding-block:8px";
  const message = parent.ownerDocument.createElement("span");
  const button = parent.ownerDocument.createElement("button");
  button.type = "button";
  button.className = "asset-retry";
  button.textContent = "Retry";
  button.style.cssText = "font:inherit;color:var(--action,currentColor);background:none;border:0;text-decoration:underline;cursor:pointer;margin-inline-start:8px";
  button.addEventListener("pointerdown", event => event.stopPropagation());
  button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); retry(); });
  status.replaceChildren(message, button);
  if (!existing) parent.append(status);
  return (state: "syncing" | "ready" | "failed", failure: string) => {
    status.hidden = state === "ready";
    status.style.display = state === "ready" ? "none" : "block";
    button.hidden = state !== "failed";
    button.style.display = state === "failed" ? "inline" : "none";
    message.textContent = state === "syncing" ? "Syncing…" : failure;
    parent.setAttribute("aria-busy", String(state === "syncing"));
  };
};

/** Shows whether `image`'s asset has loaded: a "Syncing…" status beside it until it does, and
 *  "Image unavailable." with a Retry button when it fails. Does nothing for an image with no parent,
 *  one already bound, or one whose source is not a same-origin `/assets/<sha256>` file. */
export const bindImageStatus = (image: HTMLImageElement): void => {
  if (actions.has(image) || !image.parentElement || !assetPath(image.src, image.ownerDocument)) return;
  const media = image.parentElement;
  let attempt = 0;
  const update = statusFor(media, () => retry(), media.querySelector<HTMLElement>(".asset-image-error,.reply-image-error"));
  const show = (state: "syncing" | "ready" | "failed") => {
    image.hidden = state === "failed";
    image.style.display = state === "failed" ? "none" : "block";
    image.dataset["assetState"] = state;
    const resize = media.querySelector<HTMLElement>(".figure-resize");
    if (resize) { resize.hidden = state !== "ready"; resize.style.display = state === "ready" ? "" : "none"; }
    update(state, "Image unavailable.");
  };
  const retry = () => {
    if (image.dataset["assetState"] === "syncing") return;
    const url = assetPath(image.src, image.ownerDocument);
    if (!url) return;
    show("syncing");
    url.searchParams.set("ready", `${Date.now()}-${++attempt}`);
    image.src = url.href;
  };
  actions.set(image, retry);
  image.addEventListener("error", () => show("failed"));
  image.addEventListener("load", () => show("ready"));
  // Do not hide an unloaded lazy image: display:none prevents its request from starting.
  show(image.complete ? (image.naturalWidth > 0 ? "ready" : "failed") : "syncing");
};

/** Checks at once (a `HEAD` request) whether `link`'s file can be downloaded, showing "Syncing…"
 *  meanwhile and "File unavailable on this device." with a Retry button when it cannot; a click
 *  does nothing until it can. Skips links as `bindImageStatus` skips images. */
export const bindFileStatus = (link: HTMLAnchorElement): void => {
  if (actions.has(link) || !link.parentElement || !assetPath(link.href, link.ownerDocument)) return;
  const update = statusFor(link.parentElement, () => void check());
  const check = async () => {
    if (link.dataset["assetState"] === "syncing") return;
    const url = assetPath(link.href, link.ownerDocument);
    if (!url) return;
    link.dataset["assetState"] = "syncing";
    link.setAttribute("aria-disabled", "true");
    update("syncing", "");
    let ready = false;
    try {
      // HEAD waits on the existing transfer without downloading the file into browser memory.
      ready = (await fetch(url.href, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(65_000) })).ok;
    } catch { /* A disconnected host offers the same Retry action. */ }
    link.dataset["assetState"] = ready ? "ready" : "failed";
    if (ready) link.removeAttribute("aria-disabled");
    update(ready ? "ready" : "failed", "File unavailable on this device.");
  };
  actions.set(link, () => void check());
  link.addEventListener("click", event => {
    if (link.dataset["assetState"] !== "ready") { event.preventDefault(); event.stopPropagation(); }
  });
  void check();
};

/** Saved replies use HTML; the editable islands call the same binders as they render. */
export const bindAttachmentStatus = (root: ParentNode | null): void => {
  if (!root) return;
  for (const image of root.querySelectorAll<HTMLImageElement>(".fig-media img")) bindImageStatus(image);
  for (const file of root.querySelectorAll<HTMLAnchorElement>("a.file-download")) bindFileStatus(file);
};

/** Arrival events and reconnects retry only unavailable attachments, never successful ones. */
export const retryAttachments = (root: ParentNode, path?: string): void => {
  if (path !== undefined && !/^assets\/[a-f0-9]{64}\.(?:bin|png|jpg|gif|webp)$/.test(path)) return;
  for (const element of root.querySelectorAll<HTMLImageElement | HTMLAnchorElement>('[data-asset-state="failed"]')) {
    const url = assetPath(element instanceof HTMLImageElement ? element.src : element.href, element.ownerDocument);
    if (url && (path === undefined || url.pathname.endsWith(`/${path}`))) actions.get(element)?.();
  }
};
