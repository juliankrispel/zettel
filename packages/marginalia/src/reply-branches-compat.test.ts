// B-G1 (spec §9): a record with no in-reply-to marks reads back byte-identical, text and rows.
// The fixture is VENDORED FROZEN (the don't-pin-to-live-data rule) — exact assertions are safe.
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deserialize } from "@zettel/model";
import { readThreads } from "./comments.js";
import { renderThreads } from "../../../tools/zettel-cli/src/reading.ts";

const fixture = () => deserialize(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "fixtures/pre-branches-record.json"), "utf8"));

const EXPECTED_RENDERING_FROM_MERGE_BASE =
  "● “Shared”  thread=45.anVsaWFu\n" +
  "    julian: first turn   reply=47.anVsaWFu\n" +
  "    julian: second turn\n" +
  "    \n" +
  "    with a continuation block   reply=58.anVsaWFu\n" +
  "    advisor/claude: third turn, other seat   reply=0.YWR2aXNvci9jbGF1ZGU";

test("B-G1: pre-branches record — rendered reading is byte-identical to the vendored snapshot", () => {
  const rendered = renderThreads(readThreads(fixture()));
  // Paste the EXACT rendered string observed at merge base as the expectation (run once, copy
  // verbatim — this is the frozen half of the vendor-it-frozen rule). Then assert equality.
  expect(rendered).toBe(EXPECTED_RENDERING_FROM_MERGE_BASE);
});

test("B-G1: no reply row of a referenceless record carries inReplyTo", () => {
  for (const t of readThreads(fixture()))
    for (const r of t.replies) expect((r as { inReplyTo?: unknown }).inReplyTo).toBeUndefined();
});
