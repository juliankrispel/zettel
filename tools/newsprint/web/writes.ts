// tools/newsprint/web/writes.ts
//
// THE ONE WRITE DOOR (Task 8, G6/G9). Until now only the @zettel/editor mount minted position
// ids for this seat (M1: type, and heading keybindings). This module is the first thing that
// makes the CLIENT mint too -- thread islands, reply blocks, mark ids -- which means TWO
// allocators are now live under ONE agent. That is exactly the collision class `seatAllocator`
// (main.ts) exists to prevent: the editor's own allocator only ever learns about ids the
// Client mints by OBSERVING them, and the one place it observes anything is
// `editor.observeIds` (ADR 023 amendment; packages/view-dom/src/mount.ts's `observeIds`,
// `alloc.observe` walked over every op the txn carries, with no `apply()`/render beside it --
// `editor.applyExternal` is what did this before ADR 023, and is no longer called from here).
// So every verb here follows the exact same shape:
//
//   1. flush the scheduler (so the Client's own doc, which the write anchors against, is not
//      lagging behind a typing burst the editor has already committed but the wire hasn't seen
//      yet -- the commit-scheduler batches "edit"-origin commits for ~500ms);
//   2. refuse to mint if anything is still pending after that flush -- `scheduler.flush()` is a
//      deliberate NO-OP while an IME composition is open (commit-scheduler.ts's `setComposing`
//      doc comment), so surviving pending work after a flush is precisely the signal that the
//      doc is not safe to anchor to, not a transient we should retry past;
//   3. call the `Client` verb (mints ids from the Client's OWN allocator, against the Client's
//      OWN doc);
//   4. `post` the resulting txn file to the wire (same "the record heard it" contract every
//      other write in this surface honors);
//   5. feed the SAME txn's ids to the editor's allocator via `editor.observeIds` (ADR 023
//      amendment) -- this is the step that closes the two-allocators-one-seat gate: the
//      editor's `seatAllocator` only ever learns about ids the Client mints by observing them,
//      and this is the one place it observes anything. Skipping this step does not fail
//      loudly -- it fails as a duplicate-id generator with a latency fuse, the exact hazard
//      writes.test.ts's `idsUnder` gate exists to catch;
//   6. hand the write to the SAME peer-render boundary (boundary-render.ts) every peer arrival
//      goes through (`boundary.writeArrived()`), rather than calling `editor.setDoc` directly.
//      Task 8 fix round 1, Finding 1: a direct `setDoc` here consulted no composition gate at
//      all, where the `applyExternal` this replaced buffered behind mount's -- and step 2's
//      `pendingCount() > 0` refusal is not a substitute, because it has a false negative when a
//      composition is open but the scheduler has already drained (IME input commits nothing
//      until compositionend, so a fresh composition can open with nothing pending). Routing
//      through the boundary fixes this by construction: it defers to compositionend exactly
//      like a peer arrival would, instead of reconciling the DOM out from under a live IME
//      session.
import type { Editor } from "@zettel/editor";
import { boundaryAfterBlock } from "@zettel/editor";
import {
  addColumn,
  addRow,
  liveColIds,
  liveRowIds,
  mergeCells,
  removeColumn,
  removeRow,
  resolveMerges,
  tableIsland,
  unmergeCells,
  type TableProps,
} from "@zettel/island-table";
import { bodyEndOffset, parseMentions, type ReplyInputBlock, type RulingTarget } from "@zettel/marginalia";
import {
  marker,
  offsetOf,
  pidEquals,
  serializePositionId,
  spliceAt,
  tx,
  type Doc,
  type IslandRun,
  type PositionId,
  type Transaction,
} from "@zettel/model";
import type { Client } from "../../collab-proto/src/client-core.ts";
import type { CommitScheduler } from "./commit-scheduler.ts";
import type { PeerRenderBoundary } from "./boundary-render.ts";
import { txnFromJson, txnOf } from "../../collab-proto/src/txn-io.ts";

// Thrown by `ensureFlushed`'s guard, below. A DEDICATED type (not a bare `Error`) so a caller
// (main.ts) can catch exactly THIS refusal and show it, without mistaking some other,
// unrelated throw from deeper in a verb's call chain for "an IME composition is open" and
// silently mis-explaining it. See main.ts's own `reportRefusal` -- the fix for the finding
// that this refusal used to reach a bare DOM listener with no catch at all, so a reader who
// clicked Resolve mid-composition saw nothing happen.
export class MintRefusedError extends Error {}

