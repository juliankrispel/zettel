import { test } from "node:test";
import assert from "node:assert/strict";
import { canContain, CONTAINMENT } from "@zettel/projection";
import { MARGINALIA } from "@zettel/marginalia";

// The paired half of packages/projection/src/root-vocabulary.test.ts.
//
// `CONTAINMENT.root` (in @zettel/projection) must declare the marker type that
// @zettel/marginalia actually mints — but neither package may import the other:
// projection sits BELOW marginalia, so projection's own test spells "marginalia" as a
// literal. That literal is only as good as something checking it still matches the
// constant. This file is that something: `tools/zettel-cli/src/reading.ts` is the real
// consumer that imports BOTH (`project` from projection, `isBodyBlock`/MARGINALIA from
// marginalia), so the seam is genuinely its concern rather than a test-only dependency.
//
// It exists because `marginalia` was missing from the root row until 2026-08-06 and was
// found by accident — by ADR 025's enclosure predicate reporting `root > marginalia` on
// the live roadmap record. Renaming the constant without updating the row would put the
// vocabulary right back where it was.
test("the marker type @zettel/marginalia mints is declared root-containable in @zettel/projection", () => {
  assert.equal(MARGINALIA, "marginalia", "MARGINALIA changed — update CONTAINMENT.root and projection's root-vocabulary test");
  assert.ok(
    canContain("root", MARGINALIA),
    `CONTAINMENT.root does not declare ${MARGINALIA}; root is [${CONTAINMENT["root"]!.join(", ")}]`,
  );
});
