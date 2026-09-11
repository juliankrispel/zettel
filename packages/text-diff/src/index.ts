// @zettel/text-diff -- ONE algorithm, shared across editing and proposals.
//
// LCS diff after trimming common token edges, emitting minimal hunks. Direct edits and
// composition retain character granularity; proposals opt into whole words for readable marks.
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
// Suggestions opt into word/whitespace/punctuation tokens; ordinary edits keep character
// granularity for authorship. Both modes return UTF-16 offsets into the original strings.
export const textDiffHunks = (oldText: string, newText: string, granularity: "character" | "word" = "character"): TextHunk[] => {
  if (oldText === newText) return [];

  const tokens = (value: string): string | string[] => granularity === "word"
    ? value.match(/[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu) ?? []
    : value;
  const oldTokens = tokens(oldText), newTokens = tokens(newText);
  let prefix = 0;
  while (prefix < oldTokens.length && prefix < newTokens.length && oldTokens[prefix] === newTokens[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < oldTokens.length - prefix &&
    suffix < newTokens.length - prefix &&
    oldTokens[oldTokens.length - 1 - suffix] === newTokens[newTokens.length - 1 - suffix]
  ) suffix++;

  const oldMid = oldTokens.slice(prefix, oldTokens.length - suffix);
  const newMid = newTokens.slice(prefix, newTokens.length - suffix);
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

  let offset = typeof oldTokens === "string" ? prefix : oldTokens.slice(0, prefix).reduce((n, token) => n + token.length, 0);
  const hunks: TextHunk[] = [];
  let i = 0;
  let j = 0;
  let start: number | null = null;
  let deleteCount = 0;
  let insertText = "";

  const open = () => { if (start === null) start = offset; };
  const flush = () => {
    if (start === null) return;
    hunks.push({ oldStart: start, deleteCount, insertText });
    start = null;
    deleteCount = 0;
    insertText = "";
  };

  while (i < n || j < m) {
    if (i < n && j < m && oldMid[i] === newMid[j]) {
      flush();
      offset += oldMid[i]!.length;
      i++;
      j++;
    } else if (j < m && (i === n || lcs[i * w + j + 1]! >= lcs[(i + 1) * w + j]!)) {
      open();
      insertText += newMid[j]!;
      j++;
    } else {
      open();
      deleteCount += oldMid[i]!.length;
      offset += oldMid[i]!.length;
      i++;
    }
  }
  flush();
  return hunks;
};
