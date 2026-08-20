// B-G1 (spec §9): a record with no in-reply-to marks reads back byte-identical, text and rows.
// The fixture is VENDORED FROZEN (packages/marginalia/src/fixtures/pre-branches-record.json —
// the don't-pin-to-live-data rule) — exact assertions are safe.
//
// This is the RENDERING arm. It lives in this tree, not packages/marginalia, because
// `renderThreads` lives in this tree's src/reading.ts and this tree's tsconfig has
// `allowImportingTsExtensions` + `noEmit: true` (it's not part of the root `tsc -b` composite
// build at all — see scripts/typecheck-all.mjs), so importing a `.ts` file by its relative path
// is exactly this tree's own idiom (see e.g. test/reading.test.ts). Doing the same import from
// packages/marginalia broke the root build; that STRUCTURAL half of B-G1 (no reply carries
// inReplyTo) stays behind in packages/marginalia/src/reply-branches-compat.test.ts, which needs
// nothing from this tree.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { renderThreads } from "../src/reading.ts";

// Resolved from import.meta.url, not cwd, so this reads the same fixture from any checkout
// (tools/zettel-cli/test -> tools/zettel-cli -> tools -> repo root).
const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)), "..", "..", "..",
  "packages/marginalia/src/fixtures/pre-branches-record.json",
);
const fixture = () => deserialize(readFileSync(fixturePath, "utf8"));

// Captured verbatim from a run against the vendored fixture (frozen half of the
// vendor-it-frozen rule) — one thread with a reaction on its first reply and a multi-block
// second reply, one resolved second thread with no replies.
const EXPECTED_RENDERING_FROM_MERGE_BASE =
  "● “Shared”  thread=45.anVsaWFu\n" +
  "    julian: first turn  👍1   reply=47.anVsaWFu\n" +
  "    julian: second turn\n" +
  "    \n" +
  "    with a continuation block   reply=58.anVsaWFu\n" +
  "    advisor/claude: third turn, other seat   reply=0.YWR2aXNvci9jbGF1ZGU\n" +
  "\n" +
  "● [resolved] “prose”  thread=24.YWR2aXNvci9jbGF1ZGU";

test("B-G1: pre-branches record -- rendered reading is byte-identical to the vendored snapshot", () => {
  const rendered = renderThreads(readThreads(fixture()));
  assert.equal(rendered, EXPECTED_RENDERING_FROM_MERGE_BASE);
});
