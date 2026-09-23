// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { bindAttachmentStatus, retryAttachments, fileCardHtml } from "@zettel/island-figure";
import { createReplyEditor } from "./reply-editor.ts";
import { replyBlocksAreEmpty, replyBlocksFromDoc } from "./reply-doc.ts";

const asset = `assets/${"b".repeat(64)}.png`;
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

test("a pasted file uses record image ingest and an image-only draft is sendable", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: asset }), { status: 200 })));
  const host = document.createElement("div");
  document.body.append(host);
  const editor = createReplyEditor(host);
  try {
    // Let the initial caption scan finish before inserting a figure: this needs a refresh.
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [new File(["image"], "diagram.png", { type: "image/png" })], getData: () => "" } });
    host.dispatchEvent(event);
    await vi.waitFor(() => expect(replyBlocksFromDoc(editor.doc).some(b => b.kind === "image")).toBe(true));
    const block = replyBlocksFromDoc(editor.doc).find(b => b.kind === "image")!;
    expect(block).toMatchObject({ asset, alt: "diagram" });
    expect(replyBlocksAreEmpty([block])).toBe(false);
    expect(host.querySelector("figure img")?.getAttribute("src")).toBe(asset);
    await vi.waitFor(() => expect(host.querySelectorAll("figure > .figure-caption-door")).toHaveLength(1));
  } finally { editor.destroy(); }
});

test("an upload completing after its draft is destroyed cannot write into the next draft", async () => {
  let complete!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { complete = resolve; })));
  const host = document.createElement("div");
  document.body.append(host);
  const previous = createReplyEditor(host);
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { files: [new File(["image"], "diagram.png", { type: "image/png" })], getData: () => "" } });
  host.dispatchEvent(event);
  await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
  previous.destroy();
  host.replaceChildren();
  const next = createReplyEditor(host);
  try {
    complete(new Response(JSON.stringify({ path: asset }), { status: 200 }));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(replyBlocksAreEmpty(replyBlocksFromDoc(next.doc))).toBe(true);
    expect(host.querySelector("figure")).toBeNull();
  } finally { next.destroy(); }
});

test("a failed reply image recovers when its bytes arrive without disturbing other images", () => {
  const asset = `assets/${"a".repeat(64)}.png`;
  document.body.innerHTML = `<figure><div class="fig-media"><img src="${asset}"><span class="reply-image-error" hidden>Unavailable</span></div></figure><img id="loaded" src="${asset}">`;
  const image = document.querySelector("img")!;
  bindAttachmentStatus(document.body);
  expect(document.querySelector(".asset-status")?.textContent).toContain("Syncing…");
  image.dispatchEvent(new Event("error"));
  expect(image.isConnected).toBe(true); expect(image.hidden).toBe(true);
  retryAttachments(document, "assets/../outside.png"); expect(image.src).not.toContain("ready=");
  retryAttachments(document, asset);
  expect(image.src).toContain("ready="); expect(document.querySelector<HTMLImageElement>("#loaded")!.src).not.toContain("ready=");
  image.dispatchEvent(new Event("load"));
  expect(image.hidden).toBe(false); expect(document.querySelector<HTMLElement>(".reply-image-error")!.hidden).toBe(true);
  expect(image.dataset["assetState"]).toBe("ready");
});

test("a document figure keeps its caption and becomes visible after the attachment arrives", async () => {
  const { doc, marker, island, pid } = await import("@zettel/model");
  const { project } = await import("@zettel/projection");
  const { render } = await import("@zettel/view-dom");
  const { registerFigureIsland } = await import("@zettel/island-figure");
  registerFigureIsland();
  const asset = `assets/${"b".repeat(64)}.png`;
  const d = doc(marker(pid("a",0),"paragraph"),island(pid("a",1),"figure",{asset,alt:"Preview"},{}));
  const { root } = render(d,project(d)); document.body.replaceChildren(root);
  const image = root.querySelector("img")!; image.src = new URL(asset, document.baseURI).href;
  image.dispatchEvent(new Event("error"));
  expect(image.isConnected).toBe(true); expect(image.hidden).toBe(true);
  const caption = root.querySelector("figcaption");
  const retry = root.querySelector<HTMLButtonElement>(".asset-retry")!;
  expect(retry.textContent).toBe("Retry");
  const selected = vi.fn(); root.querySelector(".fig-media")!.addEventListener("click", selected);
  retry.click();
  expect(selected).not.toHaveBeenCalled();
  expect(image.src).toContain("ready=");
  expect(image.hidden).toBe(false); // A hidden lazy image would never start loading again.
  expect(root.querySelector(".asset-status")!.textContent).toContain("Syncing…");
  image.dispatchEvent(new Event("load"));
  expect(image.hidden).toBe(false); expect(root.querySelector<HTMLElement>(".asset-image-error")!.hidden).toBe(true);
  expect(root.querySelector("figcaption")).toBe(caption);
});

