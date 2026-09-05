import type { Doc } from "@zettel/model";
import { unansweredFor } from "./unanswered.ts";

export interface SettlementStatus {
  readonly settled: boolean;
  readonly seat: string;
  readonly unansweredCount: number;
  readonly threads: readonly string[];
}

export const settlementStatus = (doc: Doc, seat: string): SettlementStatus => {
  const owed = unansweredFor(doc, seat);
  return {
    settled: owed.length === 0,
    seat,
    unansweredCount: owed.length,
    threads: owed.map((row) => row.thread),
  };
};

const responseFailure = (action: string, response: Response): Error =>
  new Error(`${action}: HTTP ${response.status}`);

export const markWorking = async (
  butler: string | null,
  // `branch` is optional and string-or-absent (reply-branches slice, Task 10): the caller resolves
  // the answered turn's reply= address to its branch ROOT before calling in, and passes nothing
  // when there is none to resolve (thread-level wake, or a reply the fold could not place) --
  // `JSON.stringify` below already drops an `undefined` property, so an omitted branch reaches the
  // butler exactly as it did before this field existed (the compat roundtrip butler.test.ts and
  // branch-routing.test.ts both pin).
  body: { seat: string; thread: string; file: string; branch?: string; reply?: string },
  strict = false,
): Promise<void> => {
  if (butler === null) return;
  try {
    const response = await fetch(`${butler.replace(/\/$/, "")}/working`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) throw responseFailure("working claim failed", response);
  } catch (error) {
    if (strict) throw error;
    // Ordinary answer/reply receipts treat working indicators as advisory presence. `attend`
    // opts into strict mode because live-state ownership is part of that host's contract.
  }
};

export const clearWorking = async (butler: string | null, seat: string): Promise<void> => {
  if (butler === null) return;
  try {
    const response = await fetch(`${butler.replace(/\/$/, "")}/working/clear`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ seat }),
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) throw responseFailure("working clear failed", response);
  } catch (error) {
    throw new Error(`could not clear the live working claim: ${(error as Error).message}`);
  }
};
