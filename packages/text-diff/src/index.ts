// @zettel/text-diff -- ONE algorithm, shared by three layers.
//
// Character-level LCS diff after trimming common edges, emitting minimal hunks. It lives in
// its own package because three consumers across three layers need it: the collaboration
// client's `replaceBlockText` (@zettel/collaboration), the CLI's `revise` verb
// (tools/zettel-cli/src/structured-writes.ts), and the editor's composition inverter
// (packages/view-dom/src/invert.ts).
//
// WHAT DOES NOT BELONG HERE: this is NOT a home for string utilities in general. It holds
// this diff and its result type. A second unrelated helper landing here is how a small
// package becomes the junk drawer that keeping it OUT of @zettel/model was meant to avoid --
// the model's export surface is a governed vocabulary, and a string algorithm is not part of
// it. If you need somewhere to put a string helper, that somewhere is not this file.
//
// Multi-hunk output is load-bearing, not incidental: emitting separate hunks leaves an
// unchanged middle span untouched, so its characters keep their original authorship. Pinned
// by tools/zettel-cli/test/revise.test.ts ("separate hunks so unchanged middle spans keep
// authorship") and relied on by the composition inverter for the same reason -- an autocorrect
// swap of "helo" -> "hello" must not re-ink the characters it did not change.

export interface TextHunk {
  readonly oldStart: number;
  readonly deleteCount: number;
  readonly insertText: string;
}

// Character-level LCS diff, after trimming common edges. This is deliberately local and
// dependency-free: `replaceBlockText` is a core write primitive, so the CLI can get stable block
// revisions without teaching every caller how to build safe splices.
export const textDiffHunks = (oldText: string, newText: string): TextHunk[] => {
  if (oldText === newText) return [];

  let prefix = 0;
  while (prefix < oldText.length && prefix < newText.length && oldText[prefix] === newText[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < oldText.length - prefix &&
    suffix < newText.length - prefix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) suffix++;

  const oldMid = oldText.slice(prefix, oldText.length - suffix);
  const newMid = newText.slice(prefix, newText.length - suffix);
  const n = oldMid.length;
  const m = newMid.length;
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * (m + 1));

  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = oldMid[i] === newMid[j]
        ? lcs[(i + 1) * w + j + 1]! + 1
        : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }

  const hunks: TextHunk[] = [];
  let i = 0;
  let j = 0;
  let start: number | null = null;
  let deleteCount = 0;
  let insertText = "";

  const open = () => { if (start === null) start = i; };
  const flush = () => {
    if (start === null) return;
    hunks.push({ oldStart: prefix + start, deleteCount, insertText });
    start = null;
    deleteCount = 0;
    insertText = "";
  };

  while (i < n || j < m) {
    if (i < n && j < m && oldMid[i] === newMid[j]) {
      flush();
      i++;
      j++;
    } else if (j < m && (i === n || lcs[i * w + j + 1]! >= lcs[(i + 1) * w + j]!)) {
      open();
      insertText += newMid[j]!;
      j++;
    } else {
      open();
      deleteCount++;
      i++;
    }
  }
  flush();
  return hunks;
};
