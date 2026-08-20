// B-G1 (spec §9): a record with no in-reply-to marks reads back byte-identical, text and rows.
// The fixture is VENDORED FROZEN (the don't-pin-to-live-data rule) — exact assertions are safe.
//
// This file holds only the STRUCTURAL arm (no reply row carries inReplyTo). The RENDERING
// byte-identity arm lives in tools/zettel-cli/test/reply-branches-compat.test.ts — importing
// tools/zettel-cli's renderThreads from here broke the root `tsc -b` build: marginalia's
// tsconfig is an emitting project with rootDir "src" and no allowImportingTsExtensions, so a
// cross-tree `.ts` import is TS5097 ("Import declaration ... outside the rootDir")/TS6059/
// TS6307-illegal there, and it emitted stray .js/.d.ts files into tools/zettel-cli/src/ as a
// side effect of the (broken) build attempt. Keeping this file to `./comments.js` and
// `@zettel/model` — both already inside marginalia's own rootDir/dependency graph — is what
// keeps it importable by `tsc -b` at all.
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize } from "@zettel/model";
import { readThreads } from "./comments.js";

const fixture = () => deserialize(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "fixtures/pre-branches-record.json"), "utf8"));

test("B-G1: no reply row of a referenceless record carries inReplyTo", () => {
  for (const t of readThreads(fixture()))
    for (const r of t.replies) expect((r as { inReplyTo?: unknown }).inReplyTo).toBeUndefined();
});
