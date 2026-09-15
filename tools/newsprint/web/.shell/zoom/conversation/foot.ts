// THE FOOT ROW: what is owed, and the act that ends it (board 2B8-0, "RESOLVE RETURNS, BESIDE
// THE DEBT").
//
// RESOLVE IS A REVERSED RETIREMENT, AND IT IS WRITTEN DOWN AS ONE. Spec §5 said "No Resolve." and
// §9 listed "Resolve as a user act in the shell" among the things this design retires, under the
// rule "Retiring is a board row; hiding is not retiring." Julian ruled it back on 2026-09-09 and
// board 2B8-0 is that row, so both sections are amended rather than quietly contradicted -- a
// control that a spec still forbids is a defect whichever of the two is wrong.
//
// IN THE FOOT, ON THE ROW THAT STATES THE DEBT -- the act beside its reason. A conversation you
// are being waited on for is exactly the one you might finish, so the sentence that says so and
// the control that ends it belong on one line.
//
// AND NOT IN THE COMPOSER, because resolving is not a way of writing. That is why the "● waiting
// on you" label MOVED here out of `composer.ts` rather than being copied: one row states the debt,
// and it is this one. The composer above it is now only a field.

import type { Editor } from "@zettel/editor";
import { parsePositionId, type Allocator, type Doc } from "@zettel/model";
import { buildResolve, mentionsIn, readThreads } from "@zettel/marginalia";
import { composerOwed } from "./compose.ts";
import type { ComposerTarget } from "./composer.ts";

export interface ConversationFoot {
  /**
   * Say what this level owes and what can be done about it. `null` is every level that has no
   * conversation open, where the whole row goes away with the composer.
   */
  render(
    target: ComposerTarget | null,
    doc: Doc,
    timeOf: (replyHandle: string) => number | undefined,
  ): void;
  destroy(): void;
}

export interface ConversationFootOptions {
  readonly host: HTMLElement;
  readonly editor: () => Editor | null;
  readonly alloc: Allocator;
  readonly self: string;
  readonly founder?: string;
  readonly onRefusal: (reason?: string) => void;
  readonly onResolved?: () => void;
}

/** The record founder, opener, and last turn's named seats may finish a conversation. */
const canResolve = (doc: Doc, handle: string, self: string, founder?: string): boolean => {
  const thread = readThreads(doc).find((thread) => thread.handle === handle);
  if (thread === undefined || thread.resolved || thread.deleted) return false;
  const last = thread.replies.filter(reply => !reply.deleted).at(-1);
  return self === founder || parsePositionId(thread.handle).agent === self || (last !== undefined && mentionsIn(last, self));
};

export const mountConversationFoot = (opts: ConversationFootOptions): ConversationFoot => {
  const { host } = opts;
  const doc = host.ownerDocument;

  const row = doc.createElement("div");
  row.className = "zoom-foot-row";

  // The 8px dot the top bar, a Level 1 row and the door all wear -- `--obligation`, and silent:
  // its sentence is the words beside it, never inside it. Board 2B8-0 draws it at 7px; every dot
  // this page already ships is 8, and one odd dot on a page of eight-pixel dots is a worse answer
  // than a pixel of drift from the board.
  const dot = doc.createElement("span");
  dot.className = "zoom-foot-owed-dot";
  dot.setAttribute("aria-hidden", "true");

  const owed = doc.createElement("span");
  owed.className = "zoom-foot-owed";
  owed.textContent = "waiting on you";

  // THE REASON, PRINTED. `composerOwed` has always carried this sentence and the composer only
  // ever put it in a `title` -- a second level nobody hovers. On its own row there is width for
  // it, and board 2B8-0 spells it out: "· nik named you 2h ago".
  const reason = doc.createElement("span");
  reason.className = "zoom-foot-reason";

  const resolve = doc.createElement("button");
  resolve.type = "button";
  resolve.className = "zoom-foot-resolve";
  resolve.textContent = "Resolve";

  row.append(dot, owed, reason, resolve);
  host.append(row);
  host.hidden = true;

  let target: ComposerTarget | null = null;

  const onResolve = (): void => {
    const ed = opts.editor();
    if (ed === null || target === null || !canResolve(ed.doc, target.thread, opts.self, opts.founder)) return;
    try {
      // A BARE `Transaction`, NOT `{ txn, handle }` -- checked at comments.ts:689 before it was
      // used here. `buildReplyRich` beside it returns the pair, so `.ops` on the wrong one of the
      // two is a defect the types catch and a reader would not.
      //
      // THE THREAD, EVEN FROM A BRANCH. `target.thread` is the conversation at both levels; a
      // branch is not a separately resolvable thing in the record, and the debt this row states is
      // thread-scoped for the same reason (`compose.ts`'s `composerOwed`). Resolving from inside a
      // branch finishes the conversation, which is the only thing "resolved" can mean here.
      ed.dispatchRoot(buildResolve(ed.doc, ed.agent, opts.alloc, target.thread).ops);
      opts.onRefusal();
      opts.onResolved?.();
    } catch (error) {
      opts.onRefusal(error instanceof Error ? error.message : String(error));
    }
  };
  resolve.addEventListener("click", onResolve);

  return {
    render: (next, currentDoc, timeOf) => {
      target = next;
      host.hidden = next === null;
      if (next === null) return;

      // Recomputed every call, thread change or not: the reply landing right now may be the one
      // that first names this seat, and the row must catch up without the reader doing anything.
      const state = composerOwed(currentDoc, opts.self, next.thread, timeOf);
      dot.hidden = state === null;
      owed.hidden = state === null;
      reason.hidden = state === null;
      if (state !== null) {
        reason.textContent = `· ${state.reason}`;
        owed.setAttribute("aria-label", `waiting on you — ${state.reason}`);
      }

      resolve.hidden = !canResolve(currentDoc, next.thread, opts.self, opts.founder);
      resolve.setAttribute("aria-label", "Resolve this conversation");
    },
    destroy: () => {
      resolve.removeEventListener("click", onResolve);
      host.replaceChildren();
    },
  };
};
