// @vitest-environment jsdom
// tools/newsprint/web/surfaces.test.ts
import { beforeEach, expect, test } from "vitest";
import {
  DOCUMENT_FEATURES, REPLY_FEATURES, SURFACE_ATTR, registerSurface,
  registeredSurfaceCount, resetSurfaceRegistry, surfaceAt,
} from "./surfaces.ts";

beforeEach(() => { resetSurfaceRegistry(); document.body.replaceChildren(); });

const hostIn = (): HTMLElement => {
  const el = document.createElement("div");
  document.body.append(el);
  return el;
};

test("REPLY_FEATURES has no headings, no comment, no image; DOCUMENT_FEATURES has all three", () => {
  for (const h of ["heading", "heading-2", "heading-3"] as const) {
    expect(REPLY_FEATURES.blocks.has(h), `reply must not offer ${h}`).toBe(false);
    expect(DOCUMENT_FEATURES.blocks.has(h)).toBe(true);
  }
  expect(REPLY_FEATURES.comment).toBe(false);
  expect(REPLY_FEATURES.image).toBe(false);
  expect(DOCUMENT_FEATURES.comment).toBe(true);
  expect(DOCUMENT_FEATURES.image).toBe(true);
  expect(DOCUMENT_FEATURES.blocks.has("details")).toBe(true);
  expect(REPLY_FEATURES.blocks.has("details"), "reply records cannot keep nested details blocks").toBe(false);
});

// OPENED 2026-08-07: the reply format (`InlinePara.kind: ReplyBlockKind`, Task 1) can now keep
// a block, so the guess that shipped as an empty `blocks` set (0b3d770 -- "it gains the
// gestures, and the record cannot hold the result") is no longer necessary. This is a READING of
// what the format accepts, not a judgement about what a composer should offer -- headings stay
// out on principle (R-1, an outline is the document's vocabulary, not a turn's), and images stay
// out on scope, not principle.
test("REPLY_FEATURES.blocks is exactly what the reply format accepts", () => {
  expect([...REPLY_FEATURES.blocks].sort())
    .toEqual(["blockquote", "code-block", "list", "ordered-list", "todo-list"].sort());
  expect(REPLY_FEATURES.blocks.has("heading"), "R-1: headings are outline vocabulary").toBe(false);
  expect(REPLY_FEATURES.image, "R-1: images are out as SCOPE, not principle").toBe(false);
});

// Inline marks are unaffected: they ARE representable -- `InlinePara.spans` carries them, and
// they round-trip through the record intact (gated in writes.test.ts).
test("the reply keeps every inline mark", () => {
  for (const m of ["bold", "italic", "underline", "strikethrough", "code", "link"] as const) {
    expect(REPLY_FEATURES.marks.has(m), `reply must offer ${m}`).toBe(true);
  }
});

test("surfaceAt routes a node to the surface whose host contains it", () => {
  const docHost = hostIn();
  const replyHost = hostIn();
  registerSurface({ host: docHost, editor: () => null, features: DOCUMENT_FEATURES });
  registerSurface({ host: replyHost, editor: () => null, features: REPLY_FEATURES });

  const inner = document.createElement("span");
  replyHost.append(inner);

  expect(surfaceAt(inner)?.features).toBe(REPLY_FEATURES);
  expect(surfaceAt(docHost)?.features).toBe(DOCUMENT_FEATURES);
  expect(surfaceAt(document.body)).toBe(null);
  expect(surfaceAt(null)).toBe(null);
});

// A text node is what `document.activeElement`-adjacent walks hand you in practice once a
// caret is involved, so the walk must start from its parent rather than give up.
test("surfaceAt resolves a text node through its parent", () => {
  const host = hostIn();
  registerSurface({ host, editor: () => null, features: REPLY_FEATURES });
  const textNode = document.createTextNode("typed");
  host.append(textNode);
  expect(surfaceAt(textNode)?.features).toBe(REPLY_FEATURES);
});

// PIN 2. The floating toolbar's shell is appended to host.parentElement -- OUTSIDE the host.
// Its buttons preventDefault on mousedown so focus never leaves, but the link form's <input>
// deliberately takes focus. Without attribution, a chord typed while that input holds focus
// resolves to NO surface and goes dead.
test("a node inside a stamped toolbar shell attributes to the surface it serves", () => {
  const host = hostIn();
  const handle = registerSurface({ host, editor: () => null, features: REPLY_FEATURES });

  const shell = document.createElement("div"); // sibling of host, as the real toolbar is
  shell.setAttribute(SURFACE_ATTR, handle.id);
  document.body.append(shell);
  const linkInput = document.createElement("input");
  shell.append(linkInput);

  expect(surfaceAt(linkInput)?.features).toBe(REPLY_FEATURES);
});

// A stamp naming a surface that has since unregistered must not resurrect it.
test("a stale stamp resolves to nothing rather than a dead surface", () => {
  const host = hostIn();
  const handle = registerSurface({ host, editor: () => null, features: REPLY_FEATURES });
  const shell = document.createElement("div");
  shell.setAttribute(SURFACE_ATTR, handle.id);
  document.body.append(shell);
  handle.unregister();
  expect(surfaceAt(shell)).toBe(null);
});

test("an unregistered surface stops answering, and the count returns to zero", () => {
  const host = hostIn();
  const handle = registerSurface({ host, editor: () => null, features: REPLY_FEATURES });
  expect(registeredSurfaceCount()).toBe(1);
  handle.unregister();
  expect(surfaceAt(host)).toBe(null);
  expect(registeredSurfaceCount()).toBe(0);
});

test("innermost registered surface wins when hosts nest", () => {
  const outer = hostIn();
  const inner = document.createElement("div");
  outer.append(inner);
  registerSurface({ host: outer, editor: () => null, features: DOCUMENT_FEATURES });
  registerSurface({ host: inner, editor: () => null, features: REPLY_FEATURES });
  const leaf = document.createElement("span");
  inner.append(leaf);
  expect(surfaceAt(leaf)?.features).toBe(REPLY_FEATURES);
});

// The registry entry holds a GETTER, not a captured editor: the composer destroys and
// rebuilds its draft editor on every thread switch, and a captured value would keep
// answering with the destroyed one.
test("the surface reports whatever its editor getter currently returns", () => {
  const host = hostIn();
  let current: unknown = { name: "first" };
  registerSurface({ host, editor: () => current as never, features: REPLY_FEATURES });
  expect(surfaceAt(host)?.editor()).toBe(current);
  current = { name: "second" };
  expect(surfaceAt(host)?.editor()).toBe(current);
});
