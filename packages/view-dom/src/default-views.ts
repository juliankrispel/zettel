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

const tag = (definition: MarkDef<undefined>, tagName: string): Mark<undefined> => view(definition, () => document.createElement(tagName));
const block = (definition: BlockDef, tagName: string): Block => view(definition, () => document.createElement(tagName));

// A task item's box shows its state as ATTRIBUTES as well as the `checked` property, on the box and
// on the item: a copy is serialized from attributes, and a selection that starts in the item's text
// leaves the box out while the <li> stays in. A click is prevented, so the box changes only by redraw.
const listItem = view(defaultBlocks["list-item"], ({ checked }, ctx) => {
  const li = document.createElement("li");
  if (checked === undefined) return li;
  li.classList.add("z-task-list-item");
  li.setAttribute("data-z-checked", String(checked));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.toggleAttribute("checked", checked);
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
});

// The summary holds the text; only its toggle opens and closes the details, so a click elsewhere in
// it places the caret. `data-z-card-part` is kept so the default DOM is unchanged; paste already strips every `button`.
const details = view(defaultBlocks.details, (_attrs, ctx) => {
  const el = document.createElement("details");
  const summary = document.createElement("summary");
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
  summary.addEventListener("click", (event) => event.preventDefault());
  summary.append(toggle);
  el.append(summary);
  ctx.text(summary);
  return el;
});

const orderedList = view(defaultBlocks["ordered-list"], ({ start }) => {
  const ol = document.createElement("ol");
  if (start !== undefined && Number.isSafeInteger(start)) ol.setAttribute("start", String(start));
  return ol;
});

// Marks with no value nest in list order, outermost first. `code` is last, and that position is
// load-bearing: markdown's code span is literal -- nothing formats inside it -- so <code> must be
// the innermost wrapper (spec § 5.3). <s>, not <del>, for strikethrough: deletion is record
// liveness in Zettel, while this mark is presentation on live text.
export const defaultViews: readonly View[] = [
  block(defaultBlocks.paragraph, "p"),
  block(defaultBlocks.heading, "h1"),
  block(defaultBlocks["heading-2"], "h2"),
  block(defaultBlocks["heading-3"], "h3"),
  listItem,
  block(defaultBlocks.blockquote, "blockquote"),
  block(defaultBlocks.list, "ul"),
  orderedList,
  block(defaultBlocks.code, "pre"),
  details,
  tag(defaultMarks.bold, "strong"),
  tag(defaultMarks.italic, "em"),
  tag(defaultMarks.underline, "u"),
  tag(defaultMarks.strikethrough, "s"),
  // A blocked scheme still gets an <a>, with no href (inert), so the text and selection are unaffected.
  view(defaultMarks.link, (value) => {
    const a = document.createElement("a");
    const href = safeHref(value);
    if (href !== undefined) a.setAttribute("href", href);
    return a;
  }),
  tag(defaultMarks.code, "code"),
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
