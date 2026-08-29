import { mentionedSeats } from "@zettel/marginalia";
import { matchRunner, type RunnerEntry } from "./runners-config.ts";

export interface Wake {
  readonly recordId: string | null;
  readonly record: string;
  readonly seat: string;
  readonly file: string;
  readonly seq: number | null;
}
export interface DispatchCtx {
  readonly recordId: string | null;
  readonly record: string;
  readonly file: string;
  readonly signed: boolean;
  readonly homed: (seat: string) => boolean;
  readonly runners: readonly RunnerEntry[];
}
export interface Posting { readonly url: string; readonly wake: Wake; }

export const decideDispatch = (env: unknown, ctx: DispatchCtx): readonly Posting[] => {
  const author = (env as { agent?: unknown } | null)?.agent;
  const rawSeq = (env as { seq?: unknown } | null)?.seq;
  const seq = typeof rawSeq === "number" && Number.isFinite(rawSeq) ? rawSeq : null;
  const out: Posting[] = [];
  for (const seat of mentionedSeats(env)) {
    if (seat === author) continue;                       // author-skip (§4)
    if (ctx.signed && !ctx.homed(seat)) continue;        // homed-seat check (§4/§6)
    const runner = matchRunner(seat, ctx.runners);       // whole-segment, longest wins (§3)
    if (runner === null) continue;
    out.push({
      url: runner.url,
      wake: { recordId: ctx.recordId, record: ctx.record, seat, file: ctx.file, seq },
    });
  }
  return out;
};
