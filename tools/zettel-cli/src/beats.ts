// A reply is a TURN, and a turn is one point.
//
// The margin is a conversation surface, so the model already decided this unit: every reply
// carries its own handle precisely so it can be answered at its address. A deep answer arriving
// as one slab is the CLI-shaped anomaly -- not because the depth is unwanted, but because four
// points under one handle cannot be answered one at a time.
//
// The record has always permitted several replies to one thread; agents did not write them
// because four beats cost four process invocations and `reply <dir> <thread> <markdown>` implies
// one blob. This module makes one invocation yield several turns, so the house grain is the path
// of least resistance rather than a discipline asked for in prose.
//
// AN AFFORDANCE, NOT A MANDATE: markdown with no separator is one beat, byte-identical to what
// the door accepted before. Nothing is ever split that did not ask to be.
import { BLOCK_START_CONSTRUCTS } from "@zettel/markdown";

/** Exactly three hyphens on their own line. Trailing whitespace is forgiven; leading is not. */
const SEPARATOR_RE = /^---[ \t]*$/;

// The parser's OWN fence test, borrowed rather than re-spelled. A splitter that disagreed with
// the parser about where a fence ends would cut a code block in half and file two broken beats,
// and the way that disagreement arrives is someone editing FENCE_RE in parse.ts without knowing
// this file exists. `BLOCK_START_CONSTRUCTS` is the seam parse.ts already uses internally for
// the same reason ("in place of a hand-written copy of the four checks above").
//
// Absence REFUSES: if the construct is ever renamed away, this throws at load. Degrading to
// "never in a fence" would silently start splitting code blocks -- the failure this guard exists
// to prevent, arriving through the guard's own back door.
const fenceConstruct = BLOCK_START_CONSTRUCTS.find((c) => c.name === "fence");
if (fenceConstruct === undefined) {
  throw new Error(
    "zettel beats: @zettel/markdown no longer exports a 'fence' block construct, so the beat " +
    "splitter cannot tell where a code block ends. Refusing to load rather than split fences.",
  );
}
const isFenceLine = fenceConstruct.test;

/**
 * Split reply markdown into beats on `---` lines, one beat per turn.
 *
 * Separators inside a fenced code block are content, not separators: a code block is one beat by
 * nature. Blockquotes need no such guard -- every line inside one carries its `>` prefix, so it
 * can never equal `---`.
 *
 * Empty beats (adjacent, leading, or trailing separators) are dropped rather than written as
 * blank replies. Markdown that is nothing but separators yields no beats at all, which the
 * callers refuse rather than turning into silence.
 */
export const splitBeats = (markdown: string): string[] => {
  const beats: string[] = [];
  let current: string[] = [];
  let inFence = false;

  const flush = (): void => {
    const beat = current.join("\n").trim();
    if (beat !== "") beats.push(beat);
    current = [];
  };

  for (const line of markdown.split("\n")) {
    if (isFenceLine(line)) inFence = !inFence;
    else if (!inFence && SEPARATOR_RE.test(line)) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return beats;
};
