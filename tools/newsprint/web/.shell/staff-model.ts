import { formatClaimedTime } from "../attribution.ts";

export interface Runner {
  readonly seat: string;
  readonly hasResumeArgv: boolean;
  readonly machine: { readonly repos: readonly string[]; readonly egress: "none" | "internet" };
  /** The Claude account it answers from, by label, only when it is not the default. */
  readonly account?: string;
  readonly command?: string;
}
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
/** A runner this machine could hire from, as the host found it. */
export interface HireableRunner {
  readonly kind: string;
  readonly label: string;
  /** Present on this machine. */
  readonly installed: boolean;
  /** This host can write a runner entry for it. */
  readonly hireable: boolean;
  /** When `hireable` is false, what to do instead. */
  readonly instead?: string;
}
/** A Claude account a hire may choose from (staff-hire.ts `Account`). */
export interface HireableAccount {
  readonly label: string;
  readonly dir: string;
  readonly default: boolean;
}
export interface StaffSnapshot {
  readonly runners: readonly Runner[];
  readonly running: readonly { seat: string; pid: number | null; record: string; started: string }[];
  readonly runs: readonly LedgerRow[];
  readonly records: readonly (SignedRecord | { name: string; signed: false } | { name: string; signed: true; error: string })[];
  /**
   * Who could be hired. OPTIONAL, deliberately: a page served by a host that predates this field
   * must degrade to "no hire door" rather than throw "the staff reading has the wrong shape",
   * which would blank the whole staff page over a capability it simply does not have.
   */
  readonly hiring?: { readonly runners: readonly HireableRunner[]; readonly accounts?: readonly HireableAccount[] };
  /**
   * Seats this host has MET through `zettel_introduce` but not hired, with the one line each gave
   * (row 139). OPTIONAL for the same reason `hiring` is: a host that predates the field must
   * degrade to "nothing to offer", never to a thrown shape error.
   */
  readonly introduced?: readonly { readonly seat: string; readonly purpose: string }[];
}

export const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const stringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

export const snapshotOf = (value: unknown): StaffSnapshot => {
  if (!object(value) || !Array.isArray(value.runners) || !Array.isArray(value.running)
    || !Array.isArray(value.runs) || !Array.isArray(value.records)) throw new Error("the staff reading has the wrong shape");
  if (!value.runners.every((runner) => object(runner) && typeof runner.seat === "string"
    && typeof runner.hasResumeArgv === "boolean" && object(runner.machine)
    && stringArray(runner.machine.repos) && (runner.machine.egress === "none" || runner.machine.egress === "internet")
    && (runner.command === undefined || typeof runner.command === "string")
    && (runner.account === undefined || typeof runner.account === "string"))) {
    throw new Error("the staff reading contains an invalid runner");
  }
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
  if (value.hiring !== undefined) {
    if (!object(value.hiring) || !Array.isArray(value.hiring.runners)
      || !value.hiring.runners.every((runner) => object(runner) && typeof runner.kind === "string"
        && typeof runner.label === "string" && typeof runner.installed === "boolean"
        && typeof runner.hireable === "boolean"
        && (runner.instead === undefined || typeof runner.instead === "string"))) {
      throw new Error("the staff reading contains an invalid hiring offer");
    }
    if (value.hiring.accounts !== undefined && (!Array.isArray(value.hiring.accounts)
      || !value.hiring.accounts.every((account) => object(account) && typeof account.label === "string"
        && typeof account.dir === "string" && typeof account.default === "boolean"))) {
      throw new Error("the staff reading contains an invalid account");
    }
  }
  if (value.introduced !== undefined && (!Array.isArray(value.introduced)
    || !value.introduced.every((seat) => object(seat) && typeof seat.seat === "string" && typeof seat.purpose === "string"))) {
    throw new Error("the staff reading contains an invalid introduced seat");
  }
  return value as unknown as StaffSnapshot;
};

export const mayActOn = (record: SignedRecord, viewer: string, target: string) => {
  const granted = new Set(record.granted);
  const revoked = new Set(record.revoked);
  const viewerLive = granted.has(viewer) && !revoked.has(viewer);
  const targetLive = granted.has(target) && !revoked.has(target);
  return { targetLive, isRevoked: revoked.has(target), mayAct: viewerLive && (viewer === record.founder || target < viewer) };
};

export const staffRows = (snapshot: StaffSnapshot, now: number) => snapshot.runners.map(runner => {
  const first = runner.seat.split("/")[0] ?? "";
  const name = first.charAt(0).toUpperCase() + first.slice(1);
  // The ledger is append ordered; its last row is the last recorded run, even if clocks move.
  const runs = snapshot.runs.filter(run => run.seat === runner.seat);
  const last = runs.at(-1);
  const activity = snapshot.running.some(run => run.seat === runner.seat) ? "Answering now"
    : last ? `Last answered ${formatClaimedTime(Date.parse(last.exited), now).text}`
      : "No answer in the recent ledger";
  return { ...runner, name, initial: name.charAt(0), activity, last, runs };
});
export type StaffRow = ReturnType<typeof staffRows>[number];

export const recordRows = (snapshot: StaffSnapshot, viewer: string, target: string) => {
  const granted = [];
  const ungranted = [];
  const errors = [];
  for (const record of snapshot.records) {
    if (!record.signed) continue;
    if ("error" in record) { errors.push(record); continue; }
    const state = mayActOn(record, viewer, target);
    const row = { ...record, ...state };
    if (state.targetLive) granted.push(row);
    else if (state.isRevoked || state.mayAct) ungranted.push(row);
  }
  return { granted, ungranted, errors };
};
