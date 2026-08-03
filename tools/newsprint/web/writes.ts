// tools/newsprint/web/writes.ts
//
// THE ONE WRITE DOOR (Task 8, G6/G9). Until now only the @zettel/editor mount minted position
// ids for this seat (M1: type, and heading keybindings). This module is the first thing that
// makes the CLIENT mint too -- thread islands, reply blocks, mark ids -- which means TWO
// allocators are now live under ONE agent. That is exactly the collision class `seatAllocator`
// (main.ts) exists to prevent: the editor's own allocator only ever learns about ids the
// Client mints by OBSERVING them, and the one place it observes anything is
// `editor.applyExternal` (packages/view-dom/src/mount.ts:114, `alloc.observe` walked over
// every op the txn carries). So every verb here follows the exact same shape:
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
//   5. fold the SAME txn into the live editor via `editor.applyExternal` -- this is the step
//      that closes the gate: it feeds every id the Client just minted to the editor's
//      `seatAllocator.observe`, so the next keystroke's local allocation starts strictly above
//      anything the Client used. Skipping this step does not fail loudly -- it fails as a
//      duplicate-id generator with a latency fuse, the exact hazard writes.test.ts's
//      `idsUnder` gate exists to catch (see Step 5 of the task brief: deleting this call is the
//      mutation that must turn that gate red).
import type { Editor } from "@zettel/editor";
import type { Client } from "../../collab-proto/src/client-core.ts";
import type { CommitScheduler } from "./commit-scheduler.ts";
import { txnFromJson, txnOf } from "../../collab-proto/src/txn-io.ts";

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
  readonly mentionableSeats?: () => readonly string[];
  post(file: { name: string; json: string }): void;
}

export interface Writer {
  comment(from: number, to: number): string;
  reply(handle: string, text: string): void;
  resolve(handle: string): void;
  reopen(handle: string): void;
}

export const createWriter = (deps: WriteDeps): Writer => {
  const { client, editor, scheduler, post } = deps;

  // Step 1 + 2 of every verb, factored once: flush whatever burst preceded this call, then
  // refuse rather than anchor against a doc that might still be stale. Composition is the one
  // case a flush cannot drain (commit-scheduler.ts never flushes mid-composition), so surviving
  // pending work after the flush IS the composition signal -- there is no separate "is
  // composing" flag to check here, only the observable consequence of it.
  const ensureFlushed = (): void => {
    scheduler.flush();
    if (scheduler.pendingCount() > 0) {
      throw new MintRefusedError(
        "newsprint: refusing to mint against a doc with pending local edits (an IME composition is likely open) -- flush left work pending",
      );
    }
  };

  // Step 4 + 5, factored once: post to the wire, then feed the SAME transaction's ids to the
  // editor's allocator (observeIds -- ADR 023 amendment) and show the Client's own doc, which
  // already contains this write. Order matches the task brief exactly (post, then observe,
  // then render). Not `applyExternal`: the write door already flushed the scheduler
  // (`ensureFlushed`, above), so the Client's doc IS current here -- an immediate `setDoc` is
  // safe without going through the peer-render boundary's flush-first machinery, which exists
  // for arrivals racing an in-flight local burst, not for this seat's own just-flushed write.
  const postAndApply = (file: { name: string; json: string }): void => {
    post(file);
    editor.observeIds(txnOf(txnFromJson(file.json)));
    editor.setDoc(client.doc);
  };

  return {
    comment(from, to) {
      ensureFlushed();
      const { file, handle } = client.comment(from, to);
      postAndApply(file);
      return handle;
    },
    reply(handle, text) {
      ensureFlushed();
      const file = client.reply(handle, text, undefined, deps.mentionableSeats?.() ?? []);
      postAndApply(file);
    },
    resolve(handle) {
      ensureFlushed();
      const file = client.resolve(handle);
      postAndApply(file);
    },
    reopen(handle) {
      ensureFlushed();
      const file = client.reopen(handle);
      postAndApply(file);
    },
  };
};
