// Heading keybindings for the newsprint surface. M1 vocabulary: paragraph +
// two heading levels. Pure -- takes a KeyboardEvent, returns the block type
// to turn into or null. The surface owns the `preventDefault` + dispatch.
export interface HeadingBinding { readonly type: "paragraph" | "heading" | "heading-2"; }

const KEYS: Record<string, HeadingBinding> = {
  "0": { type: "paragraph" },
  "1": { type: "heading" },
  "2": { type: "heading-2" },
};

export const matchHeadingBinding = (e: KeyboardEvent): HeadingBinding | null => {
  if (!e.altKey) return null;
  if (!(e.metaKey || e.ctrlKey)) return null;
  if (e.shiftKey) return null;
  return KEYS[e.key] ?? null;
};
