import type { Reply, Thread } from "@zettel/marginalia";

/** Ephemeral proof that a seat has picked up one particular summons. */
export interface AgentWorkClaim {
  readonly seat: string;
  readonly thread: string;
  readonly file: string;
  /** Exact turn that summoned this response; branch is only its placement root. */
  readonly reply?: string | null;
  readonly since: number;
  /** The human-authored words in `file`, recovered from that transaction when available. */
  readonly mandate?: string;
  /**
   * The branch this claim's seat has the next move in (reply-branches slice, Task 10) --
   * `WorkingClaim.branch` (main.ts), passed straight through `enrichedWorkingClaims` unchanged.
   * Optional AND nullable on purpose: `main.ts` already normalizes the wire's string-or-absent
   * shape to a real `string | null` at its one parse site, and making the field optional here
   * too is what lets every claim literal this file's own tests wrote before Task 10 (no `branch`
   * key at all) keep compiling without a change.
   */
  readonly branch?: string | null;
}

export type AgentWorkState = "waiting" | "working" | "needs-input";

/** The one collaboration answer a thread needs to render above its transcript. */
export interface AgentWorkView {
  readonly state: AgentWorkState;
  readonly seats: readonly string[];
  readonly title: string;
  readonly detail: string;
  readonly nextMove: string;
  readonly action: "Follow up" | "Steer" | "Reply";
  /**
   * A seat has the next move in a BRANCH, not in a thread (reply-branches slice, Task 10): when
   * `state` is `"working"` and at least one live claim named its branch's root, this is that
   * root handle, which is what the pane keys the row spinner off (`data-reply === branch`). Null
   * for every other state, and for a working claim that carried no branch (older-CLI compat --
   * the pane falls back to a header-line spinner rather than guessing a row).
   */
  readonly branch: string | null;
}

/** A top-level wake roots at itself; only a different root puts the answer in a branch. */
export const replyPlacement = (claim: AgentWorkClaim): string | null =>
  claim.branch != null && claim.branch !== claim.reply ? claim.branch : null;

/** A response landing is distinct from the runner finishing its notebook or other cleanup. */
export const replyIsPending = (thread: Thread, claim: AgentWorkClaim): boolean => {
  const at = thread.replies.findIndex((reply) => reply.handle === claim.reply);
  // Older hosts cannot identify the exact wake: do not mistake an earlier answer for this one.
  return at < 0 || !thread.replies.slice(at + 1).some((reply) => !reply.deleted && reply.author === claim.seat
    && (reply.inReplyTo?.value ?? null) === replyPlacement(claim));
};

const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];

const joinSeats = (seats: readonly string[]): string => {
  if (seats.length < 2) return seats[0] ?? "a collaborator";
  if (seats.length === 2) return `${seats[0]} and ${seats[1]}`;
  return `${seats.slice(0, -1).join(", ")}, and ${seats.at(-1)}`;
};

const mentionedSeats = (reply: Reply): readonly string[] =>
  unique(reply.blocks.flatMap((block) => block.objects?.map((object) => object.seat) ?? []));

const visibleMandate = (text: string, seats: readonly string[]): string => {
  let out = text;
  // A seat name can prefix another (`cc/a`, `cc/ab`). Strip the longest mention first so
  // removing the shorter name cannot leave the longer one's suffix behind as visible prose.
  for (const seat of [...seats].sort((a, b) => b.length - a.length || a.localeCompare(b))) {
    out = out.replaceAll(`@${seat}`, " ");
  }
  out = out.replace(/\s+/g, " ").trim().replace(/^[,;:—–-]+\s*/, "");
  if (out.length <= 220) return out;
  return `${out.slice(0, 217).trimEnd()}…`;
};

const latestLiveReply = (thread: Thread): Reply | null =>
  [...thread.replies].reverse().find((reply) => !reply.deleted) ?? null;

const latestMandateFor = (thread: Thread, seats: readonly string[]): string | null => {
  const wanted = new Set(seats);
  for (const reply of [...thread.replies].reverse()) {
    if (reply.deleted) continue;
    const addressed = mentionedSeats(reply).filter((seat) => wanted.has(seat));
    if (addressed.length === 0) continue;
    const mandate = visibleMandate(reply.text, addressed);
    return mandate === "" ? null : mandate;
  }
  return null;
};

/**
 * Resolve the next move from durable conversation plus live work claims.
 *
 * No clock heuristic and no generated summary is involved. An unanswered claim is `working`; a minted
 * mention in the latest turn is `waiting` (or `needs-input` when it names this reader). When
 * none of those facts exists, the transcript remains the whole story and this returns null
 * rather than inventing workflow or completion.
 */
