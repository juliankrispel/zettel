// THE REVIEW MARKS: proposals, replies and mentions, built on `@zettel/editor`'s public surface alone. A host
// that shows proposals lists them beside its other vocabulary:
// `createEditor({ ...kit, views: [...kit.views, ...review.views], definitions: [...review.definitions] })`.
import { defineInlineObject, defineMark, view } from "@zettel/editor";

export { authorOf, authorship, deleterOf, markOpAt } from "./attribution.js";

/** The review marks' definitions, by name. */
export const marks = {
  // A reference to one block, not a style. Expanding, a mark over an empty block's marker ends
  // at the doc's end and swallows whatever is appended next; non-expanding keeps both ends on
  // the marker itself.
  "in-reply-to": defineMark("in-reply-to", { expands: false }),
  // A proposal's span, its value the proposal's thread handle: typing at either edge must not
  // grow what the proposal covers.
  "suggest-insert": defineMark("suggest-insert", { expands: false, value: "string" }),
  "suggest-delete": defineMark("suggest-delete", { expands: false, value: "string" }),
};

/** The review inline objects' definitions, by name: a `mention` names a seat. */
export const inlineObjects = {
  mention: defineInlineObject("mention", { props: { seat: "string" } }),
};

// The whole name, verbatim: the chip assumes nothing about how a name is spelled.
const mention = view(inlineObjects.mention, ({ seat }) => {
  if (seat === undefined) return null;
  const chip = document.createElement("span");
  chip.className = "mention";
  chip.dataset["seat"] = seat;
  chip.title = seat;
  chip.textContent = `@${seat}`;
  return chip;
});

// <ins>/<del> are the semantic pair for "proposed to add / proposed to remove"; the class keeps
// them apart from a showDeleted reading's <del>.
const proposal = (tag: "ins" | "del") => (handle: string): HTMLElement => {
  const el = document.createElement(tag);
  el.className = "zsuggest";
  el.setAttribute("data-z-suggestion", handle);
  return el;
};

/** The review marks and mentions for a host to list: `views` draws a proposal to add as
 *  `<ins class="zsuggest" data-z-suggestion="…">` and one to remove as `<del …>`, outside the
 *  marks with no value and inside those with one listed before them, and a mention as
 *  `<span class="mention" data-seat="…" title="…">@…</span>`; `definitions` holds
 *  `in-reply-to`, which is read, not shown; `markdown`, passed to the kit's `toMarkdown` as
 *  `writers`, leaves out the text a proposal adds, since a pending proposal's words are not the
 *  document. Frozen, and its lists with it. */
export const review = Object.freeze({
  // A mark with a value is drawn outside those listed after it: on text carrying both, the <del>
  // is outside the <ins>.
  views: Object.freeze([view(marks["suggest-delete"], proposal("del")), view(marks["suggest-insert"], proposal("ins")), mention]),
  definitions: Object.freeze([marks["in-reply-to"]]),
  // The kit's mark writer, by its shape: a writer that returns null writes nothing for the text.
  markdown: Object.freeze([Object.freeze({ definition: marks["suggest-insert"], write: (): null => null })]),
});
