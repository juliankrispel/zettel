// @vitest-environment jsdom
// tools/newsprint/web/composer.test.ts
import { beforeEach, test, expect } from "vitest";
import { createComposer, mentionTokens } from "./composer.ts";
import { registeredSurfaceCount, resetSurfaceRegistry, surfaceAt } from "./surfaces.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { replyBlocksText } from "./reply-doc.ts";

// Read from the vitest root rather than `import.meta.url`: under the jsdom environment
// `import.meta.url` is not a file: URL, and readFileSync refuses it.
const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/newsprint.css"), "utf8");

beforeEach(() => {
  document.body.replaceChildren();
});

const mounted = () => {
  const sent: { handle: string; text: string }[] = [];
  const c = createComposer({
    onSend: (handle, blocks) => {
      sent.push({ handle, text: replyBlocksText(blocks) });
    },
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  return { c, sent, input: c.el.querySelector<HTMLElement>(".composer-input")! };
};

const draftText = (composer: ReturnType<typeof createComposer>, handle: string): string =>
  replyBlocksText(composer.blocksOf(handle));

const selectComposerText = (input: HTMLElement, from: number, to: number): void => {
  const walker = document.createTreeWalker(input, NodeFilter.SHOW_TEXT);
  const text = walker.nextNode() as Text | null;
  if (text === null) throw new Error("fixture: composer has no text node");
  const range = document.createRange();
  range.setStart(text, from);
  range.setEnd(text, to);
  const sel = window.getSelection();
  if (!sel) throw new Error("fixture: no selection");
  sel.removeAllRanges();
  sel.addRange(range);
};

test("composer mounts a Zettel editor rather than a textarea", () => {
  const { c, input } = mounted();

  expect(c.el.querySelector("textarea")).toBeNull();
  expect(input.getAttribute("contenteditable")).toBe("true");
});

test("the reply shell rests contracted, expands on focus, and exposes an accessible separator", async () => {
  const { c, input } = mounted();
  const separator = c.el.querySelector<HTMLElement>(".composer-resize")!;

  expect(c.el.classList.contains("is-expanded")).toBe(false);
  expect(separator.getAttribute("role")).toBe("separator");
  expect(separator.getAttribute("aria-orientation")).toBe("horizontal");
  expect(separator.getAttribute("aria-controls")).toBe(input.id);
  expect(Number(separator.getAttribute("aria-valuemin"))).toBeLessThan(
    Number(separator.getAttribute("aria-valuemax")),
  );

  input.focus();
  expect(c.el.classList.contains("is-expanded")).toBe(true);
  expect(c.el.classList.contains("is-editing")).toBe(true);

  const outside = document.createElement("button");
  document.body.append(outside);
  outside.focus();
  await Promise.resolve();
  expect(c.el.classList.contains("is-expanded")).toBe(false);
  expect(c.el.classList.contains("is-editing")).toBe(false);
});

test("the reply separator resizes by keyboard and clamps at both ends", () => {
  const { c } = mounted();
  const separator = c.el.querySelector<HTMLElement>(".composer-resize")!;
  separator.focus();

  separator.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
  expect(separator.getAttribute("aria-valuenow")).toBe(separator.getAttribute("aria-valuemax"));

  separator.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
  expect(separator.getAttribute("aria-valuenow"), "ArrowUp must not escape the maximum")
    .toBe(separator.getAttribute("aria-valuemax"));

  separator.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
  expect(separator.getAttribute("aria-valuenow")).toBe(separator.getAttribute("aria-valuemin"));
});

// THE ONE THAT MATTERS. A remote txn arriving mid-compose triggers a full repaint of the
// surface; the composer subtree must be untouched by it, because the draft lives in that node
// and nowhere else. Shape (a) -- refocus after rebuild -- would not have saved the text.
test("a repaint mid-compose does not touch the draft or the caret", () => {
  const { c, input } = mounted();
  c.insertText("half a thought");
  input.focus();
  const node = c.el.querySelector(".composer-input");

  c.setThread("149.anVsaWFu"); // the repaint: same thread, re-rendered surface

  expect(c.el.querySelector(".composer-input"), "the SAME node, not a replacement").toBe(node);
  expect(draftText(c, "149.anVsaWFu")).toBe("half a thought");
  expect(document.activeElement).toBe(input);
});

// Cmd/Ctrl+Enter is the sharp focus path: the editable host owns focus before and during Send.
// A successful submit must deliberately release it; merely deleting the old refocus call would
// leave the same durable host active and the empty composer expanded.
test("after Send the posted reply yields focus and the empty composer contracts until refocused", async () => {
  const { c, sent, input } = mounted();
  c.insertText("a reply");
  input.focus();
  expect(c.el.classList.contains("is-editing"), "fixture: the composer is active before Send").toBe(true);

  input.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter",
    metaKey: true,
    bubbles: true,
    cancelable: true,
  }));
  await Promise.resolve();

  expect(sent).toEqual([{ handle: "149.anVsaWFu", text: "a reply" }]);
  expect(draftText(c, "149.anVsaWFu")).toBe("");
  expect(document.activeElement, "the posted turn, not an empty editor, owns the moment").not.toBe(input);
  expect(c.el.classList.contains("is-expanded")).toBe(false);
  expect(c.el.classList.contains("is-editing")).toBe(false);

  input.focus();
  expect(document.activeElement, "starting another reply is one deliberate focus gesture").toBe(input);
  expect(c.el.classList.contains("is-editing")).toBe(true);
});

