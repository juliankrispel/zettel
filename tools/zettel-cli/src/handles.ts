import type { Doc } from "@zettel/model";
import type { Thread } from "@zettel/marginalia";
import { readThreads } from "@zettel/marginalia";
import { blockReading, unlabeledHandle, type BlockReading } from "./reading.ts";

export type HandleKind = "block" | "thread" | "reply";

export type Resolved =
  | { readonly kind: "block"; readonly handle: string; readonly reading: BlockReading }
  | { readonly kind: "thread"; readonly handle: string; readonly thread: Thread }
  | { readonly kind: "reply"; readonly handle: string; readonly thread: Thread };

/**
 * The one spelling of each grain's user-facing name. Exported because the two door-specific
 * refusals hand-written in src/index.ts (react's, retract's) name a grain too, and a second
 * spelling of "REPLY" is exactly the drift this module exists to prevent.
 */
export const GRAIN_NAME: Record<HandleKind, string> = { block: "BLOCK", thread: "THREAD", reply: "REPLY" };

// Where a reader can SEE a handle of each grain. A refusal that names a grain without naming
// where to get one leaves the reader exactly where the guest was: grepping txn JSON.
const PRINTED_BY: Record<HandleKind, (dir: string) => string> = {
  block: (dir) => `'zettel read ${dir} --handles' prints one for every block`,
  thread: (dir) => `'zettel read ${dir} --comments' prints them as thread=…`,
  reply: (dir) => `'zettel read ${dir} --comments' prints them as reply=…`,
};

// The MCP-surface counterpart of PRINTED_BY: no directory (a held record's path is private,
// spec §5 — zettel_list_records already withholds it), and no CLI invocation an MCP caller
// cannot run. Wording mirrors requireQuestionParent's own MCP-aware refusal (mcp-tools.ts:64),
// which is the one place in this file's own module that already got this right.
const MCP_PRINTED_BY: Record<HandleKind, string> = {
  block: `zettel_read view="handles" lists every block`,
  thread: `zettel_read view="comments" lists them as thread=…`,
  reply: `zettel_read view="comments" lists them as reply=…`,
};

// The verb that takes the grain the reader actually has. This is the half that turns a refusal
// into a next command instead of a dead end.
const VERB_FOR: Record<HandleKind, string> = {
  block: "'zettel comment'",
  thread: "'zettel reply' / 'zettel resolve'",
  reply: "'zettel reply' / 'zettel retract'",
};

// THE FOUR NATURAL-COUNTERPART CELLS (R9, review round 3, BINDING ruling), and no others. This
// map is the same artifact as the spec's refusal/courtesy table
// (docs/superpowers/specs/2026-08-11-one-handle-grammar-design.md, § The refusal/courtesy
// table) — it exists ONLY because those four cells promise a DOOR-SPECIFIC next command that
// VERB_FOR/PRINTED_BY, keyed by grain alone, structurally cannot express:
//
//   read --block  × T → refuse → names `--thread`   (this door, same verb, other flag)
//   read --block  × R → refuse → names `--thread`   (this door, same verb, other flag)
//   read --thread × B → refuse → names `--block`    (this door, same verb, other flag)
//   retract (1st slot) × B → refuse → names `remove` (a DIFFERENT verb — a block isn't retracted)
//
// The ruling that put it here rejected the two obvious alternatives: rekeying VERB_FOR/
// PRINTED_BY door-aware (buys these four cells and a bespoke-wording obligation on every door
// forever) and amending the spec table to match shipped wording (the table is the reviewed
// PROMISE; amending it to match behaviour is the drift this slice exists to fix). A map this
// small, keyed on exactly the table's own four rows, cannot drift from the promise — but ONLY
// if it stays four rows. Do not add a fifth entry without a fifth row in that table first.
const SIBLING: ReadonlyMap<string, (dir: string, handle: string) => string> = new Map([
  ["read --block:thread", (dir: string, handle: string) => `Try 'zettel read ${dir} --thread ${handle}' instead.`],
  ["read --block:reply", (dir: string, handle: string) => `Try 'zettel read ${dir} --thread ${handle}' instead.`],
  ["read --thread:block", (dir: string, handle: string) => `Try 'zettel read ${dir} --block ${handle}' instead.`],
  ["retract:block", (dir: string, handle: string) => `Try 'zettel remove ${dir} ${handle}' instead.`],
]);

