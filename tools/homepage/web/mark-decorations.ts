import { attributesAt, positionCount, type Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";

// homepage inline mark -> CSS class (mirrors tools/homepage/src/inline.ts's OPEN map)
const MARK_CLASS: Record<string, string> = {
  gloss: "gloss", xrefgloss: "xref gloss", xref: "xref", cite: "cite", booklink: "booklink",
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
