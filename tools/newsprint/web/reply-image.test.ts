// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { replyImageError, retryAssetImages } from "./reply-image.ts";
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
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [new File(["image"], "diagram.png", { type: "image/png" })], getData: () => "" } });
    host.dispatchEvent(event);
    await vi.waitFor(() => expect(replyBlocksFromDoc(editor.doc).some(b => b.kind === "image")).toBe(true));
    const block = replyBlocksFromDoc(editor.doc).find(b => b.kind === "image")!;
    expect(block).toMatchObject({ asset, alt: "diagram" });
    expect(replyBlocksAreEmpty([block])).toBe(false);
    expect(host.querySelector("figure img")?.getAttribute("src")).toBe(asset);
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
  document.body.innerHTML = `<figure><img src="http://localhost/record/${asset}"><span class="reply-image-error" hidden>Unavailable</span></figure><img id="loaded" src="http://localhost/record/${asset}">`;
  const image = document.querySelector("img")!;
  document.body.addEventListener("error",replyImageError,true);
  image.dispatchEvent(new Event("error"));
  expect(image.isConnected).toBe(true); expect(image.hidden).toBe(true);
  retryAssetImages(document, "assets/../outside.png"); expect(image.src).not.toContain("ready=");
  retryAssetImages(document, asset);
  expect(image.src).toContain("ready="); expect(document.querySelector<HTMLImageElement>("#loaded")!.src).not.toContain("ready=");
  image.dispatchEvent(new Event("load"));
  expect(image.hidden).toBe(false); expect(document.querySelector<HTMLElement>(".reply-image-error")!.hidden).toBe(true);
  expect(image.dataset["assetFailed"]).toBeUndefined();
  document.body.removeEventListener("error",replyImageError,true);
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
  const image = root.querySelector("img")!; image.src = `http://localhost/record/${asset}`;
  image.dispatchEvent(new Event("error"));
  expect(image.isConnected).toBe(true); expect(image.hidden).toBe(true);
  const caption = root.querySelector("figcaption");
  retryAssetImages(root,asset); image.dispatchEvent(new Event("load"));
  expect(image.hidden).toBe(false); expect(root.querySelector<HTMLElement>(".asset-image-error")!.hidden).toBe(true);
  expect(root.querySelector("figcaption")).toBe(caption);
});
