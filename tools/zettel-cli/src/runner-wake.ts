// runner-wake.ts — the RCE gate's grammar half.
//
// A wake arrives as untyped JSON over HTTP and, if accepted, feeds a runner (Task 5) that
// substitutes its fields into a spawned CLI invocation. `parseWake` is the sole gate between
// those two: every field is checked against the CLI's own minting grammar BEFORE substitution,
// and a hostile value in ANY field rejects the WHOLE wake — nothing spawns, nothing partially
// trusts. This module does no I/O; it is a pure predicate over an already-parsed JSON value.
import { isMintableSeat, isMintableTxnName } from "@zettel/collaboration";
import { recordDirName } from "./shelf.ts";

export interface ValidWake {
  readonly recordId: string | null;
  readonly record: string;
  readonly seat: string;
  readonly file: string;
  readonly seq: number | null;
}

// sha256 digest, base64url, no padding (hashOf's shape) — the grammar for a signed record's id.
// `recordId` may also be `null`, for an unsigned record.
const RECORD_ID_RE = /^[A-Za-z0-9_-]{43}$/;

export const parseWake = (body: unknown): ValidWake | null => {
  if (body === null || typeof body !== "object") return null;
  const { recordId, record, seat, file, seq } = body as Record<string, unknown>;

  if (recordId !== null && (typeof recordId !== "string" || !RECORD_ID_RE.test(recordId))) {
    return null;
  }
  // Lenient on charset by design — recordDirName corrects the `.zettel` suffix but does not
  // reject shell metacharacters. Defense-in-depth only; the argv-array exec in Task 5 is the
  // real injection defense for this field.
  if (typeof record !== "string" || recordDirName(record).kind !== "ok") return null;
  if (typeof seat !== "string" || !isMintableSeat(seat)) return null;
  if (typeof file !== "string" || !isMintableTxnName(file)) return null;
  if (seq !== null && !(typeof seq === "number" && Number.isFinite(seq))) return null;

  return { recordId, record, seat, file, seq: seq as number | null };
};
