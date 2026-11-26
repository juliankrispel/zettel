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
import type { BlockNode, ChildNode, ProjTree } from "./tree.js";

export interface ChangeRegion {
  /** Text as it stood before these writes: live characters plus the ones they removed. */
  readonly old: string;
  /** Text as it stands now: live characters plus the ones they added. */
  readonly now: string;
  /**
   * The region's extent in the LIVE reading -- offsets into the block's own `text`.
   *
   * A pure removal has `from === to`: it is a point, because the text it names is not in the live
   * reading to have an extent there. That is the model's own shape, not a convention -- a
   * tombstone occupies no live offset -- and it is why this cannot be a range for every case.
   */
  readonly from: number;
  readonly to: number;
  /** The seats that wrote this region, deleters and inserters alike, in first-seen order. */
  readonly seats: readonly string[];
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
): readonly DiffPiece[] => collapseIfRewritten(diffPiecesOf(block.inline, display));

/** The same grouping over a bare inline list — what a tree transform has in hand. */
export const diffPiecesOf = (
  inline: BlockNode["inline"],
  display: (node: BlockNode["inline"][number]) => string,
): readonly DiffPiece[] => {
  // One pass to characters, so a region can span node boundaries -- which is the whole point:
  // the shredding above IS a region spanning five nodes.
  const chars: { ch: string; kind: Kind; seat: string | undefined }[] = [];
  for (const node of inline) {
    const kind = kindOf(node);
    const seat = node.kind === "text"
      ? (typeof node.attrs["deletedBy"] === "string" ? node.attrs["deletedBy"]
        : typeof node.attrs["insertedBy"] === "string" ? node.attrs["insertedBy"] : undefined)
      : undefined;
    for (const ch of display(node)) chars.push({ ch, kind, seat });
  }

  const pieces: DiffPiece[] = [];
  // Adjacent unchanged text is ONE piece, however many regions it took to walk past: a consumer
  // that renders pieces should never see a split that is an artifact of how they were found.
  const pushSame = (text: string): void => {
    if (text === "") return;
    const last = pieces[pieces.length - 1];
    if (last?.kind === "same") pieces[pieces.length - 1] = { kind: "same", text: last.text + text };
    else pieces.push({ kind: "same", text });
  };
  let same = "";        // live text since the last region, waiting to be emitted
  let old = "", now = "", changed = false;
  // A REGION ONLY CLAIMS THE LIVE WORD AROUND IT WHEN IT IS A REPLACEMENT. Merging live text into
  // both versions is what makes "b{+adge+}r[-own fox-]" read as "brown fox" -> "badger". Do it for
  // a PURE ADDITION and the surviving word is rendered struck: a heading that gained " -- relay"
  // showed as "Ops [-notes-]{+notes -- relay+}", saying nik removed a word he never touched, on a
  // stop the line correctly called "added" (owner, on screen, 2026-09-23).
  let removed = false, arrived = false;
  const run: { text: string; kind: Kind }[] = [];
  let live = 0;         // the live offset: advances on every character a reader can see NOW
  let start = 0;        // where the open region began, in live offsets
  const seats: string[] = [];

  const closeRegion = (): void => {
    const reset = (): void => {
      old = now = ""; changed = removed = arrived = false; seats.length = 0; run.length = 0; start = live;
    };
    if (!changed) { same += old; reset(); return; }
    pushSame(same); same = "";

    // THE UNIT IS THE WORD, and one rule decides where a word ends.
    //
    // Live text is split into words first, so a word can join a change on one side without
    // dragging its neighbours in. Then two tokens JOIN when:
    //   - both are changed (a removal and its replacement belong together, however the record
    //     happens to have split them), or
    //   - neither side has whitespace at the junction (the change starts or ends MID-WORD, so it
    //     takes the rest of that word with it).
    //
    // That is what makes "about thirty" -> "a minute" read as those words rather than
    // "a[-bout thirty-]", and "does" -> "needs" read whole rather than "[-doe-]{+need+}s", while a
    // heading that merely GAINED " — relay" leaves the word it grew from alone -- the addition
    // begins at a space, so it never reaches back (all three seen on screen, 2026-09-23).
    interface Token { readonly text: string; readonly kind: Kind }
    const tokens: Token[] = [];
    for (const part of run) {
      if (part.kind !== "same") { tokens.push(part); continue; }
      for (const piece of part.text.split(/(\s+)/)) if (piece !== "") tokens.push({ text: piece, kind: "same" });
    }
    const joins = (left: Token, right: Token): boolean =>
      (left.kind !== "same" && right.kind !== "same")
      || (!/\s$/.test(left.text) && !/^\s/.test(right.text));

    let at = start;
    let from = 0;
    while (from < tokens.length) {
      let to = from + 1;
      while (to < tokens.length && joins(tokens[to - 1]!, tokens[to]!)) to += 1;
      const group = tokens.slice(from, to);
      const width = group.reduce((sum, t) => sum + (t.kind === "old" ? 0 : t.text.length), 0);
      if (group.every((t) => t.kind === "same")) {
        pushSame(group.map((t) => t.text).join(""));
      } else {
        pieces.push({
          kind: "changed",
          old: group.filter((t) => t.kind !== "new").map((t) => t.text).join(""),
          now: group.filter((t) => t.kind !== "old").map((t) => t.text).join(""),
          from: at, to: at + width, seats: [...seats],
        });
      }
      at += width;
      from = to;
    }
    reset();
  };

  for (const { ch, kind, seat } of chars) {
    if (seat !== undefined && kind !== "same" && !seats.includes(seat)) seats.push(seat);
    // A LIVE space ends the region it follows: words are what a reader compares.
    if (kind === "same" && /\s/.test(ch)) {
      closeRegion();
      same += ch;
      live += ch.length; start = live;
      continue;
    }
    const last = run[run.length - 1];
    if (last !== undefined && last.kind === kind) last.text += ch; else run.push({ text: ch, kind });
    if (kind === "old") { old += ch; changed = removed = true; continue; } // a tombstone holds no live offset
    if (kind === "new") { now += ch; changed = arrived = true; live += ch.length; continue; }
    old += ch; now += ch; live += ch.length; // live text inside a word being edited is in BOTH
  }
  closeRegion();
  pushSame(same);
  return pieces;
};

