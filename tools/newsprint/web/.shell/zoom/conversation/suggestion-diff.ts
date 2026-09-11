import { isRewrite } from "@zettel/marginalia";
import { textDiffHunks } from "@zettel/text-diff";

/** Compare the clean wordings, independent of how the proposal atoms were stored. */
export const renderSuggestionDiff = (doc: Document, { original, proposed }: { original: string; proposed: string }): HTMLElement => {
  const quote = doc.createElement("blockquote");
  if (isRewrite(original, proposed)) {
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
    for (const h of textDiffHunks(original, proposed, "word")) {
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
