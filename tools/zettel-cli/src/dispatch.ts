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
  readonly listening?: (seat: string) => boolean;
}

export interface Dispatch {
  readonly runner: RunnerEntry;
  readonly thread: string;
  readonly wake: Wake;
}

export interface DispatchRefusal {
  readonly seat: string;
  readonly reason: "no thread" | "author-skip" | "no runner" | "no grant" | "listening";
}

export interface DispatchDecision {
  readonly mentioned: readonly string[];
  readonly dispatches: readonly Dispatch[];
  readonly refusals: readonly DispatchRefusal[];
}

export const decideDispatch = (env: unknown, ctx: DispatchCtx): DispatchDecision => {
  const mentioned = mentionedSeats(env);
  const dispatches: Dispatch[] = [];
  const refusals: DispatchRefusal[] = [];
  if (ctx.thread === null) {
    return { mentioned, dispatches, refusals: mentioned.map((seat) => ({ seat, reason: "no thread" })) };
  }
  const author = (env as { agent?: unknown } | null)?.agent;
  const rawSeq = (env as { seq?: unknown } | null)?.seq;
  const seq = typeof rawSeq === "number" && Number.isFinite(rawSeq) ? rawSeq : null;
  for (const seat of mentioned) {
    if (seat === author) { refusals.push({ seat, reason: "author-skip" }); continue; }
    if (ctx.listening?.(seat)) { refusals.push({ seat, reason: "listening" }); continue; }
    const runner = matchRunner(seat, ctx.runners);
    if (runner === null) { refusals.push({ seat, reason: "no runner" }); continue; }
    if (ctx.signed && !ctx.granted(seat)) { refusals.push({ seat, reason: "no grant" }); continue; }
    dispatches.push({
      runner,
      thread: ctx.thread,
      wake: { recordId: ctx.recordId, record: ctx.record, seat, file: ctx.file, seq },
    });
  }
  return { mentioned, dispatches, refusals };
};
