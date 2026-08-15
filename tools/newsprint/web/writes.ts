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
import { parseMentions, type ReplyInputBlock } from "@zettel/marginalia";
import type { Doc, Transaction } from "@zettel/model";
import type { Client } from "../../collab-proto/src/client-core.ts";
import type { CommitScheduler } from "./commit-scheduler.ts";
import type { PeerRenderBoundary } from "./boundary-render.ts";
import { txnFromJson, txnOf, txnToJson } from "../../collab-proto/src/txn-io.ts";

// Thrown by `ensureFlushed`'s guard, below. A DEDICATED type (not a bare `Error`) so a caller
// (main.ts) can catch exactly THIS refusal and show it, without mistaking some other,
// unrelated throw from deeper in a verb's call chain for "an IME composition is open" and
// silently mis-explaining it. See main.ts's own `reportRefusal` -- the fix for the finding
// that this refusal used to reach a bare DOM listener with no catch at all, so a reader who
// clicked Resolve mid-composition saw nothing happen.
export class MintRefusedError extends Error {}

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
  // `target` is the thing being reacted TO -- the thread's own handle for the opening comment,
  // or a reply's handle for that reply. `thread` is always the thread the island op is filed
  // against. They differ for every per-reply reaction, which is what makes those addressable.
  // `value` is the state to move to: true adds, false retracts.
  react(thread: string, target: string, emoji: string, value: boolean): void;
  retractReply(thread: string, replyHandle: string): void;
  // In-place edit. The reply's range is derived from `replyHandle` inside the builder, at the
  // moment the mint runs -- never captured when the edit opened on screen (ADR 024).
  editReplyBlocks(thread: string, replyHandle: string, blocks: readonly ReplyInputBlock[]): void;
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
  // meta.door, per verb. Unlike commit-scheduler.ts (which holds a bare `Transaction` before
  // `commitLocal` ever builds a file), every verb here reaches this module already as a fully
  // built `{name, json}` -- `client.<verb>()` mints AND serializes in one call, inside
  // client-core.ts, which this task does not touch. So there is no pre-file `Transaction` to
  // stamp; the earliest point writes.ts can act is right here, decoding the json, patching
  // `meta.door`, and re-encoding -- the same operation `zettel-cli`'s own `withTxnDoor` performs
  // on an already-built `TxnFile` (doc-io.ts), just inlined rather than imported (collab-proto,
  // the lower layer, must not depend on zettel-cli, the layer built on top of it -- see this
  // file's own header comment). Called on every verb's file BEFORE `postAndApply`, so the door
  // is present on the very first bytes that reach `post()` and the very `Transaction`
  // `observeIds`/`onApplied` see -- never patched in after the fact.
  const withDoor = (file: { name: string; json: string }, door: string): { name: string; json: string } => {
    const env = txnFromJson(file.json);
    const meta = { ...env.meta, door };
    return { name: file.name, json: txnToJson({ ...env, meta }) };
  };

  const postAndApply = (file: { name: string; json: string }): void => {
    post(file);
    const txn = txnOf(txnFromJson(file.json));
    editor.observeIds(txn, { resolveAgainst: client.doc });
    deps.onApplied?.(txn, client.doc);
    deps.boundary.writeArrived();
  };

  return {
    comment(from, to) {
      ensureFlushed();
      const { file, handle } = client.comment(from, to);
      postAndApply(withDoor(file, "editor/comment"));
      return handle;
    },
    replyBlocks(handle, blocks) {
      ensureFlushed();
      const file = client.replyBlocks(handle, parseMentions(blocks, deps.mentionableSeats?.() ?? []));
      postAndApply(withDoor(file, "editor/replyBlocks"));
    },
    resolve(handle) {
      ensureFlushed();
      const file = client.resolve(handle);
      postAndApply(withDoor(file, "editor/resolve"));
    },
    reopen(handle) {
      ensureFlushed();
      const file = client.reopen(handle);
      postAndApply(withDoor(file, "editor/reopen"));
    },
    react(thread, target, emoji, value) {
      ensureFlushed();
      postAndApply(withDoor(client.react(thread, target, emoji, value), "editor/react"));
    },
    retractReply(thread, replyHandle) {
      ensureFlushed();
      postAndApply(withDoor(client.retractReply(thread, replyHandle), "editor/retractReply"));
    },
    editReplyBlocks(thread, replyHandle, blocks) {
      ensureFlushed();
      postAndApply(withDoor(client.editReplyBlocks(
        thread, replyHandle, parseMentions(blocks, deps.mentionableSeats?.() ?? []),
      ), "editor/editReplyBlocks"));
    },
    image(src, alt, afterBlock) {
      ensureFlushed();
      const at = afterBlock === undefined ? undefined : boundaryAfterBlock(client.doc, afterBlock) ?? undefined;
      const inserted = client.insertImage(src, alt, at);
      postAndApply(withDoor(inserted.file, "editor/image"));
      return inserted.block;
    },
  };
};
