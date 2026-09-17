import type { Thread } from "@zettel/marginalia";
import type { PresenceSeat } from "../record-tools.tsx";
import { formatClaimedTime } from "../attribution.ts";

/** An advisory host reading, separate from the roster of open connections. */
export interface SeatAvailability {
  readonly seat: string;
  readonly available: boolean;
  readonly lastListening?: number;
}

export const parseAvailability = (json: string): readonly SeatAvailability[] | null => {
  try {
    const rows: unknown = JSON.parse(json);
    return Array.isArray(rows) && rows.every(row => row !== null && typeof row === "object"
      && typeof row.seat === "string" && typeof row.available === "boolean"
      && (row.lastListening === undefined || (typeof row.lastListening === "number" && Number.isFinite(row.lastListening))))
      ? rows : null;
  } catch { return null; }
};

export const absenceLabel = (row: SeatAvailability | undefined): string => row?.lastListening === undefined
  ? "Hasn't answered here yet"
  : `Away · last listening ${new Date(row.lastListening).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;

export const answerTimes = (threads: readonly Thread[], timeOf: (handle: string) => number | undefined) => {
  const answers = new Map<string, number | undefined>();
  for (const thread of threads) for (const reply of thread.replies) {
    if (reply.deleted) continue;
    const time = timeOf(reply.handle);
    if (!answers.has(reply.author) || (time !== undefined && time > (answers.get(reply.author) ?? -Infinity))) answers.set(reply.author, time);
  }
  return answers;
};

/** Say only what the host or record demonstrates; a configured runner is not a listening session. */
export const seatStatus = (seat: string, evidence: {
  readonly present: readonly PresenceSeat[];
  readonly working: readonly { readonly seat: string }[];
  readonly availability: readonly SeatAvailability[] | null;
  readonly answers: ReadonlyMap<string, number | undefined>;
}, now = Date.now()): string => {
  const presence = evidence.present.find(row => row.agent === seat);
  if (presence?.status === "listening") return "Listening";
  if (presence?.workingThread !== undefined || evidence.working.some(row => row.seat === seat)) return "Answering";
  if (presence && presence.connected !== false) return "Here now";
  if (evidence.answers.has(seat)) {
    const time = evidence.answers.get(seat);
    return time === undefined ? "Has answered here" : `Last answered ${formatClaimedTime(time, now).text}`;
  }
  if (evidence.availability === null) return "Status unavailable";
  return absenceLabel(evidence.availability.find(row => row.seat === seat));
};