export const deriveAgentWork = (
  thread: Thread,
  claims: readonly AgentWorkClaim[],
  reader: string,
): AgentWorkView | null => {
  if (thread.resolved) return null;

  const live = claims
    .filter((claim) => claim.thread === thread.handle && replyIsPending(thread, claim))
    .sort((a, b) => a.since - b.since || a.seat.localeCompare(b.seat));
  if (live.length > 0) {
    const seats = unique(live.map((claim) => claim.seat));
    const who = joinSeats(seats);
    const explicit = live.map((claim) => claim.mandate?.trim()).find((mandate) => mandate);
    const mandate = explicit ?? latestMandateFor(thread, seats);
    // Earliest live claim (already `since`-sorted above) that actually named a branch -- the
    // same "first, not merged" choice `explicit` makes for the mandate a few lines up, and for
    // the identical reason: several claims can disagree, and there is no honest way to average two
    // branch roots into one row. `null` is excluded alongside `undefined`: a normalized (main.ts)
    // claim always carries the key, so a compat claim reads as an explicit `null`, not an absent
    // one, and it must not shadow a REAL branch a later claim in the same thread did name.
    const branch = live.find((claim) => claim.branch !== undefined && claim.branch !== null)?.branch ?? null;
    return {
      state: "working",
      seats,
      title: `${who} ${seats.length === 1 ? "is" : "are"} working`,
      detail: mandate ?? "Working from this thread's latest summons.",
      nextMove: `${who} ${seats.length === 1 ? "has" : "have"} the next move.`,
      action: "Steer",
      branch,
    };
  }

  const latest = latestLiveReply(thread);
  if (latest === null) return null;
  const mentioned = mentionedSeats(latest);
  if (mentioned.includes(reader)) {
    const detail = visibleMandate(latest.text, [reader]);
    return {
      state: "needs-input",
      seats: [latest.author],
      title: `${latest.author} needs your input`,
      detail: detail || "Respond in this thread.",
      nextMove: "You have the next move.",
      action: "Reply",
      branch: null,
    };
  }

  // A mention is an assignment regardless of whether its target is human or AI. The record has
  // no durable role field, and names are not a substitute: legacy agent `claude-cowork` has no
  // slash while human `julian-krispel` has the same shape. Keep workflow truthful and role-free.
  const delegated = mentioned.filter((seat) => seat !== latest.author);
  if (delegated.length > 0) {
    const who = joinSeats(delegated);
    const detail = visibleMandate(latest.text, delegated);
    return {
      state: "waiting",
      seats: delegated,
      title: `Waiting for ${who}`,
      detail: detail || "Mentioned in the latest turn.",
      nextMove: `${who} ${delegated.length === 1 ? "has" : "have"} the next move.`,
      action: "Follow up",
      branch: null,
    };
  }

  // A reply alone is not evidence of completion. It may be an acknowledgement, progress note,
  // question, or handoff; until the record carries an explicit handoff receipt, narrating one
  // here would violate the same “do not infer intent from mechanism” rule as the block memoir.
  return null;
};

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;

/**
 * Recover the user-authored mandate from the exact transaction named by a working claim.
 * This stays structural and quarantines odd wire shapes: a malformed file costs the detail
 * sentence, never the thread or editor.
 */
export const mandateFromTxn = (ops: readonly unknown[], targetSeat: string): string | null => {
  const parts: string[] = [];
  let mentionsTarget = false;
  for (const raw of ops) {
    const op = record(raw);
    const insert = record(op?.["insert"]);
    const content = insert?.["content"];
    if (!Array.isArray(content)) continue;
    for (const rawRun of content) {
      const run = record(rawRun);
      if (run === null) continue;
      if (run["kind"] === "marker") {
        if (parts.length > 0) parts.push("\n");
        continue;
      }
      if (run["kind"] === "text" && typeof run["text"] === "string") {
        parts.push(run["text"]);
        continue;
      }
      if (run["kind"] !== "inline-object" || run["objectType"] !== "mention") continue;
      const props = record(run["props"]);
      const seat = props?.["seat"];
      if (typeof seat !== "string") continue;
      if (seat === targetSeat) mentionsTarget = true;
      parts.push(`@${seat}`);
    }
  }
  if (!mentionsTarget) return null;
  const mandate = visibleMandate(parts.join(""), [targetSeat]);
  return mandate === "" ? null : mandate;
};

/** Working status is untrusted, ephemeral wire data; malformed entries prove no activity. */
export const parseWorkingClaims = (data: string): readonly AgentWorkClaim[] => {
  try {
    const value: unknown = JSON.parse(data);
    if (!Array.isArray(value)) return [];
    return value.flatMap((entry) => {
      const claim = record(entry);
      if (claim === null || typeof claim.seat !== "string" || claim.seat === ""
        || typeof claim.thread !== "string" || claim.thread === ""
        || typeof claim.file !== "string" || claim.file === ""
        || typeof claim.since !== "number" || !Number.isFinite(claim.since)) return [];
      return [{ seat: claim.seat, thread: claim.thread, file: claim.file, since: claim.since,
        branch: typeof claim.branch === "string" ? claim.branch : null,
        ...(typeof claim.reply === "string" ? { reply: claim.reply } : {}) }];
    });
  } catch { return []; }
};
