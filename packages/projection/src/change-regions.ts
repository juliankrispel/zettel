// WORD GRANULARITY FOR A CHARACTER-GRANULARITY RECORD.
//
// `revise` diffs at the CHARACTER, so a real edit reuses whatever letters the two versions happen
// to share. Rendered faithfully, node by node, "brown fox" -> "badger" reads:
//
//     b{+adge+}r[-own fox-]
//
// which is true and unreadable -- the same shredding that made the change-awareness bubble's
// previous-wording quote unusable through four attempts (owner, on screen, 2026-09-22/23).
//
// So a diff READING is character-exact (that is what the record holds, and what the JSON spans
// carry), and its PRESENTATION groups into words here, once, for every door -- CLI, MCP and,
// later, the browser. Two renderers coalescing by eye would drift the moment one met an edit the
// other had not seen.
//
// THE RULE: split the character stream at LIVE whitespace, and render any region holding a change
// as its old text and its new text, whole. Whitespace INSIDE inserted or deleted text splits
// nothing -- a phrase someone added is one addition, however many words it spans.
import type { BlockNode } from "./tree.js";

export interface ChangeRegion {
  /** Text as it stood before these writes: live characters plus the ones they removed. */
  readonly old: string;
  /** Text as it stands now: live characters plus the ones they added. */
  readonly now: string;
}

/** Unchanged text reads as itself; a changed region carries both of its versions. */
export type DiffPiece = { readonly kind: "same"; readonly text: string } | ({ readonly kind: "changed" } & ChangeRegion);

type Kind = "same" | "old" | "new";

const kindOf = (node: BlockNode["inline"][number]): Kind =>
  node.kind === "text" && node.attrs["deleted"] === true ? "old"
    : node.kind === "text" && node.attrs["inserted"] === true ? "new"
      : "same";

/**
 * Group a diffed block's inline nodes into pieces a reader can read.
 *
 * `display` renders a non-text node (an island, an inline object) — it is the caller's, because
 * the CLI and the browser spell a placeholder differently, and this function must not decide.
 */
export const diffPieces = (
  block: BlockNode,
  display: (node: BlockNode["inline"][number]) => string,
): readonly DiffPiece[] => {
  // One pass to characters, so a region can span node boundaries -- which is the whole point:
  // the shredding above IS a region spanning five nodes.
  const chars: { ch: string; kind: Kind }[] = [];
  for (const node of block.inline) {
    const kind = kindOf(node);
    for (const ch of display(node)) chars.push({ ch, kind });
  }

  const pieces: DiffPiece[] = [];
  let same = "";        // live text since the last region, waiting to be emitted
  let old = "", now = "", changed = false;

  const closeRegion = (): void => {
    if (!changed) { same += old; old = now = ""; return; } // a region with no change is just text
    if (same !== "") { pieces.push({ kind: "same", text: same }); same = ""; }
    pieces.push({ kind: "changed", old, now });
    old = now = ""; changed = false;
  };

  for (const { ch, kind } of chars) {
    // A LIVE space ends the region it follows: words are what a reader compares.
    if (kind === "same" && /\s/.test(ch)) {
      closeRegion();
      same += ch;
      continue;
    }
    if (kind === "old") { old += ch; changed = true; continue; }
    if (kind === "new") { now += ch; changed = true; continue; }
    old += ch; now += ch; // live text inside a word being edited belongs to BOTH versions
  }
  closeRegion();
  if (same !== "") pieces.push({ kind: "same", text: same });
  return pieces;
};