/** What is this string? One answer, for every verb. The label is stripped and never required. */
export const resolveHandle = (doc: Doc, raw: string): Resolved | null => {
  const handle = unlabeledHandle(raw);
  const reading = blockReading(doc, handle);
  if (reading !== null) return { kind: "block", handle, reading };
  for (const thread of readThreads(doc)) {
    if (thread.handle === handle) return { kind: "thread", handle, thread };
    if (thread.replies.some((reply) => reply.handle === handle)) return { kind: "reply", handle, thread };
  }
  return null;
};

/**
 * The ONLY path from a user-supplied argument to a position. No verb calls the model's raw
 * position parser on user input, so its private vocabulary cannot reach a user — that leak is
 * the finding this module exists to close, and is asserted against by construction (a
 * source-text scan across every file in src/, not just this one) in test/handles.test.ts.
 *
 * `surface` is a presentation override, not a second resolver: it changes only which
 * next-command wording a refusal quotes. Omitted (every CLI call site), it is byte-identical to
 * before — that is the regression gate test/handles.test.ts holds it to. `"mcp"` (every
 * mcp-tools.ts call site) swaps in the MCP-worded equivalent and drops the directory entirely: a
 * held record's path is private (spec §5), and an MCP caller cannot paste a `zettel …` CLI
 * invocation anyway. The four SIBLING next-commands are CLI-specific by construction (a bare
 * `zettel <verb> <dir> …` recipe), so `"mcp"` skips that clause rather than translate it.
 */
export const requireHandle = (
  doc: Doc,
  dir: string,
  raw: string,
  opts: { readonly accept: readonly HandleKind[]; readonly door: string; readonly surface?: "cli" | "mcp" },
): Resolved => {
  const handle = unlabeledHandle(raw);
  const found = resolveHandle(doc, handle);
  const takes = opts.accept.map((kind) => GRAIN_NAME[kind]).join(" or ");
  const mcp = opts.surface === "mcp";
  const printedBy = (kind: HandleKind): string => mcp ? MCP_PRINTED_BY[kind] : PRINTED_BY[kind](dir);

  if (found === null) {
    throw new Error(
      `${opts.door}: no ${takes} ${handle} in this record — ` +
      opts.accept.map((kind) => printedBy(kind)).join("; "),
    );
  }
  if (opts.accept.includes(found.kind)) return found;

  // The grain-generic base (R7) is the WHOLE refusal for every door outside the four SIBLING
  // cells (binding condition 1: this line never shrinks or changes shape because of SIBLING).
  const base =
    `${opts.door}: ${handle} names a ${GRAIN_NAME[found.kind]}, and ${opts.door} takes a ${takes}. ` +
    // Names BOTH doors (R7, review round 2, BINDING ruling): the verb that takes the grain the
    // caller HAS, and where a handle of that grain is printed. Naming only the verb told a
    // caller "use retract" without telling them where a reply= handle actually comes from, if
    // the one that just got refused is the only one they had.
    `${VERB_FOR[found.kind]} takes a ${GRAIN_NAME[found.kind]} — ${printedBy(found.kind)}; ` +
    // TERMINATED HERE, upstream: the last clause is a PRINTED_BY fragment with no stop of its
    // own, so every caller that appends a sentence — the SIBLING clause below, `append`'s
    // "Nothing was written." — ran two sentences together. That was patched downstream once
    // (structured-writes.ts, with an endsWith(".") test); one full stop at the source is the
    // whole fix, and it belongs to the sentence that is missing it.
    `${opts.accept.map((kind) => printedBy(kind)).join("; ")}.`;

  // ADDITION, never a replacement (R9, binding condition 1): only the four cells in SIBLING gain
  // this clause, appended after the grain-generic base above stays intact — and only on the CLI
  // surface: SIBLING's own recipes are `zettel <verb> <dir> …` strings, which is exactly the
  // CLI-vocabulary leak `surface: "mcp"` exists to keep out of an MCP refusal.
  const sibling = mcp ? undefined : SIBLING.get(`${opts.door}:${found.kind}`);
  throw new Error(sibling === undefined ? base : `${base} ${sibling(dir, handle)}`);
};
