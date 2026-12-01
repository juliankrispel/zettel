/// <reference lib="dom" />
// How the default vocabulary's marks and inline objects are drawn: what a surface draws when its
// host passes no `views`, and what a host spreads to add its own (`[...defaultViews, mine]`).
import { defaultDefinitions, type Definition } from "@zettel/model";
import type { InlineObject, Mark, View } from "./islands/island-view.js";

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

const defined = <K extends Definition["kind"]>(kind: K, name: string): Extract<Definition, { kind: K }> => {
  const d = defaultDefinitions.find((x) => x.kind === kind && x.name === name);
  if (d === undefined) throw new Error(`default views: the default definitions hold no ${kind} "${name}"`);
  return d as Extract<Definition, { kind: K }>;
};

const tag = (name: string, tagName: string): Mark => ({ definition: defined("mark", name), view: () => document.createElement(tagName) });

// A blocked scheme still gets an <a>, with no href (inert), so the text and selection are unaffected.
const link: Mark = {
  definition: defined("mark", "link"),
  view: (value) => {
    const a = document.createElement("a");
    const href = safeHref(value);
    if (href !== undefined) a.setAttribute("href", href);
    return a;
  },
};

// The whole name, verbatim: the chip assumes nothing about how a name is spelled.
const mention: InlineObject = {
  definition: defined("inline-object", "mention"),
  view: ({ seat }) => {
    if (typeof seat !== "string") return null;
    const chip = document.createElement("span");
    chip.className = "mention";
    chip.dataset["seat"] = seat;
    chip.title = seat;
    chip.textContent = `@${seat}`;
    return chip;
  },
};

// Marks with no value nest in list order, outermost first. `code` is last, and that position is
// load-bearing: markdown's code span is literal -- nothing formats inside it -- so <code> must be
// the innermost wrapper (spec § 5.3). <s>, not <del>, for strikethrough: deletion is record
// liveness in Zettel, while this mark is presentation on live text.
export const defaultViews: readonly View[] = [
  tag("bold", "strong"),
  tag("italic", "em"),
  tag("underline", "u"),
  tag("strikethrough", "s"),
  link,
  tag("code", "code"),
  mention,
];