test("Reply exposes its Cmd/Ctrl+Enter shortcut", () => {
  const { c } = mounted();
  const send = c.el.querySelector<HTMLButtonElement>(".composer-send")!;

  expect(send.textContent).toBe("Reply \u2318\u21b5");
  // The name is the ACTION and the key rides on `aria-keyshortcuts` and the description, which
  // is where GATE 8 reads it and where assistive technology reads it. It was spelled into the
  // accessible NAME here -- "Reply (Cmd or Ctrl+Enter)" -- which announces a keystroke every
  // time the button is reached, including on a touch device that has no such key.
  expect(send.getAttribute("aria-label")).toBe("Reply");
  expect(send.getAttribute("aria-keyshortcuts")).toBe("Meta+Enter Control+Enter");
  expect(send.title).toBe("Reply\nCmd/Ctrl+Enter");
});

test("a refused send keeps the draft for button and Cmd/Ctrl+Enter retry", () => {
  const c = createComposer({ onSend: () => false });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  c.insertText("keep this reply");

  (c.el.querySelector(".composer-send") as HTMLButtonElement).click();
  expect(draftText(c, "149.anVsaWFu")).toBe("keep this reply");

  c.el.querySelector<HTMLElement>(".composer-input")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }));
  expect(draftText(c, "149.anVsaWFu")).toBe("keep this reply");
});

test("drafts are per-thread and survive switching away and back", () => {
  const { c } = mounted();
  c.insertText("draft for A");
  c.setThread("222.anVsaWFu");
  expect(draftText(c, "222.anVsaWFu")).toBe("");
  c.insertText("draft for B");
  c.setThread("149.anVsaWFu");
  expect(draftText(c, "149.anVsaWFu")).toBe("draft for A");
  c.setThread("222.anVsaWFu");
  expect(draftText(c, "222.anVsaWFu")).toBe("draft for B");
});

// The static Bold/Italic buttons are gone with the tool row, but the CAPABILITY must not be:
// bold and italic reach the draft through mount's own Cmd+B / Cmd+I keybindings, exactly as
// they do on the document surface. Deleting an affordance is fine; deleting a power is not,
// and this is the test that tells the two apart.
test("bold still reaches the draft through the keybinding, and does not replace the editor host", () => {
  const { c, input } = mounted();
  const sameInput = c.el.querySelector(".composer-input");
  c.insertText("make this strong");
  selectComposerText(input, 5, 9);

  input.dispatchEvent(new KeyboardEvent("keydown", { key: "b", metaKey: true, bubbles: true, cancelable: true }));

  expect(c.el.querySelector(".composer-input"), "the shell must never be rebuilt").toBe(sameInput);
  expect(c.blocksOf("149.anVsaWFu")).toEqual([{
    text: "make this strong", spans: [{ type: "bold", from: 5, to: 9, value: undefined }], kind: "paragraph",
  }]);
});

