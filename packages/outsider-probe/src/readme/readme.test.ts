// @vitest-environment jsdom
// Runs each example the README shows.
import { afterEach, expect, test, vi } from "vitest";
import { createEditor, fromHtml, markAt, serialize, type Editor } from "@zettel/editor";
import { fromMarkdown, kit, marks as defaultMarks } from "@zettel/kit";
import { createRelay } from "@zettel/sync/testing";
import { highlightDef } from "../definitions.js";
import { callout, createCalloutEditor, highlight } from "../index.js";
import { caret, select, shape, type } from "../harness.js";
import { start, save } from "./start.js";
import { save as saveCallout } from "./out.js";
import { toolbar } from "./toolbar.js";
import { pair } from "./two-editors.js";
import { sync } from "./sync.js";
import { makeExtendedEditor } from "./extensions.js";
import { syncWithPresence } from "./presence.js";

const editors: Editor[] = [];
const cleanups: (() => void)[] = [];
const box = (): HTMLElement => document.body.appendChild(document.createElement("div"));
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  for (const e of editors.splice(0)) e.destroy();
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

test("start: the editor mounts its starting document, and the document reads back as HTML and Markdown", () => {
  const el = box();
  const editor = start(el);
  editors.push(editor);
  expect(el.querySelector("h1")?.textContent).toBe("Notes");
  expect(save(editor)).toEqual({ html: "<h1>Notes</h1><p>Some <strong>bold</strong> text.</p>", markdown: "# Notes\n\nSome **bold** text.\n" });
  caret(el.querySelector("p")!, 0);
  type(el, "Typed. ");
  expect(save(editor).markdown).toBe("# Notes\n\nTyped. Some **bold** text.\n");
});

test("out: an editor with the callout and highlight writes them as HTML and as Markdown", () => {
  const doc = fromHtml('<p>A <mark data-color="pink">highlight</mark>.</p><aside class="callout" data-tone="warn"><p>Careful</p></aside>', { ...kit, views: [...kit.views, callout, highlight] });
  const editor = createCalloutEditor({ doc }).mount(box());
  editors.push(editor);
  const { html, markdown } = saveCallout(editor);
  expect(html).toContain('<mark data-color="pink">highlight</mark>');
  expect(html).toContain('<aside class="callout" data-tone="warn">');
  expect(html).not.toContain("<button"); // drawn as output, the callout has no tone button
  expect(editor.schema.block("callout")).toBeDefined();
  expect(markdown).toBe("A ==highlight==.\n\n> [!warn]\n> Careful\n");
});

test("two editors: each types, and both end at the same document", () => {
  const left = box(), right = box();
  const [a, b] = pair(left, right);
  editors.push(a, b);
  caret(left.querySelector("p")!, 0);
  type(left, "Left. ");
  caret(right.querySelector("p")!, "Left. One document.".length);
  type(right, " Right.");
  expect(shape(a)).toBe('paragraph "Left. One document. Right."');
  expect(shape(b)).toBe(shape(a));
  expect(right.innerHTML).toBe(left.innerHTML);
});

