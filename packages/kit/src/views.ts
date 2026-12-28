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

// Editable details use ordinary `<div>` elements (`.z-details` + `.z-details-summary` + sibling
// `.z-details-toggle` button) rather than native `<details>`/`<summary>`, avoiding cross-engine
// contenteditable selection/arrow/drag bugs (see docs/adr/0002-non-native-editable-details.md).
// Output (`!ctx.editable`) still emits semantic `<details><summary>…</summary>…</details>`.
//
// Ref-counted document listeners reveal a closed details whenever a caret lands inside its hidden
// body, or a keyboard / completed mouse-drag range spans across it, and detach automatically once
// no editable details remains connected (zero permanent listener leak after `editor.destroy()`).
interface TrackedDetails {
  readonly el: HTMLElement;
  readonly summary: HTMLElement;
  readonly toggle: HTMLButtonElement;
  readonly setOpen: (open: boolean) => void;
}
const liveDetails = new Set<TrackedDetails>();
let byKey = false;
let atPress: readonly (Node | number | null)[] = [];
const selectionEnds = (s: Selection): readonly (Node | number | null)[] => [s.anchorNode, s.anchorOffset, s.focusNode, s.focusOffset];

const pruneDisconnected = (): void => {
  for (const d of [...liveDetails]) if (!d.el.isConnected) liveDetails.delete(d);
  detachIfEmpty();
};

const onDetailsKeyDown = (e: KeyboardEvent): void => {
  pruneDisconnected();
  if (liveDetails.size === 0) return;
  byKey = true;
  if (e.key !== "ArrowRight" || e.altKey || e.metaKey || e.ctrlKey || e.isComposing) return;
  const s = document.getSelection();
  if (s === null || s.focusNode === null || (!e.shiftKey && !s.isCollapsed)) return;
  const summary = (s.focusNode instanceof Element ? s.focusNode : s.focusNode.parentElement)?.closest("[data-z-details-summary]");
  if (summary == null) return;
  const entry = [...liveDetails].find((d) => d.summary === summary);
  if (entry === undefined || entry.el.hasAttribute("data-open") || entry.el.lastElementChild === entry.toggle) return;
  const rest = document.createRange();
  rest.setStart(s.focusNode, s.focusOffset);
  rest.setEnd(summary, summary.childNodes.length);
  if (rest.toString() === "") entry.setOpen(true);
};
const onDetailsMouseDown = (): void => {
  pruneDisconnected();
  if (liveDetails.size === 0) return;
  byKey = false;
  const s = document.getSelection();
  atPress = s === null ? [] : selectionEnds(s);
};
const detachIfEmpty = (): void => {
  if (liveDetails.size > 0) return;
  document.removeEventListener("keydown", onDetailsKeyDown, true);
  document.removeEventListener("mousedown", onDetailsMouseDown, true);
  document.removeEventListener("selectionchange", onDetailsReveal);
  document.removeEventListener("mouseup", onDetailsReveal);
};
const onDetailsReveal = (e: Event): void => {
  pruneDisconnected();
  if (liveDetails.size === 0) return;
  const s = document.getSelection();
  const range = s === null || s.rangeCount === 0 ? null : s.getRangeAt(0);
  const at = s?.anchorNode ?? null;
  for (const d of [...liveDetails]) {
    if (d.el.hasAttribute("data-open") || range === null) continue;
    const inBody = at !== null && d.el.contains(at) && !d.summary.contains(at) && !d.toggle.contains(at);
    const covers = [...d.el.children].some((c) => c !== d.summary && c !== d.toggle && range.intersectsNode(c));
    const dragged = e.type === "mouseup" && selectionEnds(s!).some((v, i) => v !== atPress[i]) && !(d.el.contains(range.startContainer) && d.el.contains(range.endContainer));
    if (!inBody && !(covers && (byKey || dragged))) continue;
    d.setOpen(true);
    // WebKit keeps a selection set in a hidden body where it could draw it: re-apply once shown.
    s!.setBaseAndExtent(s!.anchorNode!, s!.anchorOffset, s!.focusNode!, s!.focusOffset);
  }
};
const trackDetails = (entry: TrackedDetails): void => {
  pruneDisconnected();
  if (liveDetails.size === 0) {
    document.addEventListener("keydown", onDetailsKeyDown, true);
    document.addEventListener("mousedown", onDetailsMouseDown, true);
    document.addEventListener("selectionchange", onDetailsReveal);
    document.addEventListener("mouseup", onDetailsReveal);
  }
  liveDetails.add(entry);
};

// As output (`!ctx.editable`), semantic `<details><summary>`. In an editor, `<div class="z-details">`
// with a dedicated `<div class="z-details-summary">` text host and a sibling `<button>` toggle.
const details = view(blocks.details, (_attrs, ctx) => {
  if (!ctx.editable) {
    const el = document.createElement("details");
    const summary = document.createElement("summary");
    el.append(summary);
    ctx.text(summary);
    return el;
  }
  const el = document.createElement("div");
  el.className = "z-details";
  el.setAttribute("data-z-details", "true");
  const summary = document.createElement("div");
  summary.className = "z-details-summary";
  summary.setAttribute("data-z-details-summary", "true");
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "z-details-toggle";
  toggle.setAttribute("data-z-details-toggle", "true");
  toggle.setAttribute("data-z-card-part", "true");
  toggle.setAttribute("contenteditable", "false");
  const setOpen = (open: boolean): void => {
    el.toggleAttribute("data-open", open);
    toggle.setAttribute("aria-label", open ? "Collapse details" : "Expand details");
    toggle.setAttribute("aria-expanded", String(open));
  };
  setOpen(false);
  // Keep focus in the editor when toggling; closing moves any selection inside the body to the summary's end.
  toggle.addEventListener("mousedown", (event) => event.preventDefault());
  toggle.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const next = !el.hasAttribute("data-open");
    setOpen(next);
    if (next) return;
    const s = document.getSelection();
    const inBody = (n: Node | null | undefined): boolean => n != null && el.contains(n) && !summary.contains(n) && !toggle.contains(n);
    if (s === null || !(inBody(s.anchorNode) || inBody(s.focusNode))) return;
    const walk = document.createTreeWalker(summary, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let n = walk.nextNode(); n !== null; n = walk.nextNode()) last = n as Text;
    if (last === null) s.collapse(summary, 0);
    else s.collapse(last, last.length);
  });
  el.append(summary, toggle);
  ctx.text(summary);
  trackDetails({ el, summary, toggle, setOpen });
  return el;
}, { fromHtml: (el) => tagged(el, "DETAILS") || el.hasAttribute("data-z-details") ? {} : null });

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
