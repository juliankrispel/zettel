import { expect, test } from "vitest";
import { snapshotOf, type StaffSnapshot, type LedgerRow } from "./staff-model.ts";

// WHAT THIS FILE STOPPED TESTING, AND WHY (board row 180, 2026-09-28). `staffRows`, `recordRows`
// and `mayActOn` were this module's derivations for the staff PAGE -- the runner list, its per-record
// grant partition, and who may grant whom from it. The page is retired with the in-app runner it
// managed, and those three had no other caller, so they went with it. What survives is the reading
// itself: `snapshotOf`, which the `@` menu's seat list parses through (`known-seats.ts`) and the
// margin's own poll reads beside.
const run = (seat: string, exited: string): LedgerRow => ({
  seat, exited, record: "notes", thread: "thread", temperature: "cold", durationMs: 500,
  code: 0, signal: null, timedOut: false, logDir: "/runs/one",
});
const snapshot: StaffSnapshot = {
  running: [{ seat: "archivist/claude", pid: 1, record: "notes", started: "2026-09-12T11:59:00Z" }],
  runs: [run("reader/local", "2026-09-12T10:00:00Z"), run("archivist/claude", "2026-09-12T11:00:00Z")],
  records: [
    { name: "open", signed: false },
    { name: "granted", signed: true, founder: "julian", granted: ["julian", "reader/local"], revoked: [] },
    { name: "broken", signed: true, error: "cannot read grants" },
  ],
};

test("snapshot validation rejects malformed data before anything reads it", () => {
  expect(snapshotOf(snapshot)).toBe(snapshot);
  for (const invalid of [null, { ...snapshot, running: [{}] },
    { ...snapshot, runs: [{ ...snapshot.runs[0], exited: "not a date" }] },
    { ...snapshot, records: [{ name: "broken", signed: true, granted: [] }] }]) {
    expect(() => snapshotOf(invalid)).toThrow(/staff reading/);
  }
});

test("a reading with no runners key at all is valid: there are no runners to report", () => {
  expect(snapshotOf(snapshot).running).toBe(snapshot.running);
  // And a host that still sends one is not refused over it -- the key is simply not read.
  expect(snapshotOf({ ...snapshot, runners: [{ seat: "cc/old", nonsense: true }] })).toBeTruthy();
});

test("snapshot validation carries the host's introduced seats with their purpose, and refuses a malformed one", () => {
  const base = { running: [], runs: [], records: [] };
  expect(snapshotOf({ ...base, introduced: [{ seat: "cc/rafyo-payments", purpose: "the VAT briefing" }] }).introduced)
    .toEqual([{ seat: "cc/rafyo-payments", purpose: "the VAT briefing" }]);
  expect(snapshotOf(base).introduced).toBeUndefined();
  expect(() => snapshotOf({ ...base, introduced: [{ seat: "cc/x" }] })).toThrow("introduced");
});