// The link affordance moved from the static row to the floating toolbar. Same command, same
// draft, reached the way the document surface reaches it.
test("the floating toolbar's link form runs the editor link command against the draft", () => {
  const { c, input } = mounted();
  c.insertText("open docs");
  selectComposerText(input, 5, 9);
  input.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

  document.querySelector<HTMLButtonElement>("[aria-label='Edit link']")!.click();
  const url = document.querySelector<HTMLInputElement>(".floating-link-input")!;
  url.value = "https://example.com";
  url.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector<HTMLButtonElement>("[aria-label='Apply link']")!.click();

  expect(c.blocksOf("149.anVsaWFu")).toEqual([{
    text: "open docs",
    spans: [{ type: "link", from: 5, to: 9, value: "https://example.com" }],
    kind: "paragraph",
  }]);
});

test.each(["metaKey", "ctrlKey"] as const)("Enter stays with the editor and %s+Enter sends", (modifier) => {
  const { c, sent, input } = mounted();
  c.insertText("one");
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(sent).toEqual([]);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", [modifier]: true, bubbles: true, cancelable: true }));
  expect(sent).toEqual([{ handle: "149.anVsaWFu", text: "one" }]);
});

test("an empty draft sends nothing", () => {
  const { c, sent } = mounted();
  (c.el.querySelector(".composer-send") as HTMLElement).click();
  expect(sent).toEqual([]);
});

