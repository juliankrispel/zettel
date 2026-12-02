// The definitions, written by hand: `@zettel/editor` exports no `defineBlock`, `defineMark` or
// `createSchema`, so these are plain object literals shaped like what `view()` asks for.
// `as const` keeps the `tone` enum and the mark's value type so the views below are typed by them.

// FINDING: "paragraph", "list" and "ordered-list" are default-vocabulary names an outsider has to
// know; nothing public lists them (only `editorSchema.data.blocks` at runtime).
export const calloutDef = {
  kind: "block",
  name: "callout",
  text: true,
  contains: ["paragraph", "list", "ordered-list"],
  attrs: { tone: ["info", "warn"] },
} as const;

export const highlightDef = {
  kind: "mark",
  name: "highlight",
  expands: true,
  value: "string",
} as const;
