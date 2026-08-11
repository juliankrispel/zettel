// The scrubber's DOM-free model: what the strip draws, and where the handle sits.
//
// This file builds no DOM and reads no Doc. It exists so the parts of the time machine that are
// pure arithmetic can be tested without a browser, and so the surface layer is left with only the
// things that genuinely need one.
//
// The key type is STRUCTURAL rather than `OrderKey` from `@zettel/editor-core`: the whole need here
// is an agent name and an ordinal, and a package should not take a dependency to colour a tick.
import { agentColor } from "./agent-color.js";

export interface OrderedKey {
  readonly seq: number;
  readonly agent: string;
  readonly counter: number;
}

export interface Tick {
  /** The log index this tick scrubs to. `docAt(index + 1)` is the doc just after it. */
  readonly index: number;
  readonly agent: string;
  /** The agent's colour -- the same assignment the panel, roster and chips use. One rule, five duties. */
  readonly color: string;
  readonly seq: number;
}

export const ticksFrom = (keys: readonly OrderedKey[]): readonly Tick[] =>
  keys.map((k, index) => ({ index, agent: k.agent, color: agentColor(k.agent), seq: k.seq }));

/** A scrub position is a COUNT of applied transactions in [0, count]: 0 is base, `count` is now. */
export const clampPosition = (pos: number, count: number): number =>
  Math.max(0, Math.min(Math.trunc(pos), count));

export const stepPosition = (pos: number, delta: number, count: number): number =>
  clampPosition(pos + delta, count);
