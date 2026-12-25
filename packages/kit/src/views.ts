/// <reference lib="dom" />
// How the kit's blocks and marks are drawn: `kit.views`, which a host spreads to add its own
// (`[...kit.views, mine]`).
import { view, type Block, type BlockDef, type Mark, type MarkDef, type View } from "@zettel/editor";
import { blocks, marks } from "./vocabulary.js";

/** `url` as a link may use it: an http, https or mailto URL, or one with no scheme, as given;
 *  undefined for any other scheme (`javascript:`, `data:` and the like, however spelled) and for
 *  anything not a non-empty string. A host's own link view passes the stored URL through it. */
export const safeHref = (url: unknown): string | undefined => {
  if (typeof url !== "string" || url.length === 0) return undefined;
  // strip ASCII control chars (\u0000-\u001F) and spaces before scheme-sniffing (the classic
  // javascript: obfuscation trick: "java\tscript:", "  javascript:", etc.)
  const stripped = url.replace(/[\u0000-\x20]/g, ""); // remove ASCII control chars + spaces
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(stripped);
  if (m) {
    const scheme = m[1]!.toLowerCase();
    if (scheme !== "http" && scheme !== "https" && scheme !== "mailto") return undefined;
  }
  // no scheme => relative (or fragment/query) => allowed
  return url;
};

// Each view reads back from pasted HTML what it draws, and what other editors write for the same thing.
const tagged = (el: HTMLElement, ...tags: string[]): boolean => tags.includes(el.tagName);
const tag = (definition: MarkDef<undefined>, tagName: string, fromHtml: (el: HTMLElement) => boolean): Mark<undefined> =>
  view(definition, () => document.createElement(tagName), { fromHtml });
const block = (definition: BlockDef, tagName: string, ...alsoReads: string[]): Block =>
  view(definition, () => document.createElement(tagName), { fromHtml: (el) => tagged(el, tagName.toUpperCase(), ...alsoReads) ? {} : null });
const weight = (el: HTMLElement): string => el.style.fontWeight.toLowerCase();
const decorated = (el: HTMLElement, line: string): boolean => `${el.style.textDecorationLine} ${el.style.textDecoration}`.toLowerCase().includes(line);

// A task item's box shows its state as ATTRIBUTES as well as the `checked` property, on the box and
// on the item: a copy is serialized from attributes, and a selection that starts in the item's text
// leaves the box out while the <li> stays in. A click is prevented, so the box changes only by redraw.
const listItem = view(blocks["list-item"], ({ checked }, ctx) => {
  const li = document.createElement("li");
  ctx.text(li);
  if (checked === undefined) return li;
  li.classList.add("z-task-list-item");
  li.setAttribute("data-z-checked", String(checked));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.toggleAttribute("checked", checked);
  // As output, the state shows in a box no one can change.
  if (!ctx.editable) {
    box.disabled = true;
    li.append(box);
    return li;
  }
  box.className = "z-task-checkbox";
  box.setAttribute("data-z-task-checkbox", "true");
  box.setAttribute("contenteditable", "false");
  box.setAttribute("aria-label", checked ? "Mark task incomplete" : "Mark task complete");
  box.addEventListener("click", (event) => {
    event.preventDefault();
    ctx.setAttr("checked", !checked);
  });
  li.append(box);
  return li;
}, {
  // A todo's state: its own box when the copy brought one, else the state written on the item
  // above, which survives a copy that began mid-text. An <li> outside a list is not an item.
  fromHtml: (el) => {
    if (el.tagName !== "LI" || !el.parentElement?.matches("ul,ol")) return null;
    const box = el.querySelector<HTMLInputElement>(":scope > input[type=checkbox]");
    const stated = el.getAttribute("data-z-checked");
    return { checked: box ? box.checked : stated === "true" ? true : stated === "false" ? false : undefined };
  },
});

// Whether the last input was a key rather than a mouse press, and the selection's ends when the
// mouse was last pressed, for the details' reveal below.
let byKey = false;
let atPress: readonly (Node | number | null)[] = [];
let tracking = false;
const ends = (s: Selection): readonly (Node | number | null)[] => [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset];

