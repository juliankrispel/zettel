// @vitest-environment jsdom
import { Client } from "@zettel/collaboration";
import type { Editor } from "@zettel/editor";
import { doc, marker, pid, serialize, serializePositionId, text, type Allocator, type Op } from "@zettel/model";
import { beforeEach, expect, test, vi } from "vitest";
import { classFor } from "../thread-class.ts";
import { mountShellLinks, recordLinkCompletionAt, type ShellLinks } from "./links.ts";

const index = {
  docs: [
    { name: "margin", path: "/tmp/margin.zettel", root: "/tmp", seat: null, active: null },
    { name: "notes/other", title: "Other", path: "/tmp/notes/other.zettel", root: "/tmp", seat: null, active: null },
  ],
};

const allocator = (): Allocator => {
  let next = 100;
  return {
    agent: "cc/shell",
    alloc: (count) => Array.from({ length: count }, () => pid("cc/shell", next++)),
    observe: () => {},
  };
};

const shellDom = (): void => {
  document.body.innerHTML = `
    <div id="record-link-offer" hidden></div>
    <main><div id="editor"></div><aside id="margin"></aside></main>
    <div id="record-link-completion" hidden></div>
    <div id="passage-link-tools" hidden><button id="copy-passage-link">Copy passage link</button><span id="passage-link-status"></span></div>
    <div id="backlinks-foot-host"></div>`;
  history.replaceState({}, "", "/margin/?as=cc%2Fshell");
};

const fakeEditor = (record = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "body")), overrides: Partial<Editor> = {}): Editor => ({
  agent: "cc/shell",
  doc: record,
  selectionOffsets: () => null,
  isComposing: () => false,
  refresh: () => {},
  resolveBlockHandle: () => null,
  dispatch: () => {},
  destroy: () => {},
  ...overrides,
} as Editor);

const mount = (editor: Editor, over: Partial<Parameters<typeof mountShellLinks>[0]> = {}): ShellLinks => mountShellLinks({
  page: document,
  win: window,
  editor,
  alloc: allocator(),
  recordBase: "https://example.test/margin",
  seat: "cc/shell",
  shelf: () => index,
  fetch: vi.fn(async () => new Response(JSON.stringify({ backlinks: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as typeof fetch,
  followRecord: () => {},
  clickRecord: () => false,
  followPassage: () => {},
  openThread: () => {},
  birthReceipt: () => {},
  invalidateShelf: () => {},
  ...over,
});

beforeEach(shellDom);

test("completion locates the unfinished [[ query in record coordinates", () => {
  const prose = "See [[mar";
  const editor = fakeEditor(doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), prose)), {
    selectionOffsets: () => ({ from: 1 + prose.length, to: 1 + prose.length }),
  });
  expect(recordLinkCompletionAt(editor)).toEqual({ from: 5, to: 10, query: "mar" });
});

test("resolved names hop in-shell and dangling names create only after the explicit offer act", async () => {
  const editorHost = document.getElementById("editor")!;
  editorHost.innerHTML = '<p><span class="record-link">[[margin]]</span> <span class="record-link-dangling">[[fresh]]</span></p>';
  const follow = vi.fn();
  const receipt = vi.fn();
  const invalidate = vi.fn();
  const doFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify(
    init?.method === "POST" ? { name: "fresh", keyNote: "Keep the key." } : { backlinks: [] },
  ), { status: init?.method === "POST" ? 201 : 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  const links = mount(fakeEditor(), {
    fetch: doFetch,
    followRecord: follow,
    birthReceipt: receipt,
    invalidateShelf: invalidate,
  });

  const resolved = editorHost.querySelector<HTMLElement>(".record-link")!;
  const dangling = editorHost.querySelector<HTMLElement>(".record-link-dangling")!;
  expect(resolved.getAttribute("role")).toBe("link");
  expect(dangling.getAttribute("role")).toBe("button");
  resolved.click();
  expect(follow).toHaveBeenCalledWith("margin");
  dangling.click();
  expect(doFetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
  expect(document.getElementById("record-link-offer")?.textContent).toContain("Nothing is created until you choose Create record");

  [...document.querySelectorAll("button")].find((button) => button.textContent === "Create record")!.click();
  await vi.waitFor(() => expect(follow).toHaveBeenCalledWith("fresh"));
  expect(receipt).toHaveBeenCalledWith("fresh", "Keep the key.");
  expect(invalidate).toHaveBeenCalledOnce();
  links.destroy();
});

test("completion inserts the shelf's current name as syntax the shared scanner understands", () => {
  const prose = "See [[oth";
  const dispatched: Op[] = [];
  const editor = fakeEditor(doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), prose)), {
    selectionOffsets: () => ({ from: 1 + prose.length, to: 1 + prose.length }),
    dispatch: (op) => { dispatched.push(...(Array.isArray(op) ? op : [op]) as Op[]); },
  });
  const links = mount(editor);
  document.getElementById("editor")!.dispatchEvent(new InputEvent("input", { bubbles: true }));
  const option = [...document.querySelectorAll<HTMLButtonElement>("#record-link-completion button")]
    .find((button) => button.textContent === "Other")!;
  option.click();
  expect(dispatched).toHaveLength(1);
  expect((dispatched[0] as { insert?: { content?: readonly { text?: string }[] } }).insert?.content?.[0]?.text)
    .toBe("[[notes/other]]");
  links.destroy();
});