test("the composer shows minted mentions as chips and unknown @tokens as plain text", () => {
  const c = createComposer({
    mentionableSeats: () => ["codex"],
    onSend: () => {},
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  c.insertText("@codex and @not-here");

  const chips = [...c.el.querySelectorAll(".composer-mention")];
  expect(chips.map((x) => x.textContent)).toEqual(["@codex", "@not-here"]);
  expect(chips[0]!.classList.contains("minted")).toBe(true);
  expect(chips[1]!.classList.contains("plain")).toBe(true);
});

test("the @ menu consumes Enter instead of sending the draft", () => {
  const sent: { handle: string; text: string }[] = [];
  const c = createComposer({
    seats: () => [{ seat: "codex", present: true }],
    mentionableSeats: () => ["codex"],
    onSend: (handle, blocks) => {
      sent.push({ handle, text: replyBlocksText(blocks) });
    },
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  const input = c.el.querySelector<HTMLElement>(".composer-input")!;

  c.insertText("@co");
  c.refreshMentions();
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(sent).toEqual([]);
  expect(draftText(c, "149.anVsaWFu")).toBe("@codex ");
  expect(c.el.querySelector(".composer-mention.minted")?.textContent).toBe("@codex");
});

test("the @ menu matches readable seat tails and lists only active roster seats", () => {
  const c1 = createComposer({
    seats: () => [{ seat: "cc/fresh-watch", present: true }],
    mentionableSeats: () => ["cc/fresh-watch", "advisor/claude"],
    onSend: () => {},
  });
  document.body.append(c1.el);
  c1.setThread("149.anVsaWFu");

  c1.insertText("@");
  c1.refreshMentions();

  const menu = c1.el.querySelector(".mention-menu")!;
  expect(menu.getAttribute("role")).toBe("listbox");
  expect(menu.textContent).toContain("cc/fresh-watch");
  expect(menu.textContent).not.toContain("advisor/claude");

  const c2 = createComposer({
    seats: () => [{ seat: "cc/fresh-watch", present: true }],
    mentionableSeats: () => ["cc/fresh-watch"],
    onSend: () => {},
  });
  document.body.append(c2.el);
  c2.setThread("222.anVsaWFu");
  c2.insertText("@fresh");
  c2.refreshMentions();
  expect(c2.el.querySelector(".mention-menu")!.textContent).toContain("cc/fresh-watch");

  c2.el.querySelector<HTMLElement>(".composer-input")!
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  expect(draftText(c2, "222.anVsaWFu")).toBe("@cc/fresh-watch ");
  expect(c2.el.querySelector(".composer-mention.minted")?.textContent).toBe("@cc/fresh-watch");
});

test("mention token classification is longest-seat and visibly separates misses", () => {
  expect(mentionTokens("ping @cc/fresh and @cc/nope", ["cc/fresh", "cc/fresh-extra"]))
    .toEqual([{ token: "@cc/fresh", seat: "cc/fresh" }, { token: "@cc/nope", seat: null }]);
});

// ---- the composer is a surface, and its tools float ---------------------------------------

test("the composer has no static toolbar", () => {
  const { c } = mounted();
  expect(c.el.querySelector(".composer-tools"), "the static tool row is gone").toBe(null);
  expect(c.el.querySelector(".composer-tool")).toBe(null);
});

test("the composer registers one surface and attaches one floating toolbar", () => {
  resetSurfaceRegistry();
  mounted();
  expect(registeredSurfaceCount()).toBe(1);
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(1);

  const labels = [...document.querySelectorAll(".floating-toolbar-btn")]
    .map((b) => b.getAttribute("aria-label"));
  expect(labels, "a draft is not in the record, so there is nothing to anchor to").not.toContain("Comment on selection");
  // OPENED 2026-08-07: headings stay out (R-1, outline vocabulary) but the reply format can now
  // keep the other five block kinds (surfaces.ts's REPLY_FEATURES), so their buttons -- and
  // Paragraph, which rides along with any open block vocabulary -- are offered.
  for (const gone of ["Heading 1", "Heading 2", "Heading 3"]) {
    expect(labels, `a reply must not offer ${gone}`).not.toContain(gone);
  }
  for (const present of ["Paragraph", "Code block", "Bulleted list", "Blockquote", "Todo list"]) {
    expect(labels, `a reply must offer ${present} now that the record can keep it`).toContain(present);
  }
  expect(labels, "inline marks are representable and stay").toContain("Inline code");
  expect(labels).toContain("Edit link");
  resetSurfaceRegistry();
});

// PIN 3, and the toolbar leak, in one test with two assertions. `replaceDraft` destroys and
// rebuilds the draft editor on every thread change. A missed detach leaves a shell behind; a
// missed unregister leaves a registry entry pointing at a destroyed editor -- the quieter of
// the two, because nothing on screen looks wrong.
test("N thread switches leak neither a toolbar shell nor a registry entry", () => {
  resetSurfaceRegistry();
  const { c } = mounted();
  for (let i = 0; i < 8; i++) c.setThread(`thread-${i}`);
  expect(document.querySelectorAll(".floating-toolbar-shell"), "toolbar leaked").toHaveLength(1);
  expect(registeredSurfaceCount(), "registry leaked").toBe(1);
  resetSurfaceRegistry();
});

// The registration holds a GETTER over the live draft. A captured Editor would keep answering
// with the one `replaceDraft` destroyed, and every chord routed to it would hit a dead object.
test("the registered surface always reports the CURRENT draft editor", () => {
  resetSurfaceRegistry();
  const { c } = mounted();
  const host = c.el.querySelector<HTMLElement>(".composer-input")!;
  const first = surfaceAt(host)!.editor();
  c.setThread("a-different-thread");
  const second = surfaceAt(host)!.editor();
  expect(first).not.toBe(null);
  expect(second, "a captured editor would still be the destroyed one").not.toBe(first);
  resetSurfaceRegistry();
});

// ---- the stylesheet's own gates ----------------------------------------------------------
//
// jsdom applies no stylesheet, so these read the CSS TEXT. That is a real limit and worth
// naming: they prove the rule is written, not that Chromium honours it. The behavioural proof
// is the whole-scene e2e, which types a spaced sentence into the composer in real Chromium and
// reads it back out of the record.

const composerRule = (): string => {
  const i = css.indexOf(".composer-input {");
  expect(i, "no .composer-input rule in newsprint.css").toBeGreaterThan(-1);
  return css.slice(i, css.indexOf("}", i));
};

// THE SPACE BUG. #editor has carried this rule and its war story since M3.1c; .composer-input
// never got it, and has been a contenteditable since c39c931. Without it Chromium collapses a
// trailing space at block end to zero width, collapses the caret's rendered position back
// through it, and getTargetRanges() then reports the pre-space offset for the next keystroke --
// so the space is silently dropped. In running prose every space is momentarily the trailing
// one, which is why the whole-scene e2e recorded "a reply from the whole-scene gate" as
// "areplyfromthewhole-scenegate".
test("the composer sets white-space: pre-wrap, like the document surface", () => {
  expect(composerRule()).toMatch(/white-space:\s*pre-wrap/);
});

test("the active composer stays transparent and unboxed", () => {
  const rule = composerRule();
  expect(rule).toMatch(/background:\s*transparent/);
  expect(rule).toMatch(/border:\s*none/);
});

// The composer can PRODUCE lists, quotes and fences as of this slice. Giving it its own copy
// of their typography is how two surfaces start disagreeing about what a list looks like.
test("block typography is shared between the editable surfaces", () => {
  expect(css).toMatch(/#editor ul,\s*\.composer-input ul/);
  expect(css).toMatch(/#editor blockquote,\s*\.composer-input blockquote/);
  expect(css).toMatch(/#editor pre,\s*\.composer-input pre/);
});

// The in-turn editor is the THIRD editable surface, and therefore a third place the
// trailing-space bug can appear. It joins the shared block rules and carries pre-wrap for
// exactly the reason the other two do.
test("the in-turn editor carries pre-wrap and joins the shared block typography", () => {
  const i = css.indexOf(".turn-edit-host {");
  expect(i, "no .turn-edit-host rule in newsprint.css").toBeGreaterThan(-1);
  expect(css.slice(i, css.indexOf("}", i))).toMatch(/white-space:\s*pre-wrap/);
  expect(css).toMatch(/\.turn-edit-host ul/);
  expect(css).toMatch(/\.turn-edit-host blockquote/);
  expect(css).toMatch(/\.turn-edit-host pre/);
});

// Resting emptiness is a full-width reply DOOR, not loose placeholder copy. The label belongs
// to the host's overlay, not the editable paragraph's inline flow: generated inline content in
// the paragraph becomes the caret's visual predecessor and makes the first insertion jump.
test("an empty resting composer is a vertically centred interactive door", () => {
  const { input } = mounted();
  expect(input.dataset["placeholder"]).toBe("Write a reply…");
  expect(input.getAttribute("aria-placeholder")).toBe("Write a reply…");
  expect(css).toMatch(/#pane-composer:not\(\.is-editing\) \.composer-input\s*\{[^}]*min-height:\s*2\.55rem/s);
  // NO BOX -- and these lines have now said fill, then outline, then neither.
  //
  // THE REQUIREMENT IS THE DOOR, and it is what is still asserted: a full-width target
  // (`min-height`), a vertical centre (the overlaid label, below), and a response to the pointer.
  // What kept changing was the WALLS, and the walls were never the requirement. A fill read as a
  // grey slab inside the pane; an outline read as a container inside it; both put a third surface
  // in a pane whose whole point is that it has one.
  //
  // The affordance survives without them, and the hover moved to the LABEL -- which is the thing
  // the pointer is over and the thing a reader is actually looking at. Asserted together with the
  // absence of the walls, because dropping the box and dropping the affordance are one keystroke
  // apart and only one of them is right.
  expect(css).toMatch(/#pane-composer:not\(\.is-editing\) \.composer-input\s*\{[^}]*border:\s*none/s);
  expect(css).toMatch(/#pane-composer:not\(\.is-editing\) \.composer-input\s*\{[^}]*background:\s*transparent/s);
  expect(css).toMatch(/#pane-composer:not\(\.is-editing\) \.composer-input\s*\{[^}]*box-shadow:\s*none/s);
  expect(css).toMatch(/#pane-composer:not\(\.is-editing\) \.composer-input:hover::before\s*\{[^}]*color:/s);
  expect(css).toMatch(/\.composer-input:has\(> p:only-child[^}]+::before/s);
  expect(css).toMatch(/\.composer-input[^}]*::before\s*\{[^}]*top:\s*50%[^}]*transform:\s*translateY\(-50%\)/s);
  expect(css).toMatch(/#pane-composer\.is-editing \.composer-input[^}]*::before\s*\{[^}]*content:\s*none/s);
  expect(css).not.toMatch(/\.composer-input p:only-child[^,{]*::before/);
});

test("the Reply action and strongest contrast arrive only after editing begins", () => {
  expect(css).toMatch(/#pane-composer\.is-editing \.composer-send\s*\{/);
  expect(css).toMatch(/\.composer-send\s*\{[^}]*display:\s*none/s);
  expect(css).toMatch(/#pane-composer\.is-editing \.composer-send\s*\{[^}]*display:\s*block/s);
  expect(css).toMatch(/#pane-composer\.is-editing::before\s*\{[^}]*background:\s*var\(--paper-raised\)/s);
});

// The deleted markup must not leave orphaned rules behind.
test("the static tool row's rules are gone with its markup", () => {
  expect(css).not.toMatch(/\.composer-tool-row\s*\{/);
  expect(css).not.toMatch(/\.composer-tools\s*\{/);
});

// PIN 1. "A send that cannot happen must say so" was a comment, and a comment is
// unfalsifiable. This is the counter.
//
// NOT a fix for the reported send bug, which remains unreproduced (see the spec's section 6):
// it closes a path that is wrong either way. `onSend` returns false when the write door is not
// open yet, and `doSend` used to return from there having told nobody -- no banner, no console
// line, a button that does nothing and says nothing. The draft was already preserved on that
// path; what changes is the silence.
test("a send that cannot happen reports a refusal and keeps the draft", () => {
  const refusals: string[] = [];
  const c = createComposer({
    onSend: () => false, // the writer === null shape, from main.ts
    onUnavailable: (why) => refusals.push(why),
  });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  c.insertText("a draft that must not be lost");

  (c.el.querySelector(".composer-send") as HTMLButtonElement).click();

  expect(refusals, "a refused send must say so, not fail silently").toHaveLength(1);
  expect(refusals[0], "and it must say something a reader can act on").toMatch(/again|moment|connect/i);
  expect(draftText(c, "149.anVsaWFu")).toContain("a draft that must not be lost");
});

test("a send that succeeds reports no refusal", () => {
  const refusals: string[] = [];
  const c = createComposer({ onSend: () => {}, onUnavailable: (why) => refusals.push(why) });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  c.insertText("this one goes through");
  (c.el.querySelector(".composer-send") as HTMLButtonElement).click();
  expect(refusals).toHaveLength(0);
});

// An empty draft sends nothing, and that is not a refusal -- there is nothing to refuse.
// Reporting one would train the reader to ignore the banner.
test("an empty draft reports no refusal", () => {
  const refusals: string[] = [];
  const c = createComposer({ onSend: () => false, onUnavailable: (why) => refusals.push(why) });
  document.body.append(c.el);
  c.setThread("149.anVsaWFu");
  (c.el.querySelector(".composer-send") as HTMLButtonElement).click();
  expect(refusals).toHaveLength(0);
});

test("destroy tears down the toolbar and the registration together", () => {
  resetSurfaceRegistry();
  const { c } = mounted();
  c.destroy();
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(0);
  expect(registeredSurfaceCount()).toBe(0);
});


test("IME confirmation never sends the classic draft", () => {
  const { c, input, sent } = mounted();
  c.insertText("still composing");
  input.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", metaKey: true, isComposing: true, bubbles: true, cancelable: true,
  }));
  expect(sent).toEqual([]);
});
