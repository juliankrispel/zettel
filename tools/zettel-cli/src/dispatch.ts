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
  readonly thread: string | null;
  readonly signed: boolean;
  readonly granted: (seat: string) => boolean;
  readonly runners: readonly RunnerEntry[];
}

export interface Dispatch {
  readonly runner: RunnerEntry;
  readonly thread: string;
  readonly wake: Wake;
}

export const decideDispatch = (env: unknown, ctx: DispatchCtx): readonly Dispatch[] => {
  if (ctx.thread === null) return [];
  const author = (env as { agent?: unknown } | null)?.agent;
  const rawSeq = (env as { seq?: unknown } | null)?.seq;
  const seq = typeof rawSeq === "number" && Number.isFinite(rawSeq) ? rawSeq : null;
  const out: Dispatch[] = [];
  for (const seat of mentionedSeats(env)) {
    if (seat === author) continue;
    const runner = matchRunner(seat, ctx.runners);
    if (runner === null || (ctx.signed && !ctx.granted(seat))) continue;
    out.push({
      runner,
      thread: ctx.thread,
      wake: { recordId: ctx.recordId, record: ctx.record, seat, file: ctx.file, seq },
    });
  }
  return out;
};
