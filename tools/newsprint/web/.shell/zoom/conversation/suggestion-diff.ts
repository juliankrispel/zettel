import { textDiffHunks } from "@zettel/text-diff";

/** Compare the clean wordings, independent of how the proposal atoms were stored. */
export const renderSuggestionDiff = (doc: Document, { original, proposed }: { original: string; proposed: string }): HTMLElement => {
  const quote = doc.createElement("blockquote");
  const hunks = textDiffHunks(original, proposed, "word");
  const words = (s: string): number => s.match(/[\p{L}\p{M}\p{N}_]+/gu)?.length ?? 0;
  const changed = hunks.reduce((n, h) => n + words(original.slice(h.oldStart, h.oldStart + h.deleteCount)) + words(h.insertText), 0);
  // A third of combined word occurrences: count removed + inserted words over old + new.
  // Both sides keep replacements symmetric (two edits in eight words = 4/16, not 4/8).
  if (changed > (words(original) + words(proposed)) / 3) {
    for (const [label, wording] of [["Before", original], ["After", proposed]] as const) {
      const p = doc.createElement("p");
      p.className = `zoom-suggestion-${label.toLowerCase()}`;
      const caption = doc.createElement("span");
      caption.className = "zoom-suggestion-label";
      caption.textContent = label;
      p.append(caption, wording);
      quote.append(p);
    }
  } else {
    const p = doc.createElement("p");
    let at = 0;
    for (const h of hunks) {
      p.append(original.slice(at, h.oldStart));
      for (const [tag, wording] of [["del", original.slice(h.oldStart, h.oldStart + h.deleteCount)], ["ins", h.insertText]] as const) {
        if (!wording) continue;
        const mark = doc.createElement(tag);
        mark.textContent = wording;
        p.append(mark);
      }
      at = h.oldStart + h.deleteCount;
    }
    p.append(original.slice(at));
    quote.append(p);
  }
  return quote;
};
