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
test("a comment panel has a reply composer and a reaction row", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  assert.ok(el.querySelector("textarea.reply-input"), "comment panel has a reply composer");
  assert.ok(el.querySelector(".rx-row"), "comment panel has a reaction row");
});

test("a gloss panel has NO reply composer and NO reaction row, but has a Retract", () => {
  installDom();
  const el = buildPanelBody(gloss, opts, noopHandlers);
  assert.equal(el.querySelector(".reply-input"), null, "gloss panel has no reply composer (affordances(\"gloss\").reply === false)");
  assert.equal(el.querySelector(".reply-hint"), null, "...and so no composer hint either");
  assert.equal(el.querySelector(".rx-row"), null, "gloss panel has no reaction row (affordances(\"gloss\").react === false)");
  const retract = [...el.querySelectorAll("button")].find((b) => b.textContent === "retract");
  assert.ok(retract, "gloss panel has a retract button");
});

test("a comment panel renders the excerpt, each reply's author/text, and resolve + retract actions", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  assert.equal(el.querySelector(".panel-excerpt")?.textContent, "hello");
  assert.equal(el.querySelector(".panel-excerpt")?.classList.contains("orphan"), false);
  assert.equal(el.querySelector(".panel-who")?.textContent, "sam");
  assert.equal(el.querySelector(".panel-when")?.textContent, "", "no claimed time known -- the corner span renders empty");
  assert.equal(el.querySelector(".panel-para")?.textContent, "hi there");
  const buttons = [...el.querySelectorAll("button")].map((b) => b.textContent);
  assert.ok(buttons.includes("resolve"), "comment panel has a resolve action");
  assert.ok(buttons.includes("retract"), "comment panel has a retract action");
});

// ---- the two registers (brief Finding 3) -----------------------------------------------------
//
// THE PIN for Finding 3: "resolve wears the submit button's clothes" was a POSITION as much as a
// style -- resolve sat directly beneath the reply input, the only button there, in the exact seat
// of "send". Asserting the class alone would not catch a regression that moved it back; this
// asserts the separation itself, in DOM order and by adjacency.
test("THE PIN: lifecycle actions are never adjacent to the composer, and precede it", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  const lifecycle = el.querySelector(".panel-lifecycle");
  const composer = el.querySelector(".reply-composer");
  assert.ok(lifecycle, "resolve/retract live in their own lifecycle row");
  assert.ok(composer, "the composer is its own element");
  assert.equal(
    lifecycle!.compareDocumentPosition(composer!) & 4 /* DOCUMENT_POSITION_FOLLOWING */, 4,
    "the lifecycle row comes FIRST (the panel's header region), the composer LAST",
  );
  assert.equal(composer!.nextElementSibling, null, "the composer is LAST -- nothing is parked in the send seat beneath it");
  const above = composer!.previousElementSibling!;
  assert.equal(above.classList.contains("panel-lifecycle"), false, "the element above the composer is not the lifecycle row");
  assert.equal([...above.querySelectorAll("button")].some((b) => b.textContent === "resolve" || b.textContent === "retract"), false,
    "and it holds no lifecycle action either -- 'adjacent' includes the row directly above");
  for (const b of [...composer!.querySelectorAll("button")]) {
    assert.ok(b.textContent !== "resolve" && b.textContent !== "retract", `no lifecycle action inside the composer (found ${b.textContent})`);
  }
});

test("lifecycle actions wear the apparatus register (.text-action), not a stock button", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  const actions = [...el.querySelectorAll(".panel-lifecycle button")];
  assert.deepEqual(actions.map((b) => b.textContent), ["resolve", "retract"]);
  for (const b of actions) assert.ok(b.classList.contains("text-action"), `${b.textContent} carries .text-action`);
});

