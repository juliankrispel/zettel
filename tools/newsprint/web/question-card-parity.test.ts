// @vitest-environment jsdom
// tools/newsprint/web/question-card-parity.test.ts
//
// Fix round 2: gate 6, card/CLI parity, exercised as an actual PARITY test rather than two
// separately-asserting unit tests. Reproduces the exact regression fix round 2 found: option1
// holds `chosen=false` (its true, live, effective state -- reachable via `zettel mark <option>
// --set chosen=false`, which nothing refuses since `chosen` is not in `STRUCTURAL_MARKS`), and
// a DIFFERENT sibling option holds `chosen=true`. `resolveAmongSiblings` (@zettel/model) only
// ever treats a `value === true` claim as a candidate for the sibling contest -- a `false`
// claim was never in that contest -- but `tools/zettel-cli/src/block-marks.ts`'s own
// cross-sibling override did not mirror that guard, so it shadowed option1's `chosen=false`
// claim (`effective: false`) even though it is not, and was never, contested. The card
// (correctly) left option1 undecorated either way, so the two surfaces DISAGREED about the
// same record -- exactly the asymmetry gate 6 exists to catch.
//
// This file imports `tools/zettel-cli/src/*` by RELATIVE path (the same cross-tool relative
// import `tools/newsprint/web/writes.ts` already uses for `tools/collab-proto/src/client-core.ts`
// -- zettel-cli is not a package dependency of newsprint, but its source resolves fine via
// Node/Vite's path-based module resolution, and its own `@zettel/*` imports resolve from ITS
// OWN `node_modules`, unaffected by which test file happens to import it).
import { expect, test } from "vitest";
import { addMark, apply, doc, marker, offsetOf, pid, text, tx, type Doc } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "@zettel/view-dom";
import { blockMarks } from "../../zettel-cli/src/block-marks.ts";
import { bodyReadings } from "../../zettel-cli/src/reading.ts";

// Ruled shape: outer list > question list-item (kind=question, status=decided) > nested list >
// two option list-items. option1 (`pid("s", 31)`) holds ONLY a `chosen=false` claim; option2
// (`pid("s", 40)`) holds a `chosen=true` claim -- NOT a contest (option1's claim is not a
// candidate at all), so there is exactly one resolved winner and this fixture is NOT the
// concurrent case fix round 1 already gates.
const parityDoc = (): Doc => {
  let d = doc(
    marker(pid("s", 0), "list"),
    marker(pid("julian", 1), "list-item", {}, pid("s", 0)),
    text(pid("s", 2), "Ship it now, or wait?"),
    marker(pid("s", 30), "list", {}, pid("julian", 1)),
    marker(pid("s", 31), "list-item", {}, pid("s", 30)),
    text(pid("s", 32), "Ship now"),
    marker(pid("s", 40), "list-item", {}, pid("s", 30)),
    text(pid("s", 41), "Wait a week"),
  );
  const qOff = offsetOf(d, pid("julian", 1))!;
  d = apply(d, tx({ agent: "mark", origin: "test" }, addMark(d, qOff, qOff + 1, "kind", pid("mark", 0), "question")));
  d = apply(d, tx({ agent: "mark", origin: "test" }, addMark(d, qOff, qOff + 1, "status", pid("mark", 1), "decided")));
  const option1Off = offsetOf(d, pid("s", 31))!;
  const option2Off = offsetOf(d, pid("s", 40))!;
  d = apply(d, tx({ agent: "julian", origin: "test" }, addMark(d, option1Off, option1Off + 1, "chosen", pid("julian", 100), false)));
  d = apply(d, tx({ agent: "julian", origin: "test" }, addMark(d, option2Off, option2Off + 1, "chosen", pid("julian", 200), true)));
  return d;
};

test("PARITY: chosen=false on one option and chosen=true on its sibling read the SAME on the card and the CLI", () => {
  const d = parityDoc();

  // THE CARD.
  const { root } = render(d, project(d));
  const options = [...root.querySelectorAll('[data-z-option="true"]')];
  expect(options).toHaveLength(2);
  const option1El = options[0]!;
  const option2El = options[1]!;
  expect(option1El.hasAttribute("data-z-chosen"), "the card must leave the chosen=false option undecorated").toBe(false);
  expect(option2El.getAttribute("data-z-chosen"), "the card must mark the chosen=true option").toBe("true");
  // Not contested -- option1's claim was never a candidate.
  expect(root.querySelector("[data-z-question]")?.hasAttribute("data-z-question-contested")).toBe(false);

  // THE CLI. Same doc, `zettel read --block <handle> --marks`'s own reading path.
  const rows = bodyReadings(d);
  const row1 = rows.find((r) => r.markerId.agent === "s" && r.markerId.counter === 31)!;
  const row2 = rows.find((r) => r.markerId.agent === "s" && r.markerId.counter === 40)!;
  const reading1 = blockMarks(d, row1);
  const reading2 = blockMarks(d, row2);
  const chosen1 = reading1.state.find((m) => m.type === "chosen")!;
  const chosen2 = reading2.state.find((m) => m.type === "chosen")!;

  expect(chosen1.value, "fixture: option1's own claim really is chosen=false").toBe(false);
  expect(chosen2.value, "fixture: option2's own claim really is chosen=true").toBe(true);

  // THE PARITY ASSERTION: card and CLI must agree about BOTH options, not just the winner.
  // option1's chosen=false claim is its true, live, effective state -- the CLI must say so,
  // matching the card leaving it undecorated (both surfaces say "this option is not chosen",
  // neither says "this option's claim is shadowed by a contest it was never part of").
  expect(chosen1.effective, "option1's chosen=false claim must read effective, not shadowed").toBe(true);
  expect(chosen2.effective, "option2's chosen=true claim must read effective -- the resolved winner").toBe(true);
});
