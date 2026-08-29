// runner-wake.ts — the RCE gate's grammar half.
//
// A wake arrives as untyped JSON over HTTP and, if accepted, feeds a runner (Task 5) that
// substitutes its fields into a spawned CLI invocation. `parseWake` is the sole gate between
// those two: every field is checked against the CLI's own minting grammar BEFORE substitution,
// and a hostile value in ANY field rejects the WHOLE wake — nothing spawns, nothing partially
// trusts. All five field validators are pure charset/shape predicates with no filesystem access:
// this module does no I/O and is a pure predicate over an already-parsed JSON value.
import { isMintableSeat, isMintableTxnName } from "@zettel/collaboration";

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

// A record name is a directory basename like `margin`, `collab-stress`, `the-fold` — bounded,
// charset-only, no I/O. This rejects `../`, `/`, spaces, `;`, `$`, `(`, and the like by construction.
// Deliberate deviation from the spec's literal "record → recordDirName": recordDirName runs
// existsSync/realpathSync over the runner process's CWD, so launching `zettel runner` from under
// any `*.zettel` directory made it refuse every bare record name — silently rejecting every wake,
// which is exactly the failure mode this module exists to prevent. `record` validation here is
// defense-in-depth only; the argv-array exec in Task 5 is the real injection defense for this field.
const RECORD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const parseWake = (body: unknown): ValidWake | null => {
  if (body === null || typeof body !== "object") return null;
  const { recordId, record, seat, file, seq } = body as Record<string, unknown>;

  if (recordId !== null && (typeof recordId !== "string" || !RECORD_ID_RE.test(recordId))) {
    return null;
  }
  if (typeof record !== "string" || !RECORD_NAME_RE.test(record)) return null;
  if (typeof seat !== "string" || !isMintableSeat(seat)) return null;
  if (typeof file !== "string" || !isMintableTxnName(file)) return null;
  if (seq !== null && !(typeof seq === "number" && Number.isFinite(seq))) return null;

  return { recordId, record, seat, file, seq: seq as number | null };
};
