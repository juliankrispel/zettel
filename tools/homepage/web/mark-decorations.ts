import { attributesAt, positionCount, type Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";

// homepage inline mark -> CSS class (covers 8 of tools/homepage/src/inline.ts's 9 OPEN map
// mark types; `link` is deliberately excluded — see below). em/emkind/fnref are approximated
// here as decoration className spans (.em / .kind / .fnref) rather than the real <em>/<sup>
// tags the publish path emits; index.html carries matching span-targeted CSS so they still
// look right while editing.
const MARK_CLASS: Record<string, string> = {
  gloss: "gloss", xrefgloss: "xref gloss", xref: "xref", cite: "cite", booklink: "booklink",
  em: "em", emkind: "kind", fnref: "fnref",
  // link is NOT decorated here: view-dom's render.ts already paints `link`-attr runs natively
  // as coalesced <a> elements (see packages/view-dom/src/render.ts), and the editor exposes a
  // link() command for it. Adding a decoration class for it would double-render/conflict with
  // that native anchor rendering, and a className span can't produce an <a> anyway.
};

// Paint the homepage inline marks from FOLDED mark state (attributesAt), so a later-removed
// mark is never painted (Finding 4). One Decoration per maximal equal-class run.
export const markDecorations = (doc: Doc): Decoration[] => {
  const n = positionCount(doc);
  const out: Decoration[] = [];
  const open = new Map<string, number>(); // className -> run start
  const classesAt = (i: number): Set<string> => {
    const set = new Set<string>();
    if (i >= n) return set;
    const attrs = attributesAt(doc, i) as Record<string, unknown>;
    for (const t of Object.keys(attrs)) { const c = MARK_CLASS[t]; if (c && attrs[t] !== undefined) set.add(c); }
    return set;
  };
  for (let i = 0; i <= n; i++) {
    const now = classesAt(i);
    for (const [cls, start] of [...open]) if (!now.has(cls)) { out.push({ from: start, to: i, className: cls }); open.delete(cls); }
    for (const cls of now) if (!open.has(cls)) open.set(cls, i);
  }
  return out;
};
