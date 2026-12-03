// @vitest-environment jsdom
//
// THE FIRST WHOLE-RECORD RATCHET TURN. `enumerateHostBindings` used to discover an empty island
// set by draining `store.runs()` after every commit. This gate wraps successor stores too -- the
// blind spot explicitly disclosed by reading-migration.test.ts -- then drives a real keystroke.
// The initial mount and Reading cold-start happen before the counter reset. What remains is the
// commit/render half whose unconditional walk this slice removes.
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  doc, marker, pid, readingOf, text,
  type Chunk, type ChunkId, type Run, type RunStore,
} from "@zettel/model";
import type { MountHandle } from "./mount.js";
import { mount } from "@zettel/test-islands/bound";

interface Counts {
  runsCalls: number;
  runsVisited: number;
  runsStacks: string[];
}

const instrumentSuccessors = (initial: RunStore): { store: RunStore; counts: Counts } => {
  const counts: Counts = { runsCalls: 0, runsVisited: 0, runsStacks: [] };
  const wrap = (base: RunStore): RunStore => {
    function* countedRuns(): Generator<Run> {
      counts.runsCalls++;
      counts.runsStacks.push(new Error("store.runs() opened here").stack ?? "<no stack>");
      for (const run of base.runs()) {
        counts.runsVisited++;
        yield run;
      }
    }
    return Object.freeze({
      ...base,
      chunks: (): Iterable<Chunk> => base.chunks(),
      chunk: (id: ChunkId): Chunk | undefined => base.chunk(id),
      runs: countedRuns,
      applySplice: (...args: Parameters<RunStore["applySplice"]>) =>
        wrap(base.applySplice(...args)),
      replaceRun: (...args: Parameters<RunStore["replaceRun"]>) => wrap(base.replaceRun(...args)),
    });
  };
  return { store: wrap(initial), counts };
};

let root: HTMLElement;
let handle: MountHandle | undefined;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  handle?.destroy();
  handle = undefined;
  root.remove();
});

test("an island-free keystroke does not open the whole-record runs door to refresh host bindings", () => {
  const base = doc(marker(pid("plain", 0), "paragraph"), text(pid("plain", 1), "hello"));
  const { store, counts } = instrumentSuccessors(base.store);
  handle = mount(root, { ...base, store }, { peer: "writer" });

  // Prime the same Reading memo entry the input path uses, then isolate the commit/render half.
  readingOf(handle.getDoc());
  counts.runsCalls = 0;
  counts.runsVisited = 0;
  counts.runsStacks = [];

  const paragraph = root.querySelector("p");
  const node = paragraph?.firstChild;
  if (!(node instanceof Text)) throw new Error("fixture did not render one paragraph text node");
  const range = document.createRange();
  range.setStart(node, node.data.length);
  range.collapse(true);
  const selection = window.getSelection();
  if (selection === null) throw new Error("no window Selection available");
  selection.removeAllRanges();
  selection.addRange(range);

  root.dispatchEvent(new InputEvent("beforeinput", {
    inputType: "insertText",
    data: "!",
    cancelable: true,
    bubbles: true,
  }));

  expect(root.querySelector("p")?.textContent).toBe("hello!");
  // One separate whole-record read still opens runs() on this gesture: txn-loop.hasNoBlocks,
  // outside the whole-record fence's current directory set. This slice's claim is narrower and
  // directly observed: no stack may lead through enumerateHostBindings. Restoring that one old
  // loop makes this fail even while the unrelated count remains stable.
  expect(
    counts.runsStacks.filter((stack) => stack.includes("enumerateHostBindings")),
    `enumerateHostBindings still materialised the committed record:\n${counts.runsStacks.join("\n---\n")}`,
  ).toEqual([]);
});
