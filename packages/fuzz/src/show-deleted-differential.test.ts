import { test, vi } from "vitest";
import fc from "fast-check";

// Same fuzz-timeout convention as the other property files: 2000-run fast-check
// properties over concurrent CRDT edits routinely exceed vitest's 5s default under
// parallel load. Raise the per-file timeout generously.
vi.setConfig({ testTimeout: 30_000 });

import { apply, rebase, deleterOf, type Doc, type PositionId } from "@zettel/model";
import { project } from "@zettel/projection";
import type { TextNode } from "@zettel/projection";
import { arbMultiAgentBase, arbCrossPair } from "./arbitraries.js";

// INDEPENDENT oracle: walk the doc's FULL-space runs and list every deleted text
// char with its own PositionId, in document order. (deleterOf does an independent
// owns-scan; the projection builds the tree via segment+assembleForest — two
// structurally different code paths reading the same liveness register.)
const oracleDeletedChars = (d: Doc): { ch: string; id: PositionId }[] => {
  const out: { ch: string; id: PositionId }[] = [];
  for (const r of d.store.runs()) {
    if (r.kind === "text" && r.deleted === true) {
      for (let i = 0; i < r.text.length; i++) {
        out.push({ ch: r.text[i]!, id: { agent: r.startId.agent, counter: r.startId.counter + i } });
      }
    }
  }
  return out;
};

const inlineTexts = (d: Doc, opts?: { showDeleted?: boolean }): readonly TextNode[] =>
  project(d, undefined, opts).children.flatMap((b) => flattenBlockText(b));

// A block's own inline text nodes, then its children's (doc order). Deleted text
// only ever lands in inline (v1 = text), but recurse children so the flatten is total.
type Block = ReturnType<typeof project>["children"][number];
const flattenBlockText = (b: Block): TextNode[] => [
  ...b.inline.filter((n): n is TextNode => n.kind === "text"),
  ...b.children.flatMap(flattenBlockText),
];

const checkShowDeletedDifferential = (d: Doc): void => {
  const shown = inlineTexts(d, { showDeleted: true });

  // (a) deleted-char stream: expand the projection's deleted TextNodes back to chars
  // (mergeInline may have coalesced same-deleter runs), in doc order.
  const projDeleted: { ch: string; deletedBy: unknown }[] = [];
  for (const n of shown) {
    if (n.attrs["deleted"] === true) for (const ch of n.text) projDeleted.push({ ch, deletedBy: n.attrs["deletedBy"] });
  }
  const oracle = oracleDeletedChars(d);
  if (projDeleted.length !== oracle.length) {
    throw new Error(`deleted-char count mismatch: projection=${projDeleted.length} oracle=${oracle.length}`);
  }
  for (let i = 0; i < oracle.length; i++) {
    if (projDeleted[i]!.ch !== oracle[i]!.ch) {
      throw new Error(`deleted char ${i} mismatch: projection="${projDeleted[i]!.ch}" oracle="${oracle[i]!.ch}" (order/position wrong)`);
    }
    const expected = deleterOf(d, oracle[i]!.id);
    if (expected === undefined) throw new Error(`deleterOf returned undefined for a genuinely deleted id ${JSON.stringify(oracle[i]!.id)}`);
    if (projDeleted[i]!.deletedBy !== expected) {
      throw new Error(`deleted char ${i}: deletedBy="${String(projDeleted[i]!.deletedBy)}" !== deleterOf="${expected}"`);
    }
  }

  // (b) live preservation: the showDeleted projection's NON-deleted text equals the
  // live projection's text — exactly (order + content), deletions add nothing else.
  const liveFromShow = shown.filter((n) => n.attrs["deleted"] !== true).map((n) => n.text).join("");
  const liveFromBase = inlineTexts(d).map((n) => n.text).join("");
  if (liveFromShow !== liveFromBase) {
    throw new Error(`live-text mismatch under showDeleted: "${liveFromShow}" !== base "${liveFromBase}"`);
  }
};

// Deletion-heavy multi-agent corpus (arbCrossPair: range-delete + insert-after, agents
// "s"/"t", over a 3-agent base), merged both rebase orders — the shape most likely to
// interleave tombstoned spans from different deleters between surviving live positions.
test("showDeleted deletedBy ⇔ deleterOf, and live content is preserved, over deletion-heavy merged docs", () => {
  fc.assert(
    fc.property(
      arbMultiAgentBase.chain((base) => arbCrossPair(base).map((pair) => ({ base, pair }))),
      ({ base, pair: [t1, t2] }) => {
        checkShowDeletedDifferential(base);
        checkShowDeletedDifferential(apply(apply(base, t1), rebase(t2, t1)));
        checkShowDeletedDifferential(apply(apply(base, t2), rebase(t1, t2)));
      },
    ),
    { numRuns: 2000 },
  );
});