// Firefox's ArrowDown from an open details' summary passes over its body to the block after it, on
// any page (measured 2026-12-25, a bare contenteditable too). When the caret has left the details
// so, it goes to the body's first line at the x it had, as Chromium and WebKit put it (Julian
// 2026-12-25, 'Correct it when it skips').
const downFromSummary = (): void => {
  const s = document.getSelection();
  const at = s?.isCollapsed === true ? s.anchorNode : null;
  const summary = (at instanceof Element ? at : at?.parentElement)?.closest("summary");
  const open = summary?.parentElement;
  const body = summary?.nextElementSibling;
  if (!(open instanceof HTMLDetailsElement) || !open.open || body == null) return;
  const x = (s!.getRangeAt(0).getClientRects?.()[0] ?? summary!.getBoundingClientRect()).left;
  setTimeout(() => {
    const now = document.getSelection();
    if (now?.isCollapsed !== true || now.anchorNode === null || open.contains(now.anchorNode)) return;
    const text = document.createTreeWalker(body, NodeFilter.SHOW_TEXT).nextNode();
    const first = document.createRange();
    if (text !== null) first.selectNodeContents(text);
    const line = (text === null ? undefined : first.getClientRects?.()[0]) ?? body.getBoundingClientRect();
    const to = document.caretPositionFromPoint?.(x, line.top + line.height / 2) ?? null;
    if (to !== null && body.contains(to.offsetNode)) now.collapse(to.offsetNode, to.offset);
  });
};

// The summary holds the text; only its toggle opens and closes the details, so a click elsewhere in
// it places the caret. `data-z-card-part` is kept so the default DOM is unchanged; paste already strips every `button`.
const details = view(blocks.details, (_attrs, ctx) => {
  const el = document.createElement("details");
  const summary = document.createElement("summary");
  el.append(summary);
  // As output, the summary alone: no toggle, nothing listening.
  if (!ctx.editable) {
    ctx.text(summary);
    return el;
  }
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "z-details-toggle";
  toggle.setAttribute("data-z-details-toggle", "true");
  toggle.setAttribute("data-z-card-part", "true");
  toggle.setAttribute("contenteditable", "false");
  const sync = (): void => {
    toggle.setAttribute("aria-label", el.open ? "Collapse details" : "Expand details");
    toggle.setAttribute("aria-expanded", String(el.open));
  };
  toggle.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    el.open = !el.open;
    sync();
  });
  sync();
  el.addEventListener("toggle", sync);
  // A selection that touches the closed body opens it: one anchored there, as the caret after Enter
  // in the summary, or a range a key ran over it, as Shift+Down from the summary does, so nothing hidden
  // is selected, and so deleted, unseen (Julian 2026-12-22, bug D, 'Open it when covered', 'Keyboard
  // ranges only'). A range the mouse made over the body opens it on the mouseup that ends the drag,
  // and only if it runs out of the details (Julian 2026-12-22, 'Open when the drag ends'): a press
  // that left the selection as it was, such as a toggle's or a toolbar button's, made no range.
  // That is asked on the document's mouseup, after mount's double-click handling on the editor's
  // own, which collapses a range holding no drawn text: opened first, the body would be drawn and
  // typing replaced it.
  if (!tracking) {
    tracking = true;
    document.addEventListener("keydown", (e) => {
      byKey = true;
      if (e.key === "ArrowDown" && !(e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.isComposing)) downFromSummary();
      // ArrowRight at a closed summary's end goes into its body (the kit's `rightOutOfSummary`),
      // where Chromium puts no caret: it moved it past the details and the letters typed landed
      // there (measured 2026-12-25). The details opens first, when it has a body to go into. With
      // Shift, `extendOutOfSummary` moves a selection's focus the same way.
      const s = document.getSelection();
      const at = e.key === "ArrowRight" && !(e.altKey || e.metaKey || e.ctrlKey || e.isComposing) && (e.shiftKey || s?.isCollapsed === true) ? s?.focusNode : null;
      const summary = (at instanceof Element ? at : at?.parentElement)?.closest("summary");
      const toggle = summary?.querySelector(":scope > [data-z-details-toggle]");
      const closed = summary?.parentElement;
      if (!(closed instanceof HTMLDetailsElement) || closed.open || toggle == null || closed.lastElementChild === summary) return;
      const rest = document.createRange();
      rest.setStart(at!, s!.focusOffset);
      rest.setEndBefore(toggle);
      if (rest.toString() === "") closed.open = true;
    }, true);
    document.addEventListener("mousedown", () => {
      byKey = false;
      const s = document.getSelection();
      atPress = s === null ? [] : ends(s);
    }, true);
  }
  const reveal = (e: Event): void => {
    if (!el.isConnected) {
      document.removeEventListener("mouseup", reveal);
      return document.removeEventListener("selectionchange", reveal);
    }
    const s = document.getSelection();
    const range = el.open || s === null || s.rangeCount === 0 ? null : s.getRangeAt(0);
    const at = s?.anchorNode;
    const covers = range !== null && [...el.children].some((c) => c !== summary && range.intersectsNode(c));
    // range is null without a selection, so s is set wherever it is read.
    const dragged = range !== null && e.type === "mouseup" && ends(s!).some((v, i) => v !== atPress[i]) && !(el.contains(range.startContainer) && el.contains(range.endContainer));
    if (range === null || !((at && el.contains(at) && !summary.contains(at)) || (covers && (byKey || dragged)))) return;
    el.open = true;
    sync();
    // WebKit keeps a selection set in the hidden body where it could draw it, after the body, and
    // types there: set it again now that the body is drawn (measured 2026-12-24, a callout's text
    // joined onto the last line, typing landed in the callout).
    s!.setBaseAndExtent(s!.anchorNode!, s!.anchorOffset, s!.focusNode!, s!.focusOffset);
  };
  document.addEventListener("selectionchange", reveal);
  document.addEventListener("mouseup", reveal);
  summary.addEventListener("click", (event) => event.preventDefault());
  // The toggle follows the text: drawn first, Firefox's ArrowUp from the body and ArrowDown into an
  // emptied summary passed over the summary's line (Julian 2026-12-25, 'Toggle after the text').
  summary.append(toggle);
  ctx.text(summary, { before: toggle });
  return el;
}, { fromHtml: (el) => tagged(el, "DETAILS") ? {} : null });

