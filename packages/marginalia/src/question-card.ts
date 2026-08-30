// The fold (spec §4, margin-questions design): a question turn's card state, derived from the
// turn's own blocks plus the rulings branched onto it — pure, storage-blind (it sees a `Thread`'s
// already-read `Reply` rows, nothing else), and re-derived on every read rather than stored.
import type { Reply, Thread } from "./comments.js";

export interface QuestionCardOption { readonly text: string; readonly recommended: boolean }
export interface QuestionCardDecision {
  readonly ordinal: number;
  readonly quote: string;
  /** false = the slate at `ordinal` no longer carries `quote` — render the testimony notice. */
  readonly quoteMatchesSlate: boolean;
  readonly by: string;            // AgentId of the ruler
  readonly rulingHandle: string;  // the ruling turn's reply handle
}
export interface QuestionCard {
  readonly question: string;
  readonly options: readonly QuestionCardOption[];
  readonly decided: QuestionCardDecision | null;
}

// A ruling block's `ordinal` is READABLE iff it is a non-negative integer. `blockClaims`
// (comments.ts) only sets `ordinal` at all when the underlying mark's value is `typeof ===
// "number"`, so `undefined`, a non-integer, or a negative number all mean the same thing: this
// block's ordinal claim cannot be trusted to name an option. `validateReplyBlocks` refuses every
// such shape at the canonical door, so this is unreachable through `buildReplyRich` — it exists
// for a write that bypassed the door (a hostile or corrupted mark), which is the class this
// package quarantines rather than guesses at (`branches.ts`'s `rootOf`: "quarantine, never drop,
// never guess"). See `question-card.test.ts`'s "(quarantine)" case for how one is constructed.
const hasReadableOrdinal = (r: Reply): boolean =>
  typeof r.blocks[0]?.ordinal === "number" && Number.isInteger(r.blocks[0].ordinal) && r.blocks[0].ordinal >= 0;

// Every LIVE reply in `thread` that is a ruling branched onto `turn`: its `inReplyTo` names
// `turn.handle` and RESOLVES there (spec §4 — a ruling targets the question turn itself, so a
// "missing"/"retracted" classification means it is not naming this turn at all, or is naming a
// turn this slot no longer holds live), its first block is kind `ruling` with a READABLE ordinal
// (see `hasReadableOrdinal` — a ruling this slot cannot even name an option for is quarantined
// out of the candidate set here, not defaulted to option 0 downstream), and the reply itself is
// not retracted (`!deleted` — a retracted ruling renders as an ordinary dead branch turn, never a
// decider).
//
// ORDER: `thread.replies` — never re-sorted here. `readThreads`/`readReplies` (comments.ts) walks
// `body.store.runs()`, i.e. the thread body slot's own document order, and `foldBranches`
// (branches.ts) says so explicitly at its own `turns:` line ("record order") when it maps
// `groups.get(root)` straight from that same array. That IS the thread body's slot order (spec
// §4: "the earliest ruling in the thread body's slot order over the converged set wins the
// paint") — deterministic on every synced replica because it is the doc's own CRDT-resolved
// content order, never arrival order (the order transactions were applied to any one replica)
// and never `meta.time` (testimony, unreadable from `Reply` at all — see comments.ts's `Reply`
// interface, which carries no time field for exactly this reason).
export const rulingsTargeting = (thread: Thread, turn: Reply): readonly Reply[] =>
  thread.replies.filter((r) =>
    !r.deleted &&
    r.inReplyTo?.state === "resolved" &&
    r.inReplyTo.value === turn.handle &&
    r.blocks[0]?.kind === "ruling" &&
    hasReadableOrdinal(r));

/** null when `turn` is not a question turn (blocks[0].kind !== "question"). */
export const questionCardOf = (thread: Thread, turn: Reply): QuestionCard | null => {
  if (turn.blocks[0]?.kind !== "question") return null;

  const question = turn.blocks[0].text;
  const options: QuestionCardOption[] = turn.blocks
    .filter((b) => b.kind === "option")
    .map((b) => ({ text: b.text, recommended: b.recommended === true }));

  // The FIRST live ruling in slot order — later rulings are dissent, rendered as ordinary branch
  // replies by the caller, never folded into `decided` (spec §4: "the card does not flicker").
  const ruling = rulingsTargeting(thread, turn)[0];
  if (ruling === undefined) return { question, options, decided: null };

  const block = ruling.blocks[0]!; // kind "ruling" per rulingsTargeting's filter
  const ordinal = block.ordinal!; // hasReadableOrdinal (inside rulingsTargeting) already proved this is a non-negative integer
  const quote = block.text;
  // LAW (spec §4): the quote outranks the ordinal. Render from the ruling's own quoted text,
  // always; only the honesty flag depends on whether that quote still matches the current slate
  // at `ordinal` — never re-resolve against the slate itself.
  const quoteMatchesSlate = options[ordinal]?.text === quote;

  return {
    question,
    options,
    decided: { ordinal, quote, quoteMatchesSlate, by: ruling.author, rulingHandle: ruling.handle },
  };
};
