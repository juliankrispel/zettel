// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createReplyEditor } from "./reply-editor.ts";
import { replyBlocksAreEmpty, replyBlocksFromDoc, replyBlocksToDoc } from "./reply-doc.ts";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { fileCardHtml } from "@zettel/island-figure";
import { readThreads, blocksToHtml } from "@zettel/marginalia";
import { doc, marker, text, serialize } from "@zettel/model";
import { uploadFile } from "./file-ingest.ts";

const asset = `assets/${"b".repeat(64)}.bin`;
const editors: ReturnType<typeof createReplyEditor>[] = [];
afterEach(() => { for (const editor of editors.splice(0)) editor.destroy(); vi.unstubAllGlobals(); document.body.replaceChildren(); });
const draft = () => {
  const host = document.createElement("div"); document.body.append(host);
  const editor = createReplyEditor(host); editors.push(editor);
  return { host, editor };
};
const choose = (host: HTMLElement, files: File[]) => {
  const input = host.nextElementSibling!.querySelector("input")!;
  Object.defineProperty(input, "files", { value: files, configurable: true });
  input.dispatchEvent(new Event("change"));
};

test("file-only replies upload, send, reopen for editing, and retain download metadata", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: asset, bytes: 3 }), { status: 201 })));
  const { host, editor } = draft();
  choose(host, [new File(["pdf"], 'Résumé & "plan".pdf')]);
  await vi.waitFor(() => expect(host.querySelector("a[download]")).not.toBeNull());
  const blocks = replyBlocksFromDoc(editor.doc).filter(b => b.kind === "file");
  expect(blocks).toEqual([{ kind: "file", text: "", spans: [], asset, name: 'Résumé & "plan".pdf', bytes: 3 }]);
  expect(replyBlocksAreEmpty(blocks)).toBe(false);
  registerCommentIsland();
  const client = new Client("test", serialize(doc(marker({ agent: "seed", counter: 0 }, "paragraph"), text({ agent: "seed", counter: 1 }, "body"))));
  const { handle } = client.comment(1, 5, "test");
  const before = client.files().length;
  for (const invalid of [{ asset: "../secret" }, { name: "../secret" }, { bytes: -1 }, { text: "hidden content" }]) {
    expect(() => client.replyBlocks(handle, [{ ...blocks[0]!, ...invalid }], "test")).toThrow();
    expect(client.files()).toHaveLength(before);
  }
  client.replyBlocks(handle, blocks, "test");
  const saved = readThreads(client.doc)[0]!.replies[0]!;
  expect(saved.blocks[0]).toMatchObject({ kind: "file", asset, name: blocks[0]!.name, bytes: 3 });
  expect(replyBlocksFromDoc(replyBlocksToDoc(saved.blocks))).toEqual(blocks);
  const rendered = document.createElement("div"); rendered.innerHTML = blocksToHtml(saved.blocks);
  expect(rendered.querySelector("a")!.download).toBe(blocks[0]!.name);
  client.editReplyBlocks(handle, saved.handle, blocks, "test");
  expect(readThreads(client.doc)[0]!.replies[0]!.blocks[0]).toMatchObject({ kind: "file", asset, bytes: 3 });
  host.querySelector<HTMLElement>(".file-element")!.focus();
  editor.undo();
  expect(host.querySelector("a[download]")).toBeNull();
  editor.redo();
  expect(host.querySelector("a[download]")).not.toBeNull();
});

test("late uploads cannot write into a replacement draft", async () => {
  let finish!: (r: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(r => { finish = r; })));
  const { host, editor } = draft();
  choose(host, [new File(["abc"], "old.txt")]);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  editor.destroy(); editors.splice(editors.indexOf(editor), 1); host.replaceChildren();
  const next = createReplyEditor(host); editors.push(next);
  finish(new Response(JSON.stringify({ path: asset, bytes: 3 }), { status: 201 }));
  await new Promise(r => setTimeout(r, 0));
  expect(replyBlocksAreEmpty(replyBlocksFromDoc(next.doc))).toBe(true);
});

