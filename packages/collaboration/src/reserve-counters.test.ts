import { test } from "vitest";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize } from "@zettel/model";
import { Client } from "./client-core.ts";
import { rangeStart, rangeEnd, rangeToken } from "./txn-io.ts";
import type { TxnFile } from "./doc-dir.ts";

// I1 (final-review, Important). `reserveCounters` used to call `parseAnyTxn` UNGUARDED over
// whatever files it was handed. `clientFor` (tools/zettel-cli/src/mcp-tools.ts) feeds it the
// WHOLE excluded set -- every file `classifyRecord` rejected -- which includes files rejected
// because they failed to PARSE (malformed JSON, an unknown tv:1 field, an unsupported `tv`), not
// only ones that parsed fine but failed to VERIFY (a wrong key, a bad signature). A parse
// failure re-thrown out of `reserveCounters` crashed every subsequent MCP write on a signed
// record that happened to carry one such file, where `loadDoc` tolerates the identical file on
// read (ADR 021's never-brick law). These tests exercise `reserveCounters` directly, one tier at
// a time; tools/zettel-cli/test/mcp-tools.test.ts covers the same fix through the real
// `zettel_append` MCP tool (the reviewer's exact probe, all three junk shapes).
const seedBase = () => serialize(doc(marker(pid("julian", 0), "paragraph")));

test("reserveCounters tier 1: a file whose envelope parses reserves its ENVELOPE-claimed range (unchanged by this fix)", () => {
  const base = seedBase();
  const c = new Client("julian", base);
  const claimedRange = rangeToken(5, 14); // julian's birth marker consumes only counter 0, so
                                           // 5-14 is deliberately claimed further out.
  const claimed: TxnFile = {
    name: `julian.${claimedRange}.json`,
    json: JSON.stringify({ tv: 0, agent: "julian", range: claimedRange, seq: 1, meta: {}, ops: [] }),
  };
  c.reserveCounters([claimed]);
  const minted = c.append("after the reservation", "test");
  const mintedRange = (JSON.parse(minted.json) as { range: string }).range;
  assert.ok(rangeStart(mintedRange) > rangeEnd(claimedRange), `minted range ${mintedRange} must land past the reserved ${claimedRange}`);
});

test("reserveCounters tier 2 (I1 fix): a file whose BODY fails to parse (malformed JSON) reserves its FILENAME-claimed range instead of throwing", () => {
  const base = seedBase();
  const c = new Client("julian", base);
  // Claims counters 1-10 under julian's own agent -- exactly where the next unreserved append
  // would otherwise land, since the birth marker above consumes only counter 0.
  const junk: TxnFile = { name: "julian.1-10.json", json: "{ this is not valid json" };

  // Must not throw -- this is the whole of I1.
  assert.doesNotThrow(() => c.reserveCounters([junk]));

  const minted = c.append("lands beside the junk file", "test");
  const mintedRange = (JSON.parse(minted.json) as { range: string }).range;
  assert.ok(rangeStart(mintedRange) > 10, `minted range ${mintedRange} must start past the junk file's claimed 1-10`);
});

test("reserveCounters tier 2 (I1 fix): an unsupported tv (tv:2) reserves its FILENAME-claimed range instead of throwing", () => {
  const base = seedBase();
  const c = new Client("julian", base);
  const junk: TxnFile = {
    name: "julian.1-10.json",
    json: JSON.stringify({ tv: 2, agent: "julian", range: "1-10", seq: 1, meta: {}, ops: [] }),
  };
  assert.doesNotThrow(() => c.reserveCounters([junk]));
  const minted = c.append("lands beside the tv:2 junk file", "test");
  const mintedRange = (JSON.parse(minted.json) as { range: string }).range;
  assert.ok(rangeStart(mintedRange) > 10, `minted range ${mintedRange} must start past the junk file's claimed 1-10`);
});

test("reserveCounters tier 2 (I1 fix): a tv:1 envelope with an unknown field reserves its FILENAME-claimed range instead of throwing", () => {
  const base = seedBase();
  const c = new Client("julian", base);
  const junk: TxnFile = {
    name: "julian.1-10.json",
    json: JSON.stringify({ tv: 1, agent: "julian", range: "1-10", seq: 1, meta: {}, ops: [], key: "x", bogus: true }),
  };
  assert.doesNotThrow(() => c.reserveCounters([junk]));
  const minted = c.append("lands beside the unknown-field junk file", "test");
  const mintedRange = (JSON.parse(minted.json) as { range: string }).range;
  assert.ok(rangeStart(mintedRange) > 10, `minted range ${mintedRange} must start past the junk file's claimed 1-10`);
});

test("reserveCounters tier 3: a name that fails BOTH the envelope parse AND the filename grammar reserves nothing, and does not throw", () => {
  const base = seedBase();
  const c = new Client("julian", base);
  // Not `<agent>.<range>.json`-shaped at all -- no range to derive from a name that names one.
  const junk: TxnFile = { name: "not-a-txn-filename.txt", json: "also not valid json" };
  assert.doesNotThrow(() => c.reserveCounters([junk]));
  // Nothing was claimed on julian's behalf, so the very next counter (1, right after the birth
  // marker's 0) is still free.
  const minted = c.append("unaffected by the ungrammatical junk name", "test");
  const mintedRange = (JSON.parse(minted.json) as { range: string }).range;
  assert.equal(rangeStart(mintedRange), 1, `minted range ${mintedRange} should start at the very next free counter`);
});
