import type { Doc } from "@zettel/model";
import type { Thread } from "@zettel/marginalia";
import { readThreads } from "@zettel/marginalia";
import { blockReading, unlabeledHandle, type BlockReading } from "./reading.ts";

export type HandleKind = "block" | "thread" | "reply";

export type Resolved =
  | { readonly kind: "block"; readonly handle: string; readonly reading: BlockReading }
  | { readonly kind: "thread"; readonly handle: string; readonly thread: Thread }
  | { readonly kind: "reply"; readonly handle: string; readonly thread: Thread };

const GRAIN: Record<HandleKind, string> = { block: "BLOCK", thread: "THREAD", reply: "REPLY" };

// Where a reader can SEE a handle of each grain. A refusal that names a grain without naming
// where to get one leaves the reader exactly where the guest was: grepping txn JSON.
const PRINTED_BY: Record<HandleKind, (dir: string) => string> = {
  block: (dir) => `'zettel read ${dir} --handles' prints one for every block`,
  thread: (dir) => `'zettel read ${dir} --comments' prints them as thread=…`,
  reply: (dir) => `'zettel read ${dir} --comments' prints them as reply=…`,
};

// The verb that takes the grain the reader actually has. This is the half that turns a refusal
// into a next command instead of a dead end.
const VERB_FOR: Record<HandleKind, string> = {
  block: "'zettel comment'",
  thread: "'zettel reply' / 'zettel resolve'",
  reply: "'zettel reply' / 'zettel retract'",
};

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
 */
export const requireHandle = (
  doc: Doc,
  dir: string,
  raw: string,
  opts: { readonly accept: readonly HandleKind[]; readonly door: string },
): Resolved => {
  const handle = unlabeledHandle(raw);
  const found = resolveHandle(doc, handle);
  const takes = opts.accept.map((kind) => GRAIN[kind]).join(" or ");

  if (found === null) {
    throw new Error(
      `${opts.door}: no ${takes} ${handle} in this record — ` +
      opts.accept.map((kind) => PRINTED_BY[kind](dir)).join("; "),
    );
  }
  if (opts.accept.includes(found.kind)) return found;

  throw new Error(
    `${opts.door}: ${handle} names a ${GRAIN[found.kind]}, and ${opts.door} takes a ${takes}. ` +
    // Names BOTH doors (R7, review round 2, BINDING ruling): the verb that takes the grain the
    // caller HAS, and where a handle of that grain is printed. Naming only the verb told a
    // caller "use retract" without telling them where a reply= handle actually comes from, if
    // the one that just got refused is the only one they had.
    `${VERB_FOR[found.kind]} takes a ${GRAIN[found.kind]} — ${PRINTED_BY[found.kind](dir)}; ` +
    opts.accept.map((kind) => PRINTED_BY[kind](dir)).join("; "),
  );
};
