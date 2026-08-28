import { Client, listDepthOf, emptyMarkdownRefusal } from "@zettel/collaboration";
import { txnFromJson } from "@zettel/collaboration";
import type { TxnFile } from "@zettel/collaboration";
import { serializePositionId, type Doc } from "@zettel/model";
import { readDir, withTxnMessage, writeTxn } from "./doc-io.ts";
import { bodyReadings, blockReading } from "./reading.ts";
import { appendPlacement } from "./structured-writes.ts";
import { readStructuredInput } from "./structured-input.ts";
import { parseBlocks, validateBlocks } from "./block-input.ts";

// `zettel append <dir> <markdown>` — the CLI's prose write path (spec § G), plus
// `zettel append --blocks <- | PATH> <dir>` — the structured door onto the SAME verb (spec
// slice: "structured writes v2"). Append-only at document end; markdown subset via Client.append,
// structured blocks via Client.appendBlocks; seat via requireAgent (caller-enforced by the
// dispatch layer). One txn per call, whichever door minted it.
export interface AppendOptions {
  readonly before?: string | null;
  readonly after?: string | null;
  readonly message?: string | null;
  /** `- | PATH` per readStructuredInput. Mutually exclusive with non-empty markdown text. */
  readonly blocks?: string | null;
  /** The user-facing verb whose placement flag is being resolved. */
  readonly placementDoor?: "append" | "image";
  /**
   * `meta.door` for the write this call mints — a REQUIRED parameter of the call, never a
   * constant read off `cmdAppend` itself: `cmdImage` reaches the record THROUGH this function,
   * and a door stamped as a constant in here would label every image write append/markdown,
   * silently swallowing a door from the count. No default (Task 6b fix round 1, Finding 1): this
   * used to be optional with a `?? "append/blocks"/"append/markdown"` fallback computed inside
   * `cmdAppend`, which is exactly the silent gap this task exists to close — a caller could
   * compile clean while minting an unnamed (or wrongly-named) door. The one caller that used to
   * lean on the fallback (`index.ts`'s plain `append` dispatch) now computes the same door at
   * ITS OWN call site, where the verb is known, same as `cmdImage`'s `door: "image"`.
   */
  readonly door: string;
  /** Runs after parsing/placement validation but before the transaction becomes durable. */
  readonly prepareWrite?: () => void;
}

const createdBlockHandles = (doc: Doc, fileJson: string): readonly string[] => {
  const markerHandles = txnFromJson(fileJson).ops.flatMap((op) =>
    op.op === "splice" && op.insert !== undefined
      ? op.insert.content
        .filter((run) => run.kind === "marker")
        .map((run) => serializePositionId(run.id))
      : [],
  );
  const readings = new Map(bodyReadings(doc).map((reading) => [reading.handle, reading]));
  return markerHandles.map((handle) => {
    const reading = readings.get(handle);
    if (reading === undefined) throw new Error(`new block ${handle} has no reading`);
    return reading.handle;
  });
};

const MAX_PRINTED_HANDLES = 10;

// The txn FILENAME stays, LABELLED. The reported defect was an unexplained `1-1132` that a
// reader reasonably guessed was a byte count — not the filename itself, which is the one
// actionable thing on this line: it names the file to stage, in a repo where records are
// committed on their own (AGENTS.md). Dropping it to remove the confusing number would trade a
// wrong mental model for a missing fact. `txn=` supplies the missing noun, and the range needs
// no further gloss once the reader knows they are looking at a filename.
const appendConfirmation = (doc: Doc, fileJson: string, fileName: string, seat: string, placed: string): string => {
  try {
    const handles = createdBlockHandles(doc, fileJson);
    const noun = handles.length === 1 ? "block" : "blocks";
    const shown = handles.slice(0, MAX_PRINTED_HANDLES);
    const omitted = handles.length - shown.length;
    return [
      `appended ${handles.length} ${noun} as ${seat}${placed}  txn=${fileName}`,
      ...shown.map((handle) => `  block=${handle}`),
      ...(omitted === 0 ? [] : [`  … ${omitted} more block handles (read --handles shows all)`]),
    ].join("\n");
  } catch {
    return `appended as ${seat}${placed}  txn=${fileName}\n  block handles unavailable (append succeeded)`;
  }
};

