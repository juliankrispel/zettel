/// <reference lib="dom" />
// How the default vocabulary's blocks, marks and inline objects are drawn: what a surface draws when its
// host passes no `views`, and what a host spreads to add its own (`[...defaultViews, mine]`).
import { defaultBlocks, defaultInlineObjects, defaultMarks, type BlockDef, type MarkDef } from "@zettel/model";
import { view, type Block, type Mark, type View } from "./islands/island-view.js";

// Allow only safe href schemes; the projection keeps the raw value, the VIEW sanitizes here.
// Blocks javascript:/data:/vbscript: (incl. case + control-char/whitespace obfuscation).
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
const listItem = view(defaultBlocks["list-item"], ({ checked }, ctx) => {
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

// The summary holds the text; only its toggle opens and closes the details, so a click elsewhere in
// it places the caret. `data-z-card-part` is kept so the default DOM is unchanged; paste already strips every `button`.
const details = view(defaultBlocks.details, (_attrs, ctx) => {
  const el = document.createElement("details");
  const summary = document.createElement("summary");
  ctx.text(summary);
  el.append(summary);
  // As output, the summary alone: no toggle, nothing listening.
  if (!ctx.editable) return el;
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
  // A selection that lands in the closed body, as after Enter in the summary, opens it.
  const reveal = (): void => {
    if (!el.isConnected) return document.removeEventListener("selectionchange", reveal);
    const at = document.getSelection()?.anchorNode;
    if (!el.open && at && el.contains(at) && !summary.contains(at)) { el.open = true; sync(); }
  };
  document.addEventListener("selectionchange", reveal);
  summary.addEventListener("click", (event) => event.preventDefault());
  summary.append(toggle);
  return el;
}, { fromHtml: (el) => tagged(el, "DETAILS") ? {} : null });

const orderedList = view(defaultBlocks["ordered-list"], ({ start }) => {
  const ol = document.createElement("ol");
  if (start !== undefined && Number.isSafeInteger(start)) ol.setAttribute("start", String(start));
  return ol;
}, { fromHtml: (el) => tagged(el, "OL") ? { start: el.hasAttribute("start") ? Number(el.getAttribute("start")) : undefined } : null });

// A language rides on the <pre> as `data-lang`, so a copy brings it back; other editors put it on
// the inner <code> as a `language-…` class.
const code = view(defaultBlocks.code, ({ lang }) => {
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
export const defaultViews: readonly View[] = [
  block(defaultBlocks.paragraph, "p", "ADDRESS"),
  block(defaultBlocks.heading, "h1"),
  block(defaultBlocks["heading-2"], "h2"),
  block(defaultBlocks["heading-3"], "h3", "H4", "H5", "H6"),
  listItem,
  block(defaultBlocks.blockquote, "blockquote"),
  block(defaultBlocks.list, "ul"),
  orderedList,
  code,
  details,
  tag(defaultMarks.bold, "strong", (el) => tagged(el, "STRONG", "B") || weight(el) === "bold" || Number.parseInt(weight(el), 10) >= 600),
  tag(defaultMarks.italic, "em", (el) => tagged(el, "EM", "I") || /italic|oblique/.test(el.style.fontStyle)),
  tag(defaultMarks.underline, "u", (el) => tagged(el, "U", "INS") || decorated(el, "underline")),
  tag(defaultMarks.strikethrough, "s", (el) => tagged(el, "S", "STRIKE", "DEL") || decorated(el, "line-through")),
  // A blocked scheme still gets an <a>, with no href (inert), so the text and selection are unaffected.
  view(defaultMarks.link, (value) => {
    const a = document.createElement("a");
    const href = safeHref(value);
    if (href !== undefined) a.setAttribute("href", href);
    return a;
  }, { fromHtml: (el) => tagged(el, "A") ? el.getAttribute("href") : null }),
  tag(defaultMarks.code, "code", (el) => tagged(el, "CODE") && el.parentElement?.tagName !== "PRE"),
  // The whole name, verbatim: the chip assumes nothing about how a name is spelled.
  view(defaultInlineObjects.mention, ({ seat }) => {
    if (seat === undefined) return null;
    const chip = document.createElement("span");
    chip.className = "mention";
    chip.dataset["seat"] = seat;
    chip.title = seat;
    chip.textContent = `@${seat}`;
    return chip;
  }),
];
