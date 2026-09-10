// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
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