for (const surface of ["document", "reply"]) test(`${surface} files show pending, fail safely and retry without opening an error page`, async () => {
  const file = `assets/${"c".repeat(64)}.bin`;
  const props = { asset: file, name: "notes.pdf", bytes: 4 };
  let complete!: (value: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { complete = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  if (surface === "document") {
    const { doc, marker, island, pid } = await import("@zettel/model");
    const { project } = await import("@zettel/projection");
    const { render } = await import("@zettel/view-dom");
    const { registerFileIsland } = await import("@zettel/island-figure");
    registerFileIsland();
    const d = doc(marker(pid("a", 0), "paragraph"), island(pid("a", 1), "file", props, {}));
    document.body.replaceChildren(render(d, project(d)).root);
  } else {
    document.body.innerHTML = `<div class="file-element">${fileCardHtml(props)}</div>`;
    bindAttachmentStatus(document.body);
  }
  const link = document.querySelector<HTMLAnchorElement>(".file-download")!;
  const status = document.querySelector<HTMLElement>(".asset-status")!;
  expect(status.textContent).toContain("Syncing…");
  expect(link.getAttribute("aria-disabled")).toBe("true");
  expect(fetcher.mock.calls[0]).toMatchObject([new URL(file, document.baseURI).href, { method: "HEAD", cache: "no-store" }]);
  const blockedClick = new MouseEvent("click", { bubbles: true, cancelable: true });
  link.dispatchEvent(blockedClick); expect(blockedClick.defaultPrevented).toBe(true);
  complete(new Response(null, { status: 503 }));
  await vi.waitFor(() => expect(status.textContent).toContain("File unavailable on this device."));
  const retry = status.querySelector<HTMLButtonElement>("button")!;
  expect(retry.hidden).toBe(false);
  retryAttachments(document, `assets/${"d".repeat(64)}.bin`);
  expect(fetcher).toHaveBeenCalledTimes(1);
  retry.click(); retry.click(); // Only one transfer runs despite repeated clicks.
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(status.textContent).toContain("Syncing…");
  complete(new Response(null, { status: 200 }));
  await vi.waitFor(() => expect(status.hidden).toBe(true));
  expect(link.hasAttribute("aria-disabled")).toBe(false);
  expect(link.getAttribute("href")).toBe(file);
  expect(link.download).toBe("notes.pdf");
  retryAttachments(document, file);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("reconnect retries failed downloads and ignores foreign or malformed asset URLs", async () => {
  const file = `assets/${"e".repeat(64)}.bin`;
  vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(new Response(null)));
  document.body.innerHTML = `<div>${fileCardHtml({ asset: file, name: "offline.txt", bytes: 0 })}</div>`;
  bindAttachmentStatus(document.body);
  await vi.waitFor(() => expect(document.querySelector(".file-download")?.getAttribute("data-asset-state")).toBe("failed"));
  retryAttachments(document);
  await vi.waitFor(() => expect(document.querySelector(".file-download")?.getAttribute("data-asset-state")).toBe("ready"));
  const foreign = document.createElement("div");
  foreign.innerHTML = `<a class="file-download" href="https://elsewhere.example/${file}">Foreign</a><a class="file-download" href="assets/../base.json">Invalid</a>`;
  bindAttachmentStatus(foreign);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(foreign.querySelector(".asset-status")).toBeNull();
});
