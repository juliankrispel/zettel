// ROW 145: A LOST DELETE IS SAID IN WORDS. Liveness is last-writer-wins by seat NAME, so a delete
// from a lower-sorting seat over text a higher seat has stamped does not take -- silently, in the
// editor, because a keystroke cannot afford a refusal (client-core.ts `commitLocal`, the oracle).
// The classic shell announces it in a "not removed" banner; the zoom shell showed nothing: the
// words looked gone and were back on reload. Until supersession-by-name, this sentence is the only
// protection two people have. Wiring, not detection: the client already announces the divergence.

import type { Doc } from "@zettel/model";
import { materialize, offsetOf } from "@zettel/model";
import type { BlockedDelete } from "@zettel/collaboration";
import { displayFormOf } from "./conversation/view.ts";

// Words, not characters: the reader deleted words and the record kept them. The lost positions
// are still live in the doc (that is the news), so their characters can be read back at their
// offsets; a gap between lost positions is a boundary, and the count is whitespace-separated words
// -- the grain a reader's eye uses. A fragment of a word still counts as one.
const wordsIn = (lost: readonly BlockedDelete[], doc: Doc): number => {
  const flat = materialize(doc);
  const offsets = [...new Set(lost.map((b) => offsetOf(doc, b.id)).filter((o): o is number => o !== null))]
    .sort((a, b) => a - b);
  let kept = "";
  let previous: number | null = null;
  for (const o of offsets) {
    if (previous !== null && o !== previous + 1) kept += " ";
    kept += flat[o] ?? " ";
    previous = o;
  }
  return kept.split(/\s+/u).filter((w) => w.length > 0).length;
};

/** Row 145's ruling, verbatim: "3 words nik wrote stay — you can't remove them here; nik can." */
export const lostDeleteLine = (lost: readonly BlockedDelete[], doc: Doc): string => {
  // People print by display form, as every name on the zoom page does (spec §5).
  const holders = [...new Set(lost.map((b) => displayFormOf(b.heldBy)))].sort().join(", ");
  const words = Math.max(1, wordsIn(lost, doc));
  const plural = words !== 1;
  return `${words} word${plural ? "s" : ""} ${holders} wrote ${plural ? "stay" : "stays"} — ` +
    `you can't remove ${plural ? "them" : "it"} here; ${holders} can.`;
};
