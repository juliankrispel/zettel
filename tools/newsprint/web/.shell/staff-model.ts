export interface LedgerRow {
  readonly seat: string;
  readonly exited: string;
  readonly record: string;
  readonly thread: string;
  readonly temperature: "cold" | "resume";
  readonly durationMs: number;
  readonly code: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly logDir: string;
}
export interface SignedRecord {
  readonly name: string;
  readonly signed: true;
  readonly founder: string;
  readonly granted: readonly string[];
  readonly revoked: readonly string[];
  readonly regime?: "sealed" | "clear";
}
/**
 * The host's reading of who works here, as `/.well-known/zettel/staff` answers it.
 *
 * NO `runners` FIELD, SINCE BOARD ROW 180 (2026-09-28). There is no in-app runner to read: an agent
 * answers by being brought -- it introduces its seat through the MCP door and holds it with
 * `zettel_wait`. `introduced` is therefore the whole of who this host knows, and it is what the `@`
 * menu offers. A host that still SENDS `runners` (an older build, a cached reading) is not refused
 * over it; the field is simply not read, so a runner it names is never offered as a colleague this
 * machine could summon.
 */
export interface StaffSnapshot {
  readonly running: readonly { seat: string; pid: number | null; record: string; started: string }[];
  readonly runs: readonly LedgerRow[];
  readonly records: readonly (SignedRecord | { name: string; signed: false } | { name: string; signed: true; error: string })[];
  /**
   * Seats this host has MET through `zettel_introduce`, with the one line each gave (row 139).
   * OPTIONAL: a host that predates the field must degrade to "nothing to offer", never to a thrown
   * shape error that would blank the `@` menu over a capability it simply does not have.
   */
  readonly introduced?: readonly { readonly seat: string; readonly purpose: string }[];
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const stringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

export const snapshotOf = (value: unknown): StaffSnapshot => {
  if (!object(value) || !Array.isArray(value.running)
    || !Array.isArray(value.runs) || !Array.isArray(value.records)) throw new Error("the staff reading has the wrong shape");
  if (!value.running.every((run) => object(run) && typeof run.seat === "string"
    && (run.pid === null || typeof run.pid === "number") && typeof run.record === "string"
    && typeof run.started === "string" && Number.isFinite(Date.parse(run.started)))) {
    throw new Error("the staff reading contains an invalid live run");
  }
  if (!value.runs.every((run) => object(run) && typeof run.seat === "string"
    && (run.temperature === "cold" || run.temperature === "resume") && typeof run.durationMs === "number"
    && (run.code === null || typeof run.code === "number") && (run.signal === null || typeof run.signal === "string")
    && typeof run.exited === "string" && Number.isFinite(Date.parse(run.exited))
    && typeof run.record === "string" && typeof run.thread === "string"
    && typeof run.timedOut === "boolean" && typeof run.logDir === "string")) {
    throw new Error("the staff reading contains an invalid ledger row");
  }
  if (!value.records.every((record) => object(record) && typeof record.name === "string"
    && typeof record.signed === "boolean" && (record.signed === false
      || typeof record.error === "string"
      || (typeof record.founder === "string" && stringArray(record.granted) && stringArray(record.revoked)
        && (record.regime === undefined || record.regime === "sealed" || record.regime === "clear"))))) {
    throw new Error("the staff reading contains an invalid record grant");
  }
  if (value.introduced !== undefined && (!Array.isArray(value.introduced)
    || !value.introduced.every((seat) => object(seat) && typeof seat.seat === "string" && typeof seat.purpose === "string"))) {
    throw new Error("the staff reading contains an invalid introduced seat");
  }
  return value as unknown as StaffSnapshot;
};