test("sync: two editors on one relay over sockets; an edit made while a socket is closed arrives when it opens again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const relay = createRelay();
  const sockets: FakeSocket[] = [];
  // A socket to the in-memory relay: it opens on a timer and closes when told.
  class FakeSocket {
    static readonly OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    private readonly connection = relay.connect((message) => this.onmessage?.({ data: message }));
    constructor(_url: string) {
      sockets.push(this);
      setTimeout(() => { this.readyState = FakeSocket.OPEN; this.onopen?.(); }, 0);
    }
    send(message: string): void { this.connection.receive(message); }
    close(): void { this.readyState = 3; this.connection.close(); this.onclose?.(); }
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  try {
    const left = box(), right = box();
    const a = createEditor({ ...kit, peer: "a", doc: fromMarkdown("One document.") }).mount(left);
    const b = createEditor({ ...kit, peer: "b", doc: fromMarkdown("One document.") }).mount(right);
    editors.push(a, b);
    cleanups.push(sync(a, "wss://relay.example/doc"), sync(b, "wss://relay.example/doc"));
    await vi.runAllTimersAsync();
    caret(left.querySelector("p")!, 0);
    type(left, "Left. ");
    await vi.runAllTimersAsync();
    expect(shape(b)).toBe('paragraph "Left. One document."');

    sockets[1]!.close(); // b's socket drops; b edits; the socket opens again a second later
    caret(right.querySelector("p")!, "Left. One document.".length);
    type(right, " Right.");
    await vi.runAllTimersAsync();
    expect(sockets).toHaveLength(3);
    expect(shape(a)).toBe('paragraph "Left. One document. Right."');
    expect(serialize(a.doc)).toBe(serialize(b.doc));
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test("toolbar: a button runs its command, shows as on inside the mark, and markAt reads the mark", async () => {
  const el = box(), bar = box();
  const editor = createCalloutEditor().mount(el);
  editors.push(editor);
  cleanups.push(toolbar(editor, bar));
  caret(el.querySelector("p")!, 0);
  type(el, "hello world");
  select(el.querySelector("p")!, 6, 11);
  const highlightButton = [...bar.querySelectorAll("button")].find((b) => b.textContent === "Highlight")!;
  const down = new MouseEvent("mousedown", { cancelable: true, bubbles: true });
  highlightButton.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  highlightButton.click();
  expect(el.querySelector("mark")?.textContent).toBe("world");
  expect(highlightButton.getAttribute("aria-pressed")).toBe("true");
  select(el.querySelector("p")!, 7, 9);
  expect(markAt(editor.state!, highlightDef)).toBe("yellow");
  select(el.querySelector("p")!, 0, 5);
  expect(markAt(editor.state!, highlightDef)).toBeUndefined();
  await new Promise((done) => setTimeout(done, 0)); // the selectionchange
  expect(highlightButton.getAttribute("aria-pressed")).toBe("false");
  select(el.querySelector("p")!, 6, 11);
  highlightButton.click();
  expect(el.querySelector("mark")).toBeNull();
  const boldButton = [...bar.querySelectorAll("button")].find((b) => b.textContent === "Bold")!;
  select(el.querySelector("p")!, 0, 5);
  boldButton.click();
  expect(el.querySelector("strong")?.textContent).toBe("hello");
  expect(boldButton.getAttribute("aria-pressed")).toBe("true");
  select(el.querySelector("p")!, 1, 4);
  expect(markAt(editor.state!, defaultMarks.bold)).toBe(true);
  select(el.querySelector("p")!, 3, 8);
  expect(markAt(editor.state!, defaultMarks.bold)).toBe(false);
});

test("extensions: makeExtendedEditor composes kit and calloutExtension", () => {
  const el = box();
  const editor = makeExtendedEditor(el);
  editors.push(editor);
  expect(editor.schema.block("callout")).toBeDefined();
  expect(editor.schema.mark("highlight")).toBeDefined();
});

test("presence: syncWithPresence multiplexes document edits and ephemeral presence over one relay", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  const relay = createRelay();
  class FakeSocket {
    static readonly OPEN = 1;
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    private readonly connection = relay.connect((message) => this.onmessage?.({ data: message }));
    constructor(_url: string) {
      setTimeout(() => { this.readyState = FakeSocket.OPEN; this.onopen?.(); }, 0);
    }
    send(message: string): void { this.connection.receive(message); }
    close(): void { this.readyState = 3; this.connection.close(); this.onclose?.(); }
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  try {
    const left = box(), overlay = box();
    const a = createEditor({ ...kit, peer: "a", doc: fromMarkdown("Hello.") }).mount(left);
    const b = createEditor({ ...kit, peer: "b", doc: fromMarkdown("Hello.") });
    editors.push(a, b);
    cleanups.push(
      syncWithPresence(a, overlay, "wss://relay.example/doc", { name: "Alice", color: "#2563eb" }),
      syncWithPresence(b, box(), "wss://relay.example/doc", { name: "Bob", color: "#d97706" }),
    );
    await vi.runAllTimersAsync();
    caret(left.querySelector("p")!, 0);
    type(left, "Hi ");
    await vi.runAllTimersAsync();
    expect(shape(b)).toBe('paragraph "Hi Hello."');
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
