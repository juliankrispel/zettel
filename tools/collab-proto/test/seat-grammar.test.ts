import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  isMintableSeat, isMintableTxnName, normalizeSeat, seatOfTxnName, seatRefusal,
  SEAT_MAX_LENGTH, SEAT_GRAMMAR,
} from "../src/seat-grammar.ts";

// THE GRAMMAR, from both sides: what it must admit (every seat the live record has ever
// minted) and what it must exclude BY ALPHABET rather than by check.

const LIVE_RECORD = join(import.meta.dirname, "../../../site/homepage.zettel/txns");

test("every seat the live record has ever minted is still mintable", () => {
  // Read-only, and deliberately from the REAL record rather than a hand-copied list: a list
  // is a claim about the record that rots the moment the record grows. If this ever fails,
  // the grammar has been narrowed under a name that already exists, which is the one direction
  // it may never move.
  const seats = new Set<string>();
  const walk = (dir: string, prefix: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), rel);
      else if (e.name.endsWith(".json")) {
        const seat = seatOfTxnName(rel);
        if (seat !== null) seats.add(seat);
      }
    }
  };
  walk(LIVE_RECORD, "");
  assert.ok(seats.size >= 5, `expected the live record to carry several seats, saw ${seats.size}`);
  for (const seat of seats) {
    assert.ok(isMintableSeat(seat), `the live record minted ${JSON.stringify(seat)}; the grammar must still admit it`);
  }
});

test("the shapes the reviews and the house rules name are all admitted", () => {
  for (const seat of [
    "julian", "julian-check", "claude-cowork", "advisor/cli", "import/html",
    "cc/confident-pasteur-d734d6", "a", "0", "a1/b2", "anonymous/read",
  ]) {
    assert.ok(isMintableSeat(seat), `${JSON.stringify(seat)} must be mintable`);
  }
});

test("every hazard the review found is excluded", () => {
  const hazards: Record<string, string> = {
    "Julian Krispel": "whitespace — the 400 that discarded every keystroke",
    "julian krispel": "whitespace, lowercase or not",
    "Julian": "uppercase — one identity or two, depending on the filesystem",
    "julian_krispel": "underscore was never minted, only tolerated by the old butler pattern",
    "../../evil": "traversal",
    "..": "traversal, bare",
    "a/../b": "traversal, buried",
    "/etc/passwd": "absolute path",
    "julian.check": "a dot collides with the filename's own field separator",
    "a/b/c": "more than one namespace segment",
    "-julian": "leading hyphen",
    "julian-": "trailing hyphen",
    "": "empty",
    " ": "blank",
    "julian\n": "a newline, which a filename would carry",
    "café": "non-ASCII: two byte sequences can normalize to one name",
  };
  for (const [seat, why] of Object.entries(hazards)) {
    assert.equal(isMintableSeat(seat), false, `${JSON.stringify(seat)} must be refused (${why})`);
  }
});

test("the length cap is enforced on the seat, not on the filename", () => {
  const ok = "a".repeat(SEAT_MAX_LENGTH);
  assert.ok(isMintableSeat(ok));
  assert.equal(isMintableSeat("a".repeat(SEAT_MAX_LENGTH + 1)), false);
  // The same seat inside a txn name: the counter range and `.json` do not eat into the budget,
  // and the over-long one is still refused there.
  assert.ok(isMintableTxnName(`${ok}.0-9.json`));
  assert.equal(isMintableTxnName(`${"a".repeat(SEAT_MAX_LENGTH + 1)}.0-9.json`), false);
});

test("a mintable txn filename is exactly a mintable seat plus a counter range", () => {
  for (const name of ["julian.0.json", "julian.0-17.json", "advisor/cli.3-9.json", "cc/quiet-otter.0.json"]) {
    assert.ok(isMintableTxnName(name), `${name} must be mintable`);
  }
  for (const name of [
    "Julian Krispel.0-17.json", // the measured 400
    "../evil.0-1.json",
    "julian.0-2.json/../../escape.json",
    "/abs.0-2.json",
    "julian.0-2.txt",
    "julian.0-2",
    "no-counter-range.json",
    "a/b/c.0.json",
    "JULIAN.0.json",
    "jul_ian.0.json",
    "",
  ]) {
    assert.equal(isMintableTxnName(name), false, `${JSON.stringify(name)} must be refused`);
  }
});

// NORMALIZATION IS A PROPOSAL. These are the strings the prompt shows a person and every other
// door prints as "did you mean" — never applies.
test("normalizeSeat proposes the name a person most likely meant", () => {
  assert.equal(normalizeSeat("Julian Krispel"), "julian-krispel");
  assert.equal(normalizeSeat("  Julian   Krispel  "), "julian-krispel");
  assert.equal(normalizeSeat("Advisor/CLI"), "advisor/cli");
  assert.equal(normalizeSeat("julian_krispel"), "julian-krispel");
  assert.equal(normalizeSeat("J. O'Brien"), "j-o-brien");
  // Traversal normalizes to the only part of it that names anything.
  assert.equal(normalizeSeat("../../evil"), "evil");
  // More than two segments collapse rather than lose a word.
  assert.equal(normalizeSeat("a/b/c"), "a/b-c");
  // An over-long name is capped, and the cap never leaves a trailing hyphen behind.
  const long = normalizeSeat(`${"x".repeat(70)}-tail`);
  assert.ok(long !== null && long.length <= SEAT_MAX_LENGTH && isMintableSeat(long));
  // Nothing to make a name from is null, not an empty string that would read as a seat.
  for (const empty of ["", "   ", "...", "///", "🙂"]) {
    assert.equal(normalizeSeat(empty), null, `${JSON.stringify(empty)} has no seat in it`);
  }
});

test("every proposal normalizeSeat returns is itself mintable", () => {
  // The property that matters: the prompt can always accept what it just offered. A proposal
  // the grammar then rejects would make the prompt argue with its own suggestion.
  const corpus = [
    "Julian Krispel", "JULIAN", "a b c d", "../../evil", "/etc/passwd", "a/b/c/d/e",
    "-lead", "trail-", "--double--", "x".repeat(200), "Ana Ruiz-Pérez", "user@example.com",
    "C:\\Users\\jk", "cc/Confident-Pasteur-D734D6", "9lives", "_", "-",
  ];
  for (const raw of corpus) {
    const p = normalizeSeat(raw);
    if (p !== null) assert.ok(isMintableSeat(p), `normalizeSeat(${JSON.stringify(raw)}) = ${JSON.stringify(p)} is not mintable`);
  }
});

test("a refusal names the door, states the rule, and offers the name", () => {
  const msg = seatRefusal("Julian Krispel", "--agent");
  assert.match(msg, /--agent/);
  assert.match(msg, /julian-krispel/);
  assert.ok(msg.includes(SEAT_GRAMMAR), "the rule itself must be printed, not merely alluded to");
  assert.match(msg, /Nothing was written/, "the caller must be told the write did not happen");
});