test("an opened anchored thread follows its block passage and the fragment exposes copy", async () => {
  const base = serialize(doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "threaded prose")));
  const client = new Client("julian", base);
  const handle = client.comment(1, 9, "test", 1_785_000_000_000).handle;
  const blockHandle = serializePositionId(pid("seed", 0));
  const editorHost = document.getElementById("editor")!;
  editorHost.innerHTML = `<p><span class="${classFor(handle)}">threaded</span></p>`;
  const followPassage = vi.fn();
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const links = mount(fakeEditor(client.doc, {
    resolveBlockHandle: (token) => token === blockHandle ? { position: 0, exact: true } : null,
  }), { followPassage });

  const row = document.createElement("button");
  row.dataset["thread"] = handle;
  row.setAttribute("aria-expanded", "true");
  document.getElementById("margin")!.append(row);
  await vi.waitFor(() => expect(followPassage).toHaveBeenCalledWith(blockHandle));

  const pointer = new MouseEvent("pointerover", { bubbles: true });
  Object.defineProperty(pointer, "pointerType", { value: "mouse" });
  editorHost.querySelector("span")!.dispatchEvent(pointer);
  expect(document.querySelector(".anchor-preview")?.textContent).toContain("No turns yet");

  history.replaceState(history.state, "", `/margin/?as=cc%2Fshell#${encodeURIComponent(blockHandle)}`);
  links.syncPassage();
  expect(document.getElementById("passage-link-tools")?.hidden).toBe(false);
  (document.getElementById("copy-passage-link") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(document.getElementById("passage-link-status")?.textContent).toBe("Passage link copied."));
  expect(writeText).toHaveBeenCalledWith(location.href);
  links.destroy();
});

// FIX C (2026-09-08 owner findings): at Level 2 the zoom page's own mark IS the door -- a click
// zooms to the conversation -- so a hovercard previewing the same thread and offering "Open
// thread" is duplicate chrome, and it was observed painting ON TOP of the conversation's first
// turn. `anchorPreview` defaults to true (undefined behaves identically to `true`, which is the
// classic-shell test just above, unchanged and still passing with no override) so the classic
// page is untouched by construction; the zoom page opts out explicitly.
test("anchorPreview: false suppresses the hovercard entirely -- no listener is even attached", async () => {
  const base = serialize(doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "threaded prose")));
  const client = new Client("julian", base);
  const handle = client.comment(1, 9, "test", 1_785_000_000_000).handle;
  const editorHost = document.getElementById("editor")!;
  editorHost.innerHTML = `<p><span class="${classFor(handle)}">threaded</span></p>`;
  const links = mount(fakeEditor(client.doc), { anchorPreview: false });

  const pointer = new MouseEvent("pointerover", { bubbles: true });
  Object.defineProperty(pointer, "pointerType", { value: "mouse" });
  editorHost.querySelector("span")!.dispatchEvent(pointer);
  expect(document.querySelector(".anchor-preview")).toBeNull();
  links.destroy();
});
