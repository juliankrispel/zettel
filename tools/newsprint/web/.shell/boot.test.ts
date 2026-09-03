// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@zettel/collaboration";
import type { Editor } from "@zettel/editor";
import { doc, marker, pid, serialize, text, tx, spliceAt } from "@zettel/model";
import { beforeEach, expect, test, vi } from "vitest";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { bootShell, type ShellEventSource } from "./boot.ts";

const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/index.html"), "utf8");
const base = serialize(doc(
  marker(pid("seed", 0), "heading"),
  text(pid("seed", 1), "Routed heading"),
));

class FakeEvents implements ShellEventSource {
  readonly listeners = new Map<string, Set<EventListener>>();
  closed = false;

  addEventListener(type: string, listener: EventListener): void {
    const listeners = this.listeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  emit(type: string, data = ""): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new MessageEvent(type, { data }));
    }
  }

  close(): void { this.closed = true; }
}

const fakeEditor = (overrides: Partial<Editor> = {}): Editor => ({
  doc: doc(),
  isComposing: () => false,
  observeIds: () => {},
  setDoc: () => {},
  destroy: () => {},
  ...overrides,
} as Editor);

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), {
  status,
  headers: { "content-type": "application/json" },
});

const network = (opts: {
  readonly txns?: readonly { readonly name: string; readonly content: unknown }[];
  readonly posts?: { url: string; body: string }[];
} = {}): typeof fetch => vi.fn(async (input, init) => {
  const url = String(input);
  if (init?.method === "POST") {
    opts.posts?.push({ url, body: String(init.body) });
    return new Response("", { status: 201 });
  }
  if (url === "https://example.test/") {
    return json([{ name: "notes/demo", path: "/tmp/notes/demo.zettel", root: "/tmp" }]);
  }
  if (url === "https://example.test/notes/demo/doc") return json({ base: JSON.parse(base), txns: [] });
  if (url === "https://example.test/notes/demo/txns") return json({ txns: opts.txns ?? [] });
  return new Response("missing", { status: 404 });
}) as typeof fetch;

const setup = (): void => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.replaceWith(document.importNode(parsed.documentElement, true));
};

beforeEach(setup);

test("missing or blank seat refuses before fetching or mounting", async () => {
  const doFetch = network();
  const createMount = vi.fn((_session: EditorMountSession): EditorMount => vi.fn());

  await bootShell(createMount, {
    document,
    url: new URL("https://example.test/notes/demo/.shell/?as=%20%20"),
    fetch: doFetch,
    openEventSource: () => new FakeEvents(),
  });

  expect(doFetch).not.toHaveBeenCalled();
  expect(createMount).not.toHaveBeenCalled();
  expect(document.querySelector("#refusal")?.textContent).toMatch(/seat/i);
  expect(document.querySelector("[contenteditable]")) .toBeNull();
});

test("mounts the loaded Doc once through the injected seam and posts its commits", async () => {
  const posts: { url: string; body: string }[] = [];
  const stream = new FakeEvents();
  const mounted: { record?: unknown; element?: HTMLElement; callbacks?: Parameters<EditorMount>[2] } = {};
  let session: EditorMountSession | undefined;
  const editor = fakeEditor();
  const mount: EditorMount = vi.fn((record, element, callbacks) => {
    mounted.record = record;
    mounted.element = element;
    mounted.callbacks = callbacks;
    element.innerHTML = '<h1 data-z="heading">Rendered title</h1>';
    return editor;
  });
  const createMount = vi.fn((value: EditorMountSession): EditorMount => {
    session = value;
    return mount;
  });

  const shell = await bootShell(createMount, {
    document,
    url: new URL("https://example.test/notes/demo/.shell/?as=cc%2Fshell"),
    fetch: network({ posts }),
    openEventSource: () => stream,
  });

  expect(createMount).toHaveBeenCalledOnce();
  expect(session?.agent).toBe("cc/shell");
  expect(mount).toHaveBeenCalledOnce();
  expect(mounted.record).toBe(shell?.client.doc);
  expect(mounted.element).toBe(document.getElementById("editor"));
  expect(mounted.callbacks).toEqual({
    onCommit: expect.any(Function),
    onPassageArrival: expect.any(Function),
    onRefusal: expect.any(Function),
  });
  expect(document.getElementById("record-name")?.textContent).toBe("Rendered title");
  expect(document.getElementById("record-path")?.textContent).toBe("/tmp/notes/demo.zettel");
  expect(document.getElementById("seat-value")?.textContent).toBe("cc/shell");
  expect(document.querySelector(".seat-marker")?.getAttribute("data-seat-kind")).toBe("agent");
  expect(document.getElementById("boot-status")?.hidden).toBe(true);

  const id = session!.alloc!.alloc(1)[0]!;
  mounted.callbacks!.onCommit(
    tx({ agent: "cc/shell", origin: "test" }, spliceAt(shell!.client.doc, 0, 0, [text(id, "x")])),
    { origin: "dispatch" },
  );
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.url).toMatch(/^https:\/\/example\.test\/notes\/demo\/txn\?name=cc%2Fshell\./);
  expect(JSON.parse(posts[0]!.body)).toMatchObject({ agent: "cc/shell", meta: { door: "editor/dispatch" } });
});