export interface InsertedTable {
  /** The paragraph block that owns the table, suitable as a later insertion anchor. */
  readonly block: string;
  readonly island: PositionId;
  readonly rows: readonly PositionId[];
  readonly columns: readonly PositionId[];
}

export interface WriteDeps {
  readonly client: Client;
  readonly editor: Editor;
  readonly scheduler: CommitScheduler;
  // Task 8 fix round 1, Finding 1: the SAME boundary instance `main.ts` hands peer arrivals
  // to (`live-sync.ts`'s `LiveSync.boundary`) -- not a fresh one. Sharing the instance is what
  // coalesces a write-door mint racing an open composition with any peer arrival racing the
  // same window into one owed render.
  readonly boundary: PeerRenderBoundary;
  readonly mentionableSeats?: () => readonly string[];
  // Time machine fix round 1, CRITICAL -- made REQUIRED by the final whole-branch review (F).
  //
  // It shipped OPTIONAL, so that the existing construction sites in the tests kept compiling
  // unchanged. That convenience was a reopened door: ONE production site supplies it, and a future
  // second that simply forgot would get NO refusal and no compiler complaint -- silently restoring
  // the exact half-completed write this branch closed, in the surface's newest and least-walked
  // code path. Required makes forgetting a `tsc` error instead of a latent record corruption, and
  // the price is one explicit `() => true` at each test construction site, which also states what
  // those fixtures were tacitly assuming all along.
  //
  // `ensureFlushed` consults it as the very FIRST thing every verb does -- before
  // `client.<verb>()` mints anything, before `post()` writes a single byte to the wire. Without
  // this, an editor absent when a verb runs let a write reach `postAndApply`: `client.<verb>()`
  // mints, `post()` WRITES THE TXN TO THE RECORD, and only THEN does `editor.observeIds(...)`
  // throw on the missing `MountHandle` -- a half-completed write where the record has learned
  // something the local allocator never will. The editor is a REAL absence, not a hypothetical
  // one: there is no editor between `editor.destroy()` and the next `mountEditor()` call (boot's
  // first mount, or any future remount) -- the original discovery route was the time machine's
  // scrub mode tearing the `Editor` down entirely for the whole of a scrub session (Task 8
  // retired scrub; the absence it exposed did not retire with it). Refusing here, atomically,
  // before the mint, is what the existing
  // `catch (err) { if (!(err instanceof MintRefusedError)) throw err; reportRefusal(); }` blocks
  // at every one of this writer's seven call sites (main.ts) already handle correctly --
  // "unreachable or refused atomically", never "reachable and half-completes".
  readonly editorReady: () => boolean;
  /** Observe the exact minted transaction against the Client's post-write document. */
  readonly onApplied?: (txn: Transaction, postDoc: Doc) => void;
  post(file: { name: string; json: string }): void;
}

export interface Writer {
  comment(from: number, to: number): string;
  replyBlocks(handle: string, blocks: readonly ReplyInputBlock[]): void;
  resolve(handle: string): void;
  reopen(handle: string): void;
  image(src: string, alt: string, afterBlock?: string): string;
  /** Insert a table as its own paragraph block, after `afterBlock` or at body end. */
  insertTable(rowCount: number, columnCount: number, afterBlock?: string): InsertedTable;
  addTableRow(island: PositionId, after: PositionId | "start"): PositionId;
  addTableColumn(island: PositionId, after: PositionId | "start"): PositionId;
  removeTableRow(island: PositionId, row: PositionId): void;
  removeTableColumn(island: PositionId, column: PositionId): void;
  /** Merge one contiguous rectangular selection; cell documents remain intact underneath. */
  mergeTableCells(island: PositionId, rows: readonly PositionId[], columns: readonly PositionId[]): PositionId;
  /** Remove an effective merge so every preserved cell document is rendered again. */
  splitTableMerge(island: PositionId, merge: PositionId): void;
  deleteTable(island: PositionId): void;
  // `target` is the thing being reacted TO -- the thread's own handle for the opening comment,
  // or a reply's handle for that reply. `thread` is always the thread the island op is filed
  // against. They differ for every per-reply reaction, which is what makes those addressable.
  // `value` is the state to move to: true adds, false retracts.
  react(thread: string, target: string, emoji: string, value: boolean): void;
  retractReply(thread: string, replyHandle: string): void;
  // In-place edit. The reply's range is derived from `replyHandle` inside the builder, at the
  // moment the mint runs -- never captured when the edit opened on screen (ADR 024).
  editReplyBlocks(thread: string, replyHandle: string, blocks: readonly ReplyInputBlock[]): void;
  // THE TAP (Task 6, docs/question-cards spec): one transaction, three acts (chosen mark,
  // status=decided mark, thread+reply) -- see `buildQuestionRuling`'s own doc comment
  // (@zettel/marginalia's comments.ts) for why they cannot be three separate write-door calls.
  // Returns the thread handle, same shape as `comment` above.
  rule(question: RulingTarget, option: RulingTarget, asker: string, optionText: string): string;
}

