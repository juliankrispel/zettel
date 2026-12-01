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

// The blocks' views ignore their attributes: a task's state, a list's start and a details' toggle
// are core's. Marks with no value nest in list order, outermost first. `code` is last, and that position is
// load-bearing: markdown's code span is literal -- nothing formats inside it -- so <code> must be
// the innermost wrapper (spec § 5.3). <s>, not <del>, for strikethrough: deletion is record
// liveness in Zettel, while this mark is presentation on live text.
export const defaultViews: readonly View[] = [
  block(defaultBlocks.paragraph, "p"),
  block(defaultBlocks.heading, "h1"),
  block(defaultBlocks["heading-2"], "h2"),
  block(defaultBlocks["heading-3"], "h3"),
  block(defaultBlocks["list-item"], "li"),
  block(defaultBlocks.blockquote, "blockquote"),
  block(defaultBlocks.list, "ul"),
  block(defaultBlocks["ordered-list"], "ol"),
  block(defaultBlocks.code, "pre"),
  block(defaultBlocks.details, "details"),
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