test("integrates peer refresh immediately but defers repaint until composition ends", async () => {
  const remote = new Client("peer", base).insertText(2, "!", "test/peer");
  const stream = new FakeEvents();
  let composing = true;
  const observed: unknown[] = [];
  const painted: unknown[] = [];
  const editor = fakeEditor({
    isComposing: () => composing,
    observeIds: (txn, opts) => { observed.push({ txn, opts }); },
    setDoc: (next) => { painted.push(next); },
  });
  const mount: EditorMount = () => editor;

  const shell = await bootShell(() => mount, {
    document,
    url: new URL("https://example.test/notes/demo/.shell/?as=cc%2Fshell"),
    fetch: network({ txns: [{ name: remote.name, content: JSON.parse(remote.json) }] }),
    openEventSource: () => stream,
  });

  stream.emit("txn", JSON.stringify({ name: remote.name }));
  await vi.waitFor(() => expect(shell?.client.files()).toHaveLength(1));
  expect(observed).toHaveLength(1);
  expect(painted).toHaveLength(0);

  composing = false;
  document.getElementById("editor")!.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  expect(painted).toEqual([shell?.client.doc]);
});

test("a failed mount leaves the document non-editable and raises the refusal", async () => {
  const mount: EditorMount = (_record, element) => {
    element.contentEditable = "true";
    throw new Error("mount broke");
  };

  await bootShell(() => mount, {
    document,
    url: new URL("https://example.test/notes/demo/.shell/?as=julian"),
    fetch: network(),
    openEventSource: () => new FakeEvents(),
  });

  expect(document.querySelector("[contenteditable]")) .toBeNull();
  expect(document.querySelector("#refusal")?.textContent).toMatch(/mount broke/i);
  expect(document.getElementById("boot-status")?.hidden).toBe(false);
});

test("Back is absent without prior history and calls the injected history when available", async () => {
  const emptyHistory = { length: 1, back: vi.fn() };
  const first = await bootShell(() => () => fakeEditor(), {
    document,
    url: new URL("https://example.test/notes/demo/.shell/?as=julian"),
    fetch: network(),
    openEventSource: () => new FakeEvents(),
    history: emptyHistory,
  });
  expect((document.getElementById("go-back") as HTMLButtonElement).hidden).toBe(true);
  first?.destroy();

  setup();
  const availableHistory = { length: 2, back: vi.fn() };
  const second = await bootShell(() => () => fakeEditor(), {
    document,
    url: new URL("https://example.test/notes/demo/.shell/?as=julian"),
    fetch: network(),
    openEventSource: () => new FakeEvents(),
    history: availableHistory,
  });
  const back = document.getElementById("go-back") as HTMLButtonElement;
  expect(back.hidden).toBe(false);
  back.click();
  expect(availableHistory.back).toHaveBeenCalledOnce();
  second?.destroy();
});