export const cmdAppend = (dir: string, markdown: string, seat: string, opts: AppendOptions): void => {
  const blocksInput = opts.blocks ?? null;
  const hasMarkdown = !!markdown && !!markdown.trim();
  // Two doors, one verb — refuse before EITHER door reads anything (readDir, stdin), so a
  // caller who typed both by mistake never pays for a partial parse before finding out.
  if (blocksInput !== null && hasMarkdown) {
    throw new Error(
      "zettel append: --blocks and markdown text are two doors to one verb; pass one. Nothing was written.",
    );
  }
  // Rows 80/82: the shared refusal, naming the verb the caller typed. This literal used to be
  // duplicated here and in client-core, and both copies said "append" whatever door was used.
  if (blocksInput === null && !hasMarkdown) throw new Error(emptyMarkdownRefusal(opts.door));

  const { baseJson, txns } = readDir(dir);
  const client = new Client(seat, baseJson, txns);
  const placement = appendPlacement(
    client.doc,
    dir,
    opts.before ?? null,
    opts.after ?? null,
    opts.placementDoor ?? "append",
  );

  // Read BEFORE either mint (Task 6b): `door` is a birth-time parameter to the Client verb
  // itself, not a post-hoc patch, so it must exist before `client.appendBlocks`/`append`/
  // `appendAt` is ever called. `opts.door` is required (fix round 1, Finding 1) -- no `??`
  // fallback here anymore; the caller names it.
  const door = opts.door;
  let minted: TxnFile;
  if (blocksInput !== null) {
    // RULING B (block-input.ts): a placement parent is checked exactly like any other parent,
    // so its LIVE type is resolved here rather than passed as a synthetic value -- `null` means
    // root, and validateBlocks always runs canContain against it, never skips the check.
    const typeOfHandle = (handle: string): string | null => blockReading(client.doc, handle)?.blockType ?? null;
    // FIX ROUND 3: `listDepthOf` wants a `PositionId`, and `blockReading`'s row already carries
    // one -- `markerId` (reading.ts: "The marker's identity. `handle` is its serialization --
    // carry this and nothing re-parses it."). Taking it from there -- rather than re-deriving a
    // PositionId from the raw handle string directly in this verb -- is what this src file's own
    // allowlist gate (handles.test.ts) polices: see that test for why the explanation of what it
    // scans for, and why, belongs there rather than here.
    // FIX ROUND 2: the record-aware twin of typeOfHandle -- `listDepthOf` walks the LIVE doc's
    // real parent chain, so a handle from an earlier append that is already nested reports its
    // true depth here, not zero. This is what makes the nesting ceiling record-aware rather
    // than write-scoped (see block-input.ts's validateBlocks for why write-scoped isn't enough).
    const listDepthOfHandle = (handle: string): number => {
      const markerId = blockReading(client.doc, handle)?.markerId;
      return markerId === undefined ? 0 : listDepthOf(client.doc, markerId);
    };
    const placementParentType = placement.parent === undefined
      ? null
      : typeOfHandle(serializePositionId(placement.parent));
    // No handle round-trip needed here: `placement.parent` is already a live `PositionId`
    // (structured-writes.ts's `appendPlacement`), so it goes straight to `listDepthOf`.
    const placementParentDepth = placement.parent === undefined ? 0 : listDepthOf(client.doc, placement.parent);
    const parsed = parseBlocks(readStructuredInput(blocksInput, "blocks"));
    validateBlocks(parsed, typeOfHandle, placementParentType, listDepthOfHandle, placementParentDepth);
    minted = placement.at === undefined
      ? client.appendBlocks(parsed, undefined, undefined, door, Date.now())
      : client.appendBlocks(parsed, placement.at, placement.parent, door, Date.now());
  } else {
    minted = placement.at === undefined
      ? client.append(markdown, door, Date.now())
      : client.appendAt(markdown, placement.at, placement.parent, door, Date.now());
  }
  const file = withTxnMessage(minted, opts.message ?? null);
  // Echo the seat: a seat you cannot see is a seat you cannot notice is wrong, and in an
  // append-only record noticing late is noticing too late.
  const placed = placement.target === null ? "" : ` ${opts.before !== null && opts.before !== undefined ? "before" : "after"} ${placement.target}`;
  // Derive every fallible display detail before the durable write and reduce failure to a useful
  // fallback. Once writeTxn succeeds, the only remaining operation is printing this inert string:
  // a reading/projection failure can never turn a completed append into silent output.
  const confirmation = appendConfirmation(client.doc, file.json, file.name, seat, placed);
  // Image import uses this boundary: an invalid placement must not copy orphaned bytes, while a
  // failed copy must never leave the record pointing at an asset that does not exist.
  opts.prepareWrite?.();
  writeTxn(dir, file);
  console.log(confirmation);
};
