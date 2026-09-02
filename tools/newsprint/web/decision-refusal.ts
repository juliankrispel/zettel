// tools/newsprint/web/decision-refusal.ts
//
// SUGGESTED EDITS (spec §5), fix round 1 Finding 1/2: the two RECORD-state refusals a decision
// (accept/reject) can throw, pulled out of main.ts's onAccept/onReject catch arms into one pure,
// dependency-light function. main.ts throws at IMPORT TIME when `?as=` is absent from the URL
// (its own first lines, before this module's exports would even be reached), so it cannot be
// imported by a plain vitest module test without replicating its whole boot sequence -- this
// lives beside it instead of inside it, so the logic stays testable while main.ts still owns the
// wiring (it imports and calls this).
//
// `ProposalRefusedError` (@zettel/marginalia's proposals.ts) fires for a proposal that is no
// longer open -- already decided, or its thread retracted between render and tap -- RECORD state,
// the same category `RulingRefusedError` already gets its own message for in main.ts's
// `onOptionTap`. The liveness stale-guard's refusal is NOT a dedicated error type: `Client.commit`
// (packages/collaboration/src/client-core.ts) throws a bare `Error` whose message is built by
// `blockedDeleteRefusal` (packages/collaboration/src/liveness-guard.ts), its one and only
// producer, and that message always contains the substring "liveness stamp held by" -- there is
// no better discriminator available at this seam, so the check is textual, on purpose, matching
// the one string every caller of `blockedDeleteRefusal` shares.
//
// Spec §5: "A ProposalRefusedError or a liveness refusal surfaces through the existing refusal
// report, not a throw across a keypress" -- so both get their own message here, and anything else
// (a genuine bug, not a refusal this handler understands) returns `null`, telling the caller to
// rethrow rather than silently swallow it.
import { ProposalRefusedError } from "@zettel/marginalia";

export const explainDecisionRefusal = (err: unknown): string | null => {
  if (err instanceof ProposalRefusedError) return err.message;
  if (err instanceof Error && /liveness stamp held by/.test(err.message)) return err.message;
  return null;
};