export const createWriter = (deps: WriteDeps): Writer => {
  const { client, editor, scheduler, post } = deps;

  // Step 1 + 2 of every verb, factored once: flush whatever burst preceded this call, then
  // refuse rather than ANCHOR against a doc that might still be stale. This is an anchoring
  // guard only, not a rendering one -- it answers "is the Client's doc current enough to build
  // a comment/reply/resolve/reopen against", not "is it safe to paint". Composition is one way
  // a flush can fail to drain (commit-scheduler.ts never flushes mid-composition), so surviving
  // pending work after the flush is A signal of composition, but not the ONLY one that matters
  // downstream: a composition can be open with nothing pending at all (IME input commits
  // nothing until compositionend), which this check cannot see and does not need to -- that
  // case is `postAndApply`'s `boundary.writeArrived()` to catch (Finding 1), via the real
  // composition gate (`editor.isComposing()`), not this proxy.
  const ensureFlushed = (): void => {
    // The atomic refusal (fix round 1, Critical). Checked FIRST, before the flush and before
    // any Client verb runs -- an absent editor is not a "flush left work pending" situation,
    // it is "there is nothing for this write to feed its ids to", and the two must not be
    // conflated into one message or one code path.
    if (!deps.editorReady()) {
      throw new MintRefusedError(
        "newsprint: refusing to mint -- the document editor is not mounted",
      );
    }
    scheduler.flush();
    if (scheduler.pendingCount() > 0) {
      throw new MintRefusedError(
        "newsprint: refusing to mint against a doc with pending local edits (an IME composition is likely open) -- flush left work pending",
      );
    }
  };

  // Steps 4-6, factored once: post to the wire, feed the SAME transaction's ids to the
  // editor's allocator (observeIds -- ADR 023 amendment), then hand the render to the shared
  // boundary rather than calling `editor.setDoc` here directly (Finding 1, see this file's own
  // header comment). `ensureFlushed` already guarantees the scheduler is clean, so the
  // boundary's own flush-if-dirty step is a no-op here in the ordinary case -- what the
  // boundary actually buys THIS call site is the composing() check `setDoc` itself never
  // performed.
  //
  // `resolveAgainst: client.doc` (final whole-branch review, C1) is load-bearing, not a
  // micro-optimisation. Every verb above mints THROUGH the Client, so the Store already holds
  // this transaction; the EDITOR's doc, by contrast, is stale by construction on exactly the
  // path step 6 exists for -- a composition is open, the render is owed, and the thread island
  // a `resolve`/`reopen` targets is therefore absent from the editor's doc. Resolving the
  // island's type against a doc that lacks it silently drops the change's own freshly-minted
  // id, and nothing ever re-walks it (`setDoc` is a bare doc-replace), so the editor's next
  // local mint reuses a counter the record already spent. Naming the Store's doc makes the
  // clock walk independent of render state, which is the whole point of "learning is decoupled
  // from rendering".
  // meta.door, per verb (Task 6b): `envelopeOf` (txn-io.ts) now takes a required `door`
  // parameter, and `client.<verb>()` threads it straight through to the envelope at birth --
  // there is no longer a post-hoc `{name, json}` to decode/patch/re-encode here (the old
  // `withDoor` helper this module carried, mirroring `zettel-cli`'s own `withTxnDoor`, is
  // retired: setting the door at birth made it redundant).
  const postAndApply = (file: { name: string; json: string }): void => {
    post(file);
    const txn = txnOf(txnFromJson(file.json));
    editor.observeIds(txn, { resolveAgainst: client.doc });
    deps.onApplied?.(txn, client.doc);
    deps.boundary.writeArrived();
  };

  const tableRun = (doc: Doc, id: PositionId): IslandRun => {
    if (doc.store.isDeleted(id)) throw new Error("table: this table is no longer live");
    // Direct id-indexed lookup: `runsFrom` reaches the containing run in O(log n), and taking
    // exactly its first yield keeps this a one-run read rather than a record walk on a click.
    const found = doc.store.runsFrom(id)[Symbol.iterator]().next().value;
    if (found === undefined || found.kind !== "island" || !pidEquals(found.id, id) || found.islandType !== "table") {
      throw new Error("table: the selected table is no longer available");
    }
    return found;
  };

  const positiveDimension = (name: string, value: number): number => {
    if (!Number.isInteger(value) || value < 1 || value > 20) {
      throw new Error(`table: ${name} must be an integer from 1 to 20`);
    }
    return value;
  };

  return {
    comment(from, to) {
      ensureFlushed();
      const { file, handle } = client.comment(from, to, "editor/comment");
      postAndApply(file);
      return handle;
    },
    replyBlocks(handle, blocks) {
      ensureFlushed();
      const file = client.replyBlocks(handle, parseMentions(blocks, deps.mentionableSeats?.() ?? []), "editor/replyBlocks");
      postAndApply(file);
    },
    resolve(handle) {
      ensureFlushed();
      const file = client.resolve(handle, "editor/resolve");
      postAndApply(file);
    },
    reopen(handle) {
      ensureFlushed();
      const file = client.reopen(handle, "editor/reopen");
      postAndApply(file);
    },
    react(thread, target, emoji, value) {
      ensureFlushed();
      postAndApply(client.react(thread, target, emoji, value, "editor/react"));
    },
    retractReply(thread, replyHandle) {
      ensureFlushed();
      postAndApply(client.retractReply(thread, replyHandle, "editor/retractReply"));
    },
    editReplyBlocks(thread, replyHandle, blocks) {
      ensureFlushed();
      postAndApply(client.editReplyBlocks(
        thread, replyHandle, parseMentions(blocks, deps.mentionableSeats?.() ?? []), "editor/editReplyBlocks",
      ));
    },
    image(src, alt, afterBlock) {
      ensureFlushed();
      const at = afterBlock === undefined ? undefined : boundaryAfterBlock(client.doc, afterBlock) ?? undefined;
      const inserted = client.insertImage(src, alt, "editor/image", at);
      postAndApply(inserted.file);
      return inserted.block;
    },
    insertTable(rowCount, columnCount, afterBlock) {
      ensureFlushed();
      const rows = positiveDimension("row count", rowCount);
      const columns = positiveDimension("column count", columnCount);
      let inserted: InsertedTable | null = null;
      const file = client.edit((doc, alloc) => {
        const blockId = alloc.alloc(1)[0]!;
        const islandId = alloc.alloc(1)[0]!;
        const rowIds = alloc.alloc(rows);
        const columnIds = alloc.alloc(columns);
        const requested = afterBlock === undefined ? null : boundaryAfterBlock(doc, afterBlock);
        const at = requested ?? bodyEndOffset(doc);
        inserted = {
          block: serializePositionId(blockId),
          island: islandId,
          rows: rowIds,
          columns: columnIds,
        };
        return tx(
          { origin: "table", agent: client.agent },
          spliceAt(doc, at, 0, [
            marker(blockId, "paragraph"),
            tableIsland(islandId, rowIds, columnIds),
          ]),
        );
      }, "editor/table");
      postAndApply(file);
      if (inserted === null) throw new Error("table: insert produced no table");
      return inserted;
    },
    addTableRow(island, after) {
      ensureFlushed();
      let added: PositionId | null = null;
      const file = client.edit((doc, alloc) => {
        tableRun(doc, island);
        added = alloc.alloc(1)[0]!;
        return tx({ origin: "table", agent: client.agent }, addRow(island, added, after));
      }, "editor/table-row");
      postAndApply(file);
      if (added === null) throw new Error("table: row insert produced no row");
      return added;
    },
    addTableColumn(island, after) {
      ensureFlushed();
      let added: PositionId | null = null;
      const file = client.edit((doc, alloc) => {
        tableRun(doc, island);
        added = alloc.alloc(1)[0]!;
        return tx({ origin: "table", agent: client.agent }, addColumn(island, added, after));
      }, "editor/table-column");
      postAndApply(file);
      if (added === null) throw new Error("table: column insert produced no column");
      return added;
    },
    removeTableRow(island, row) {
      ensureFlushed();
      const file = client.edit((doc, alloc) => {
        const table = tableRun(doc, island);
        const rows = liveRowIds(table);
        if (!rows.some((id) => pidEquals(id, row))) throw new Error("table: this row is no longer live");
        if (rows.length === 1) throw new Error("table: a table must keep at least one row");
        return tx(
          { origin: "table", agent: client.agent },
          removeRow(island, row, alloc.alloc(1)[0]!),
        );
      }, "editor/table-row");
      postAndApply(file);
    },
    removeTableColumn(island, column) {
      ensureFlushed();
      const file = client.edit((doc, alloc) => {
        const table = tableRun(doc, island);
        const columns = liveColIds(table);
        if (!columns.some((id) => pidEquals(id, column))) throw new Error("table: this column is no longer live");
        if (columns.length === 1) throw new Error("table: a table must keep at least one column");
        return tx(
          { origin: "table", agent: client.agent },
          removeColumn(island, column, alloc.alloc(1)[0]!),
        );
      }, "editor/table-column");
      postAndApply(file);
    },
    mergeTableCells(island, selectedRows, selectedColumns) {
      ensureFlushed();
      let merged: PositionId | null = null;
      const file = client.edit((doc, alloc) => {
        const table = tableRun(doc, island);
        const rows = liveRowIds(table);
        const columns = liveColIds(table);
        const selected = (live: readonly PositionId[], requested: readonly PositionId[], label: string): PositionId[] => {
          const unique = live.filter((id) => requested.some((candidate) => pidEquals(candidate, id)));
          if (unique.length !== requested.length || unique.length === 0) throw new Error(`table: selected ${label} are no longer live`);
          const first = live.findIndex((id) => pidEquals(id, unique[0]!));
          const last = live.findIndex((id) => pidEquals(id, unique[unique.length - 1]!));
          if (last - first + 1 !== unique.length) throw new Error(`table: selected ${label} must be contiguous`);
          return unique;
        };
        const mergeRows = selected(rows, selectedRows, "rows");
        const mergeColumns = selected(columns, selectedColumns, "columns");
        if (mergeRows.length * mergeColumns.length < 2) throw new Error("table: select at least two cells to merge");
        const rowStart = rows.findIndex((id) => pidEquals(id, mergeRows[0]!));
        const rowEnd = rowStart + mergeRows.length - 1;
        const colStart = columns.findIndex((id) => pidEquals(id, mergeColumns[0]!));
        const colEnd = colStart + mergeColumns.length - 1;
        const overlaps = resolveMerges(table.props as unknown as TableProps).merges.some((existing) => {
          const r0 = rows.findIndex((id) => pidEquals(id, existing.anchorRow));
          const c0 = columns.findIndex((id) => pidEquals(id, existing.anchorCol));
          return rowStart <= r0 + existing.rowSpan - 1 && r0 <= rowEnd
            && colStart <= c0 + existing.colSpan - 1 && c0 <= colEnd;
        });
        if (overlaps) throw new Error("table: split the existing merged cell before merging this selection");
        merged = alloc.alloc(1)[0]!;
        return tx(
          { origin: "table", agent: client.agent },
          mergeCells(island, merged, mergeRows[0]!, mergeColumns[0]!, mergeRows, mergeColumns),
        );
      }, "editor/table-merge");
      postAndApply(file);
      if (merged === null) throw new Error("table: merge produced no merge id");
      return merged;
    },
    splitTableMerge(island, merge) {
      ensureFlushed();
      const file = client.edit((doc, alloc) => {
        const table = tableRun(doc, island);
        const effective = resolveMerges(table.props as unknown as TableProps).merges;
        if (!effective.some((candidate) => pidEquals(candidate.id, merge))) {
          throw new Error("table: this merged cell is no longer available");
        }
        return tx(
          { origin: "table", agent: client.agent },
          unmergeCells(island, merge, alloc.alloc(1)[0]!),
        );
      }, "editor/table-split");
      postAndApply(file);
    },
    deleteTable(island) {
      ensureFlushed();
      const file = client.edit((doc, alloc) => {
        tableRun(doc, island);
        const at = offsetOf(doc, island);
        if (at === null) throw new Error("table: the selected table is no longer available");
        return tx(
          { origin: "table", agent: client.agent },
          spliceAt(doc, at, 1, undefined, undefined, undefined, alloc.alloc(1)[0]!),
        );
      }, "editor/table-delete");
      postAndApply(file);
    },
    rule(question, option, asker, optionText) {
      ensureFlushed();
      const { file, thread } = client.rule({ question, option, asker, optionText }, "editor/rule");
      postAndApply(file);
      return thread;
    },
  };
};