const orderedList = view(blocks["ordered-list"], ({ start }) => {
  const ol = document.createElement("ol");
  if (start !== undefined && Number.isSafeInteger(start)) ol.setAttribute("start", String(start));
  return ol;
}, { fromHtml: (el) => tagged(el, "OL") ? { start: el.hasAttribute("start") ? Number(el.getAttribute("start")) : undefined } : null });

// A language rides on the <pre> as `data-lang`, so a copy brings it back; other editors put it on
// the inner <code> as a `language-…` class.
const code = view(blocks.code, ({ lang }) => {
  const pre = document.createElement("pre");
  if (lang !== undefined) pre.dataset["lang"] = lang;
  return pre;
}, {
  fromHtml: (el) => tagged(el, "PRE")
    ? { lang: el.dataset["lang"] || /(?:^|\s)language-([^\s]+)/.exec(el.querySelector("code")?.className ?? "")?.[1] }
    : null,
});

// Marks with no value nest in list order, outermost first. `code` is last, and that position is
// load-bearing: markdown's code span is literal -- nothing formats inside it -- so <code> must be
// the innermost wrapper (spec § 5.3). <s>, not <del>, for strikethrough: deletion is record
// liveness in Zettel, while this mark is presentation on live text.
export const views: readonly View[] = [
  block(blocks.paragraph, "p", "ADDRESS"),
  block(blocks.heading, "h1"),
  block(blocks["heading-2"], "h2"),
  block(blocks["heading-3"], "h3", "H4", "H5", "H6"),
  listItem,
  block(blocks.blockquote, "blockquote"),
  block(blocks.list, "ul"),
  orderedList,
  code,
  details,
  tag(marks.bold, "strong", (el) => tagged(el, "STRONG", "B") || weight(el) === "bold" || Number.parseInt(weight(el), 10) >= 600),
  tag(marks.italic, "em", (el) => tagged(el, "EM", "I") || /italic|oblique/.test(el.style.fontStyle)),
  tag(marks.underline, "u", (el) => tagged(el, "U", "INS") || decorated(el, "underline")),
  tag(marks.strikethrough, "s", (el) => tagged(el, "S", "STRIKE", "DEL") || decorated(el, "line-through")),
  // A blocked scheme still gets an <a>, with no href (inert), so the text and selection are unaffected.
  view(marks.link, (value) => {
    const a = document.createElement("a");
    const href = safeHref(value);
    if (href !== undefined) a.setAttribute("href", href);
    return a;
  }, { fromHtml: (el) => tagged(el, "A") ? el.getAttribute("href") : null }),
  tag(marks.code, "code", (el) => tagged(el, "CODE") && el.parentElement?.tagName !== "PRE"),
];