test("clicking resolve / retract from the lifecycle row still invokes their handlers", () => {
  installDom();
  let resolved = false, retracted = false;
  const el = buildPanelBody(comment, opts, { ...noopHandlers, onResolve: () => { resolved = true; }, onRetract: () => { retracted = true; } });
  for (const b of [...el.querySelectorAll(".panel-lifecycle button")]) b.dispatchEvent(new (dom!.window as any).MouseEvent("click"));
  assert.deepEqual({ resolved, retracted }, { resolved: true, retracted: true });
});

// A gloss has no `resolve` (affordances("gloss").resolve === false), so its lifecycle row carries
// retract alone -- and it must still be the header row, not a button trailing the body editor.
test("a gloss's retract lives in the same lifecycle row, and it holds retract alone", () => {
  installDom();
  const el = buildPanelBody(gloss, opts, noopHandlers);
  const actions = [...el.querySelectorAll(".panel-lifecycle button")];
  assert.deepEqual(actions.map((b) => b.textContent), ["retract"]);
  assert.equal(el.querySelector(".panel-lifecycle")!.previousElementSibling, null, "the lifecycle row is the panel's first element");
});

test("an orphan comment (anchor text since deleted) shows the orphan excerpt", () => {
  installDom();
  const orphan: Annotation = { ...comment, anchor: null, anchorText: "" };
  const el = buildPanelBody(orphan, opts, noopHandlers);
  const excerpt = el.querySelector(".panel-excerpt");
  assert.equal(excerpt?.textContent, "(commented text deleted)");
  assert.ok(excerpt?.classList.contains("orphan"));
});

