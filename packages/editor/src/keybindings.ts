// Heading keybindings for the newsprint surface. Vocabulary: paragraph +
// three heading levels. Pure -- takes a KeyboardEvent, returns the block type
// to turn into or null. The surface owns the `preventDefault` + dispatch.
export interface HeadingBinding { readonly type: "paragraph" | "heading" | "heading-2" | "heading-3"; }

const KEYS: Record<string, HeadingBinding> = {
  "0": { type: "paragraph" },
  "1": { type: "heading" },
  "2": { type: "heading-2" },
  "3": { type: "heading-3" },
};

export const matchHeadingBinding = (e: KeyboardEvent): HeadingBinding | null => {
  if (!e.altKey) return null;
  if (!(e.metaKey || e.ctrlKey)) return null;
  if (e.shiftKey) return null;
  return KEYS[e.key] ?? null;
};
