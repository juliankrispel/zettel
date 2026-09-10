// tools/newsprint/web/decision-refusal.test.ts
import { test, expect } from "vitest";
import { ProposalRefusedError } from "@zettel/marginalia";
import { explainDecisionRefusal } from "./decision-refusal.ts";

test("a ProposalRefusedError (a decided or retracted proposal) explains with its own message", () => {
  const err = new ProposalRefusedError(
    "accept: this proposal was already accepted by julian -- nothing was written.",
  );
  expect(explainDecisionRefusal(err)).toBe(err.message);
});

test("a liveness stale-guard refusal -- a bare Error whose message names a 'liveness stamp held by' -- explains with its own message (spec §5)", () => {
  const err = new Error(
    "zettel accept: 1 position in this write carries a liveness stamp held by julian, which outranks this seat. " +
    "Nothing was written.",
  );
  expect(explainDecisionRefusal(err)).toBe(err.message);
});

test("a bare Error that is not a liveness refusal returns null, so the caller rethrows rather than swallow a real bug", () => {
  expect(explainDecisionRefusal(new Error("boom"))).toBeNull();
});

test("anything not an Error at all also returns null", () => {
  expect(explainDecisionRefusal("not an error")).toBeNull();
  expect(explainDecisionRefusal(undefined)).toBeNull();
  expect(explainDecisionRefusal(null)).toBeNull();
});
