import { expect, test } from "vitest";
import { mayActOn, recordRows, snapshotOf, staffRows, type StaffSnapshot, type LedgerRow } from "./staff-model.ts";

const now = Date.parse("2026-09-12T12:00:00Z");
const run = (seat: string, exited: string): LedgerRow => ({
  seat, exited, record: "notes", thread: "thread", temperature: "cold", durationMs: 500,
  code: 0, signal: null, timedOut: false, logDir: "/runs/one",
});
const snapshot: StaffSnapshot = {
  runners: ["archivist/claude", "agent/new", "reader/local"].map(seat => ({
    seat, hasResumeArgv: false, machine: { repos: [], egress: "none" },
  })),
  running: [{ seat: "archivist/claude", pid: 1, record: "notes", started: "2026-09-12T11:59:00Z" }],
  runs: [run("reader/local", "2026-09-12T10:00:00Z"), run("archivist/claude", "2026-09-12T11:00:00Z")],
  records: [
    { name: "open", signed: false },
    { name: "granted", signed: true, founder: "julian", granted: ["julian", "reader/local"], revoked: [] },
    { name: "available", signed: true, founder: "julian", granted: ["julian"], revoked: [] },
    { name: "revoked", signed: true, founder: "julian", granted: ["julian", "reader/local"], revoked: ["reader/local"] },
    { name: "broken", signed: true, error: "cannot read grants" },
  ],
};

test("rows retain runner order and derive names, live activity and absent history without guessing", () => {
  expect(staffRows(snapshot, now).map(({ name, initial, activity }) => ({ name, initial, activity }))).toEqual([
    { name: "Archivist", initial: "A", activity: "Answering now" },
    { name: "Agent", initial: "A", activity: "No answer in the recent ledger" },
    { name: "Reader", initial: "R", activity: "Last answered 2h ago" },
  ]);
  expect(staffRows(snapshot, now)[2]?.last).toBe(snapshot.runs[0]);
});

test.each([
  ["2026-09-12T12:01:00Z", "just now"],
  ["2026-09-12T11:59:01Z", "just now"],
  ["2026-09-12T11:59:00Z", "1m ago"],
  ["2026-09-12T11:00:00Z", "1h ago"],
  ["2026-09-11T12:00:00Z", "1d ago"],
])("last answered uses the last ledger entry's exit %s, including clock skew", (exited, expected) => {
  const rows = staffRows({ ...snapshot, runs: [...snapshot.runs, run("reader/local", exited)] }, now);
  expect(rows[2]?.activity).toBe(`Last answered ${expected}`);
  expect(rows[2]?.last?.exited).toBe(exited);
});

test("signed-only partition preserves revocation and reports unreadable grant state", () => {
  const rows = recordRows(snapshot, "julian", "reader/local");
  expect(rows.granted.map(row => row.name)).toEqual(["granted"]);
  expect(rows.ungranted.map(row => [row.name, row.isRevoked])).toEqual([["available", false], ["revoked", true]]);
  expect(rows.errors).toEqual([{ name: "broken", signed: true, error: "cannot read grants" }]);
  expect(recordRows(snapshot, "outsider", "reader/local").ungranted.map(row => row.name)).toEqual(["revoked"]);
});

test("grant authority needs a live viewer and either founder authority or a lower target seat", () => {
  const record = { name: "r", signed: true as const, founder: "founder", granted: ["founder", "nik", "old"], revoked: ["old"] };
  expect(mayActOn(record, "founder", "zz/agent").mayAct).toBe(true);
  expect(mayActOn(record, "nik", "cc/agent").mayAct).toBe(true);
  expect(mayActOn(record, "nik", "zz/agent").mayAct).toBe(false);
  expect(mayActOn(record, "nik", "nik").mayAct).toBe(false);
  expect(mayActOn(record, "old", "cc/agent").mayAct).toBe(false);
  expect(mayActOn({ ...record, revoked: ["founder"] }, "founder", "cc/agent").mayAct).toBe(false);
});

test("snapshot validation rejects malformed data before deriving any rows", () => {
  expect(snapshotOf(snapshot)).toBe(snapshot);
  for (const invalid of [null, { ...snapshot, runners: [{}] }, { ...snapshot, running: [{}] },
    { ...snapshot, runs: [{ ...snapshot.runs[0], exited: "not a date" }] },
    { ...snapshot, records: [{ name: "broken", signed: true, granted: [] }] }]) {
    expect(() => snapshotOf(invalid)).toThrow(/staff reading/);
  }
});

test("snapshot validation carries the host's introduced seats with their purpose, and refuses a malformed one", () => {
  const base = { runners: [], running: [], runs: [], records: [] };
  expect(snapshotOf({ ...base, introduced: [{ seat: "cc/rafyo-payments", purpose: "the VAT briefing" }] }).introduced)
    .toEqual([{ seat: "cc/rafyo-payments", purpose: "the VAT briefing" }]);
  expect(snapshotOf(base).introduced).toBeUndefined();
  expect(() => snapshotOf({ ...base, introduced: [{ seat: "cc/x" }] })).toThrow("introduced");
});