/**
 * A diff reading, regrouped into words for a surface that RENDERS it.
 *
 * `diffPieces` above serves a reader that prints strings; this serves one that paints nodes. Same
 * rule, same reason: rendered node by node, a character-granularity diff shows "the app does not"
 * becoming "the desktop app needs a nudge" as `<del>oe</del>` and `<del>ot</del>` -- the letters
 * the two versions happen to share, struck one at a time (measured in a browser, 2026-09-23).
 *
 * NON-TEXT NODES SURVIVE WHOLE. An island is a comment anchor, a figure, any other island; folding
 * one into the character stream would render it as the placeholder character it displays as and
 * take the conversation hanging off it with it. So the walk regroups the text BETWEEN objects and
 * leaves every object exactly where it stood.
 *
 * Marks inside a changed region do not survive it -- a region's two versions are plain text by
 * construction, as a tombstone's already are (segment.ts's named deferral).
 */
export const wordAlignedTree = (tree: ProjTree): ProjTree => ({
  ...tree,
  children: tree.children.map(alignChild),
});

const alignChild = (child: ChildNode): ChildNode =>
  child.kind === "block" ? alignBlock(child) : { ...child, children: child.children.map(alignBlock) };

const alignBlock = (block: BlockNode): BlockNode =>
  ({ ...block, inline: alignInline(block.inline), children: block.children.map(alignBlock) });

const textOf = (node: BlockNode["inline"][number]): string => node.kind === "text" ? node.text : "";

const alignInline = (inline: BlockNode["inline"]): BlockNode["inline"] => {
  const out: BlockNode["inline"][number][] = [];
  let run: BlockNode["inline"][number][] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    // Untouched text keeps its own nodes, marks and all: regrouping is for the parts that CHANGED.
    if (!run.some((node) => node.kind === "text"
      && (node.attrs["deleted"] === true || node.attrs["inserted"] === true))) {
      out.push(...run);
    } else {
      for (const piece of collapseIfRewritten(diffPiecesOf(run, textOf))) {
        if (piece.kind === "same") {
          if (piece.text !== "") out.push({ kind: "text", text: piece.text, attrs: {} });
          continue;
        }
        const seat = piece.seats[0];
        if (piece.old !== "") {
          out.push({ kind: "text", text: piece.old, attrs: { deleted: true, ...(seat === undefined ? {} : { deletedBy: seat }) } });
        }
        if (piece.now !== "") {
          out.push({ kind: "text", text: piece.now, attrs: { inserted: true, ...(seat === undefined ? {} : { insertedBy: seat }) } });
        }
      }
    }
    run = [];
  };
  for (const node of inline) {
    if (node.kind === "text") run.push(node);
    else { flush(); out.push(node); }
  }
  flush();
  return out;
};

/**
 * How much of a passage must change before pairing words stops helping.
 *
 * Word pairing is what makes an EDIT legible: "does" -> "needs", "about thirty" -> "a minute".
 * Applied to a passage somebody rewrote outright it produces nonsense, because two unrelated
 * sentences still share letters by coincidence and the pairing dutifully reports them:
 *
 *   [-Pos-]{+Every incident gets+}[-tmortems-]{+ a written+} [-belong-]{+record+} [-in-]{+within+}
 *
 * (measured on a real record, 2026-09-24). Past this share, the passage is shown whole both ways:
 * what it said, then what it says. Half is the line because an edit that changes less than half of
 * a sentence still has a sentence for the reader to recognise; beyond that there is nothing left to
 * anchor a comparison to, and two clean versions are easier than twenty fragments.
 */
const REWRITTEN = 0.5;

/** Both versions of a passage, when pairing its words would report coincidences. */
export const collapseIfRewritten = (pieces: readonly DiffPiece[]): readonly DiffPiece[] => {
  const changed = pieces.filter((piece) => piece.kind === "changed");
  if (changed.length === 0) return pieces;
  const same = pieces.reduce((sum, p) => sum + (p.kind === "same" ? p.text.length : 0), 0);
  const goneLen = changed.reduce((sum, p) => sum + (p.kind === "changed" ? p.old.length : 0), 0);
  const cameLen = changed.reduce((sum, p) => sum + (p.kind === "changed" ? p.now.length : 0), 0);
  const share = (part: number): number => (part + same === 0 ? 0 : part / (part + same));
  // BOTH SIDES, never one. A passage that only GAINED text has not been rewritten -- reprinting
  // the sentence the addition landed in would ask the reader to read it twice -- and neither has
  // one that only lost text, which reads perfectly well struck in place.
  if (Math.min(share(goneLen), share(cameLen)) < REWRITTEN) return pieces;

  const old = pieces.map((p) => p.kind === "same" ? p.text : p.old).join("");
  const now = pieces.map((p) => p.kind === "same" ? p.text : p.now).join("");
  if (old === now) return pieces;
  const seats = [...new Set(changed.flatMap((p) => p.kind === "changed" ? p.seats : []))];
  const first = changed[0]!;
  return [{ kind: "changed", old, now, from: first.kind === "changed" ? first.from : 0, to: now.length, seats }];
};