test("invalid receipts and oversized files never become elements; failures remain visible", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: "../secret", bytes: 3 }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const { host, editor } = draft(); choose(host, [new File(["abc"], "bad.txt")]);
  await vi.waitFor(() => expect(host.nextElementSibling!.querySelector('[role="alert"]')?.textContent).toContain("invalid file receipt"));
  expect(replyBlocksAreEmpty(replyBlocksFromDoc(editor.doc))).toBe(true);
  await expect(uploadFile("", new File([new Uint8Array(25 * 1024 * 1024 + 1)], "large.bin"))).rejects.toThrow("25 MiB");
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("untrusted file metadata cannot inject HTML or link outside record assets", () => {
  expect(fileCardHtml({ asset: "javascript:alert(1)", name: "x", bytes: 1 })).not.toContain("href");
  const card = document.createElement("div");
  card.innerHTML = fileCardHtml({ asset, name: '<img onerror="alert(1)">.txt', bytes: 0 });
  expect(card.querySelector("img")).toBeNull();
  expect(card.querySelector("a")!.download).toBe('<img onerror="alert(1)">.txt');
});


test("native departure waits for every queued upload and then permits the save gate", async () => {
  let finish!: (r: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(r => { finish = r; })));
  const { host } = draft();
  const allowed = () => window.dispatchEvent(new CustomEvent("colophon:prepare-rename", {cancelable: true}));
  expect(allowed()).toBe(true);
  choose(host, [new File(["abc"], "first.txt"), new File(["abc"], "second.txt")]);
  expect(allowed()).toBe(false); // also before the queue's first microtask
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  const first = finish;
  finish(new Response(JSON.stringify({path: asset, bytes: 3}), {status: 201}));
  await vi.waitFor(() => expect(finish).not.toBe(first));
  expect(allowed()).toBe(false);
  finish(new Response(JSON.stringify({path: asset, bytes: 3}), {status: 201}));
  await vi.waitFor(() => expect(allowed()).toBe(true));
  expect(host.querySelectorAll("a[download]")).toHaveLength(2);
});


test("the reply caret menu filters blocks, preserves its insertion point, and leaves no idle upload row", async () => {
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: asset, bytes: 3 }), { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
  const host = document.createElement("div"); document.body.append(host);
  const editor = createReplyEditor(host, doc(
    marker({ agent: "seed", counter: 0 }, "paragraph"), text({ agent: "seed", counter: 1 }, "First"),
    marker({ agent: "seed", counter: 6 }, "paragraph"), text({ agent: "seed", counter: 7 }, "Second"),
  ));
  editors.push(editor);
  const controls = host.nextElementSibling as HTMLElement;
  expect(controls.hidden).toBe(true);
  expect(controls.querySelector("button")).toBeNull();
  host.focus();
  const range = document.createRange(); range.setStart(host.querySelector("p")!.firstChild!, 2); range.collapse(true);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
  await vi.waitFor(() => expect(document.querySelector(".block-menu-plus")).not.toBeNull());
  (document.querySelector(".block-menu-plus") as HTMLButtonElement).click();
  const menu = document.querySelector('[role="menu"]')!;
  expect(menu.textContent).toContain("Attach file");
  expect(menu.textContent).not.toMatch(/Table|Question|Details/);
  const picker = vi.spyOn(controls.querySelector("input")!, "click").mockImplementation(() => {});
  (menu.querySelector('[data-shortcut-home="attach-file"]') as HTMLButtonElement).click();
  expect(picker).toHaveBeenCalledOnce();
  choose(host, [new File(["abc"], "here.txt")]);
  await vi.waitFor(() => expect(host.querySelector("a[download]")).not.toBeNull());
  expect(replyBlocksFromDoc(editor.doc).filter(block => block.text || block.kind === "file").map(block => block.kind === "file" ? block.name : block.text))
    .toEqual(["First", "here.txt", "Second"]);
  expect(controls.hidden).toBe(true);
  editor.undo();
  expect(host.querySelector("a[download]")).toBeNull();

  // The same shortcut is bound to this editor only, and does nothing in a hidden surface.
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "u", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  expect(picker).toHaveBeenCalledTimes(2);
  host.hidden = true;
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "u", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  expect(picker).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(document.querySelector(".block-menu-plus")).toBeNull());
});


test("an existing reply picker follows a renamed record address", async () => {
  const original = location.href;
  const upload = vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: asset, bytes: 3 }), { status: 201 }));
  vi.stubGlobal("fetch", upload);
  window.history.replaceState(null, "", "/before/zoom/");
  const { host } = draft();
  window.history.replaceState(null, "", "/after/zoom/");
  try {
    choose(host, [new File(["abc"], "notes.txt", { type: "text/plain" })]);
    await vi.waitFor(() => expect(host.querySelector("a[download]")).not.toBeNull());
    expect(String(upload.mock.calls[0]![0])).toContain("/after/zoom/file");
  } finally { window.history.replaceState(null, "", original); }
});
