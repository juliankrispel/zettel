import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { affordances, type Annotation } from "@zettel/marginalia";
import { buildPanelBody, type PanelHandlers, type PanelOpts } from "./panel.ts";

// Mirrors rail.test.ts's / region-editors.test.ts's installDom pattern: one shared jsdom
// realm for the whole file, reset per test via document.body.innerHTML.
let dom: JSDOM | undefined;
const installDom = (): void => {
  if (dom) return;
  dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  for (const key of Object.getOwnPropertyNames(dom.window)) {
    if (!(key in globalThis)) (globalThis as any)[key] = (dom.window as any)[key];
  }
  (globalThis as any).document = dom.window.document;
};

const noopHandlers: PanelHandlers = { onReply: () => {}, onResolve: () => {}, onRetract: () => {}, onReact: () => {}, onEditBody: () => {} };
const opts: PanelOpts = { agent: "julian", replyTimes: new Map() };

const comment: Annotation = {
  type: "comment",
  handle: "3.jA",
  resolved: false,
  deleted: false,
  replies: [
    // "4.c2Ft" = serializePositionId({ agent: "sam", counter: 4 }) -- panel.ts's replyKey
    // round-trips a reply's handle through parsePositionId, so this must be a REAL canonical
    // token (unlike rail.test.ts's fixtures, which buildSlip never parses).
    { author: "sam", handle: "4.c2Ft", text: "hi there", blocks: [{ text: "hi there", marks: [] }], reactions: [], deleted: false },
  ],
  reactions: [{ emoji: "👍", count: 1, agents: ["sam"] }],
  anchor: { from: 0, to: 5 },
  anchorText: "hello",
  affordances: affordances("comment"),
};

const gloss: Annotation = {
  type: "gloss",
  handle: "9.jA",
  variant: "gloss",
  anchor: { from: 10, to: 15 },
  anchorText: "world",
  bodyText: "a note about world",
  deleted: false,
  affordances: affordances("gloss"),
};

// THE DECISIVE test (task-2.3-facts.md's "the panel test fixes the architecture"): the panel
// is the full actionable surface. A comment panel has both a reply input and a reaction row;
// a gloss panel has neither -- gated on affordances("gloss").reply/.react, not field-sniffing.
test("a comment panel has a reply input and a reaction row", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  assert.ok(el.querySelector("input"), "comment panel has a reply input");
  assert.ok(el.querySelector(".rx-row"), "comment panel has a reaction row");
});

test("a gloss panel has NO reply input and NO reaction row, but has a Retract", () => {
  installDom();
  const el = buildPanelBody(gloss, opts, noopHandlers);
  assert.equal(el.querySelector("input"), null, "gloss panel has no reply input (affordances(\"gloss\").reply === false)");
  assert.equal(el.querySelector(".rx-row"), null, "gloss panel has no reaction row (affordances(\"gloss\").react === false)");
  const retract = [...el.querySelectorAll("button")].find((b) => b.textContent === "retract");
  assert.ok(retract, "gloss panel has a retract button");
});

test("a comment panel renders the excerpt, each reply's author/text, and a resolve + retract row", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  assert.equal(el.querySelector(".panel-excerpt")?.textContent, "hello");
  assert.equal(el.querySelector(".panel-excerpt")?.classList.contains("orphan"), false);
  assert.equal(el.querySelector(".panel-meta")?.textContent, "sam", "no claimed time known -- author only (seam-demo behavior)");
  assert.equal(el.querySelector(".panel-para")?.textContent, "hi there");
  const buttons = [...el.querySelectorAll("button")].map((b) => b.textContent);
  assert.ok(buttons.includes("resolve"), "comment panel has a resolve button");
  assert.ok(buttons.includes("retract"), "comment panel has a retract button");
});

test("an orphan comment (anchor text since deleted) shows the orphan excerpt", () => {
  installDom();
  const orphan: Annotation = { ...comment, anchor: null, anchorText: "" };
  const el = buildPanelBody(orphan, opts, noopHandlers);
  const excerpt = el.querySelector(".panel-excerpt");
  assert.equal(excerpt?.textContent, "(commented text deleted)");
  assert.ok(excerpt?.classList.contains("orphan"));
});