test("a deleted reply is marked .deleted and its meta shows 'retracted by <agent>'", () => {
  installDom();
  const withDeletedReply: Annotation = {
    ...comment,
    replies: [{ author: "sam", handle: "4.c2Ft", text: "gone", blocks: [], reactions: [], deleted: true, deletedBy: "julian" }],
  };
  const el = buildPanelBody(withDeletedReply, opts, noopHandlers);
  const reply = el.querySelector(".panel-reply");
  assert.ok(reply?.classList.contains("deleted"));
  // Attribution A renders the meta as two sibling spans (author + corner note) with no separator
  // text node between them, so assert each span rather than the joined textContent.
  assert.equal(reply?.querySelector(".panel-who")?.textContent, "sam");
  assert.equal(reply?.querySelector(".panel-when")?.textContent, "retracted by julian");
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
// (including onEditBody) -- absence of the "edit" button/body textarea is structural, not just
// unwired, since the comment branch never calls glossBodyEditor at all. Note the assertion is on
// `textarea.panel-body-edit`, not on `textarea`: a comment panel now legitimately carries ONE
// textarea, the reply composer, so the bare-tag form would pass for the wrong reason.
test("a comment panel has NO body editor (no edit button, no .panel-body-edit textarea)", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  assert.equal([...el.querySelectorAll("button")].some((b) => b.textContent === "edit"), false, "no edit button on a comment panel");
  assert.equal(el.querySelector("textarea.panel-body-edit"), null, "no body editor on a comment panel");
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

// Requirement C / Test 3 (create-and-edit in ONE gesture): a freshly-created gloss (empty
// bodyText, `startEditingBody: true`) must render its body editor ALREADY in edit mode -- no
// read-only view + "edit" button to click through first. main.ts's own job (querying
// `#panelBody textarea.panel-body-edit` and calling `.focus()` after `renderPanel()` has
// inserted the node) is mirrored here: `.focus()` only works once the node is attached to
// `document`, so this test appends `el` before focusing, exactly like main.ts must.
test("Test 3: startEditingBody opens a freshly-created gloss's body editor already in edit mode, with an empty, focusable textarea", () => {
  installDom();
  const freshGloss: Annotation = { ...gloss, bodyText: "" };
  const el = buildPanelBody(freshGloss, { ...opts, startEditingBody: true }, noopHandlers);

  assert.equal(el.querySelector(".panel-body"), null, "no read-only body view left showing");
  const textarea = el.querySelector("textarea.panel-body-edit") as HTMLTextAreaElement;
  assert.ok(textarea, "the body editor opens directly in edit mode -- no 'edit' button needed first");
  assert.equal(textarea.value, "", "the created gloss's bodyText is empty -- never the old placeholder filler text");

  document.body.appendChild(el); // .focus() only works once the node is in the document
  textarea.focus();
  assert.equal(document.activeElement, textarea, "the textarea is focused, ready to type immediately");
});

test("startEditingBody is false by default -- an ordinary (non-just-created) gloss panel still opens read-only", () => {
  installDom();
  const el = buildPanelBody(gloss, opts, noopHandlers);
  assert.ok(el.querySelector(".panel-body"), "read-only view present");
  assert.equal(el.querySelector("textarea"), null, "no textarea until 'edit' is clicked");
});

// ---- the reply composer ------------------------------------------------------------------
//
// `keydown` must be dispatched with `cancelable: true` or `preventDefault()` is a no-op and
// `defaultPrevented` reads false however the handler behaves -- which would silently invert the
// "Enter is swallowed / Shift+Enter falls through" assertions below.
const keydown = (el: Element, key: string, mods: Record<string, boolean> = {}): boolean =>
  el.dispatchEvent(new (dom!.window as any).KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }));

const composerOf = (el: HTMLElement): HTMLTextAreaElement => el.querySelector("textarea.reply-input") as HTMLTextAreaElement;

test("pressing Enter in the reply composer with text invokes onReply and clears the field", () => {
  installDom();
  let replied: string | null = null;
  const el = buildPanelBody(comment, opts, { ...noopHandlers, onReply: (text) => { replied = text; } });
  const field = composerOf(el);
  field.value = "a reply";
  const notCancelled = keydown(field, "Enter");
  assert.equal(replied, "a reply");
  assert.equal(field.value, "");
  assert.equal(notCancelled, false, "Enter is swallowed -- a send must not ALSO insert a newline");
});

// THE PIN. A multi-paragraph reply has always been representable (one ReplyBlock per paragraph,
// `packages/marginalia/src/marginalia.test.ts:44`) and `Client.reply` has always split on blank
// lines -- but the composer was a single-line `<input>`, where a newline cannot be typed, so no
// browser user could ever reach it. This asserts the composer can now hold a blank line and hands
// it to `onReply` INTACT; `main.ts` passes that string straight to `client.reply`, whose
// `parseMarkdownToParas` turns it into the two paragraphs.
test("THE PIN: a two-paragraph reply survives the composer and reaches onReply verbatim", () => {
  installDom();
  let replied: string | null = null;
  const el = buildPanelBody(comment, opts, { ...noopHandlers, onReply: (text) => { replied = text; } });
  const field = composerOf(el);
  field.value = "first **bold** para\n\nsecond *italic* para";
  keydown(field, "Enter");
  assert.equal(replied, "first **bold** para\n\nsecond *italic* para",
    "the blank line reaches the client unmangled -- this is what parseMarkdownToParas splits on");
});

test("Shift+Enter does NOT send, and falls through so the browser inserts the newline", () => {
  installDom();
  let replies = 0;
  const el = buildPanelBody(comment, opts, { ...noopHandlers, onReply: () => { replies += 1; } });
  const field = composerOf(el);
  field.value = "first para";
  const notCancelled = keydown(field, "Enter", { shiftKey: true });
  assert.equal(replies, 0, "Shift+Enter is a newline, not a send");
  assert.equal(field.value, "first para", "the field is not cleared");
  assert.equal(notCancelled, true, "the handler leaves the keystroke to the browser's own newline insertion");
});

test("Cmd/Ctrl+Enter also sends (the habit from every other composer)", () => {
  installDom();
  for (const mod of ["metaKey", "ctrlKey"]) {
    let replied: string | null = null;
    const el = buildPanelBody(comment, opts, { ...noopHandlers, onReply: (text) => { replied = text; } });
    const field = composerOf(el);
    field.value = "sent with " + mod;
    keydown(field, "Enter", { [mod]: true });
    assert.equal(replied, "sent with " + mod);
  }
});

test("Enter on an empty composer does nothing -- no empty reply, no newline", () => {
  installDom();
  let replies = 0;
  const el = buildPanelBody(comment, opts, { ...noopHandlers, onReply: () => { replies += 1; } });
  const field = composerOf(el);
  field.value = "   \n  ";
  keydown(field, "Enter");
  assert.equal(replies, 0);
});

// Discoverability, not decoration: the marks work (bold/italic/code/safe links, via
// @zettel/marginalia's reply-render) and nothing on the page said so. The hint shows the syntax
// rather than naming it, and names the key that makes a second paragraph possible.
// Finding 4: the composer's send is a typeset glyph, not a stock button -- and it is a door in its
// own right, since Enter-to-send is invisible to anyone using a pointer.
test("clicking the send glyph sends the reply and clears the field", () => {
  installDom();
  let replied: string | null = null;
  const el = buildPanelBody(comment, opts, { ...noopHandlers, onReply: (text) => { replied = text; } });
  const field = composerOf(el);
  field.value = "sent by glyph";
  const glyph = el.querySelector(".reply-send") as HTMLButtonElement;
  assert.ok(glyph, "the composer has a send glyph");
  assert.ok(glyph.classList.contains("text-action"), "it is typeset apparatus, not a stock button");
  glyph.dispatchEvent(new (dom!.window as any).MouseEvent("click"));
  assert.equal(replied, "sent by glyph");
  assert.equal(field.value, "");
});

test("the send glyph on an empty composer does nothing", () => {
  installDom();
  let replies = 0;
  const el = buildPanelBody(comment, opts, { ...noopHandlers, onReply: () => { replies += 1; } });
  composerOf(el).value = "  ";
  (el.querySelector(".reply-send") as HTMLButtonElement).dispatchEvent(new (dom!.window as any).MouseEvent("click"));
  assert.equal(replies, 0);
});

test("the composer carries a quiet hint that markdown works, including the newline key", () => {
  installDom();
  const el = buildPanelBody(comment, opts, noopHandlers);
  const hint = el.querySelector(".reply-hint");
  assert.ok(hint, "the composer has a hint line");
  assert.match(hint!.textContent ?? "", /\*\*bold\*\*/, "it demonstrates a mark instead of naming markdown");
  assert.match(hint!.textContent ?? "", /⇧↵/, "it names the newline key -- the door to a second paragraph");
});

// Attribution A: author is typographically primary (small-caps + agent colour), claimed time
// quiet in its own corner span. Exact agentColor hex is covered by attribution.test.ts.
test("attribution A: author in coloured .panel-who, claimed time in .panel-when", () => {
  installDom();
  const withTime: PanelOpts = { agent: "julian", replyTimes: new Map([["sam:4", 1_700_000_000_000]]) };
  const el = buildPanelBody(comment, withTime, noopHandlers);
  const who = el.querySelector(".panel-who") as HTMLElement;
  assert.equal(who.textContent, "sam");
  assert.ok(who.style.color, "author name carries an agent colour");
  assert.ok(el.querySelector(".panel-when")?.textContent, "a claimed time renders in its own corner span");
});

// House fade (seen-set gated): a reply not yet in `seen` fades in once, then is recorded so a
// later re-render of the same reply does not re-fade.
test("house fade: a reply absent from `seen` gets .fadein and is then recorded; a seen reply does not", () => {
  installDom();
  const seen = new Set<string>();
  const first = buildPanelBody(comment, opts, noopHandlers, seen);
  assert.ok(first.querySelector(".panel-reply")?.classList.contains("fadein"), "new reply fades in");
  const second = buildPanelBody(comment, opts, noopHandlers, seen);
  assert.equal(second.querySelector(".panel-reply")?.classList.contains("fadein"), false, "seen reply does not re-fade");
});
