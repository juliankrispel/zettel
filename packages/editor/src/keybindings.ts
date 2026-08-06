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

/**
 * @param allowed the surface's block-feature set — `SurfaceFeatures.blocks` in
 *   tools/newsprint/web/surfaces.ts. Typed `ReadonlySet<string>` rather than importing
 *   `BlockFeature` on purpose: @zettel/editor is the library and newsprint is one of its
 *   consumers, so the dependency must not run that way. The strings are the same either way.
 *
 * Paragraph is not gated on a feature of its own. It is the ground state — how a block gets
 * turned BACK into ordinary prose — so it is offered wherever ANY block feature is. A surface
 * that could make a list but not unmake it would be a trap; a surface with no block vocabulary
 * at all gets nothing, because there is nothing there to undo.
 */
export const matchHeadingBinding = (
  e: KeyboardEvent,
  allowed: ReadonlySet<string>,
): HeadingBinding | null => {
  if (!e.altKey) return null;
  if (!(e.metaKey || e.ctrlKey)) return null;
  if (e.shiftKey) return null;
  const binding = KEYS[e.key];
  if (binding === undefined) return null;
  if (binding.type === "paragraph") return allowed.size > 0 ? binding : null;
  return allowed.has(binding.type) ? binding : null;
};