test("a deleted reply shows 'retracted by <agent>' struck through, no reaction row of its own hidden", () => {
  installDom();
  const withDeletedReply: Annotation = {
    ...comment,
    replies: [{ author: "sam", handle: "4.c2Ft", text: "gone", blocks: [], reactions: [], deleted: true, deletedBy: "julian" }],
  };
  const el = buildPanelBody(withDeletedReply, opts, noopHandlers);
  const reply = el.querySelector(".panel-reply");
  assert.ok(reply?.classList.contains("deleted"));
  assert.equal(reply?.querySelector(".panel-meta")?.textContent, "sam · retracted by julian");
});

test("the gloss panel renders the gloss body read-only", () => {
  installDom();
  const el = buildPanelBody(gloss, opts, noopHandlers);
  assert.equal(el.querySelector(".panel-body")?.textContent, "a note about world");
});

// Task 2.4 (SPIKE, Path B): editing the gloss body + saving fires onEditBody(handle, newText)
// -- proving the panel's editable surface wires through to the path-scoped builder without
// panel.ts importing client/commitLocal itself.
test("editing + saving a gloss body invokes onEditBody with (handle, newText)", () => {
  installDom();
  let edited: { handle: string; newText: string } | null = null;
  const el = buildPanelBody(gloss, opts, { ...noopHandlers, onEditBody: (handle, newText) => { edited = { handle, newText }; } });
  const editBtn = [...el.querySelectorAll("button")].find((b) => b.textContent === "edit")!;
  assert.ok(editBtn, "gloss panel has an edit button (affordances(\"gloss\").editBody === true)");
  editBtn.dispatchEvent(new (dom!.window as any).MouseEvent("click"));

  const textarea = el.querySelector("textarea") as HTMLTextAreaElement;
  assert.ok(textarea, "clicking edit swaps in a textarea");
  assert.equal(textarea.value, gloss.bodyText, "textarea is seeded with the current body text");
  textarea.value = "an updated note";
  const saveBtn = [...el.querySelectorAll("button")].find((b) => b.textContent === "save")!;
  saveBtn.dispatchEvent(new (dom!.window as any).MouseEvent("click"));

  assert.deepEqual(edited, { handle: gloss.handle, newText: "an updated note" });
});

// The affordance gate (binding, task-2.4-facts.md): a COMMENT panel must NEVER get a body
// editor, even though buildPanelBody always receives a fully-populated PanelHandlers
// (including onEditBody) -- absence of the "edit" button/textarea is structural, not just
// unwired, since the comment branch never calls glossBodyEditor at all.
test("a comment panel has NO body editor (no edit button, no textarea)", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  assert.equal([...el.querySelectorAll("button")].some((b) => b.textContent === "edit"), false, "no edit button on a comment panel");
  assert.equal(el.querySelector("textarea"), null, "no textarea on a comment panel");
  assert.equal(el.querySelector(".panel-body"), null, "no gloss-style body div on a comment panel either");
});

test("clicking retract on a gloss panel invokes onRetract", () => {
  installDom();
  let retracted = false;
  const el = buildPanelBody(gloss, opts, { ...noopHandlers, onRetract: () => { retracted = true; } });
  const btn = [...el.querySelectorAll("button")].find((b) => b.textContent === "retract")!;
  btn.dispatchEvent(new (dom!.window as any).MouseEvent("click"));
  assert.equal(retracted, true);
});

test("pressing Enter in the reply input with text invokes onReply and clears the field", () => {
  installDom();
  let replied: string | null = null;
  const el = buildPanelBody(comment, opts, { ...noopHandlers, onReply: (text) => { replied = text; } });
  const input = el.querySelector("input") as HTMLInputElement;
  input.value = "a reply";
  input.dispatchEvent(new (dom!.window as any).KeyboardEvent("keydown", { key: "Enter" }));
  assert.equal(replied, "a reply");
  assert.equal(input.value, "");
});
