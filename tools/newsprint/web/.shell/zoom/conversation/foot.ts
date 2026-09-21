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
// RESOLVE LEFT THIS ROW ON 2026-09-21, and the argument it left behind ("resolving is not a way of
// writing") is now the other way round: Julian ruled that replying and resolving are one gesture,
// so the act lives behind the caret beside Send (`send-menu.ts`) and can carry a reply with it.
// What stays here is the SENTENCE -- "● waiting on you · nik named you 2h ago" -- and nothing
// else, so this row is a reading and the composer is where one acts. With nothing owed there is
// nothing to read, and the row goes away entirely rather than standing empty under the box.

import type { Doc } from "@zettel/model";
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
  readonly self: string;
}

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

  row.append(dot, owed, reason);
  host.append(row);
  host.hidden = true;



  return {
    render: (next, currentDoc, timeOf) => {
      if (next === null) { host.hidden = true; return; }

      // Recomputed every call, thread change or not: the reply landing right now may be the one
      // that first names this seat, and the row must catch up without the reader doing anything.
      const state = composerOwed(currentDoc, opts.self, next.thread, timeOf);
      host.hidden = state === null;
      if (state === null) return;
      reason.textContent = `· ${state.reason}`;
      owed.setAttribute("aria-label", `waiting on you — ${state.reason}`);
    },
    destroy: () => {
      host.replaceChildren();
    },
  };
};
