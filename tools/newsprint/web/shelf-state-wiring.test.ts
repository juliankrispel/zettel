// tools/newsprint/web/shelf-state-wiring.test.ts
//
// THE WIRING, WHERE THE FEATURE IS ACTUALLY TURNED ON.
//
// `shelf-state.ts` (the kernel), the `/.shelf/state` route, and `documents-pane.tsx`'s render of
// `states`/`stateError` are all built and tested in isolation -- and none of that proves anything
// calls `fetchShelfState`. Before this gate `main.ts` had zero references to shelf state: the
// shelf would render with no band and no state lines, forever, with the whole suite green.
//
// `main.ts` cannot be imported by a test -- fetch/EventSource/location.search all run at its
// module top level -- so, same as `changes-wiring.test.ts` and documents-pane.test.ts's own
// "main.ts's arrangement wiring" block (the direct precedent for a phase-three fetch beside
// phase two's), the wiring is gated by reading the source.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

// Comments stripped, same helper (and same reason) as `changes-wiring.test.ts`'s `codeOf`: a
// gate built from raw source cannot tell a live call from a commented-out one, and a mutation
// that disables the wiring by commenting the line out is exactly the shape a careless "quick
// revert" takes. Matching raw source would also red on a comment that merely explains the rule
// in prose -- stripping comments first rules out both failure directions at once.
const codeOf = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const main = codeOf(readFileSync(resolve(process.cwd(), "tools/newsprint/web/main.ts"), "utf8"));

describe("main.ts's shelf-state wiring", () => {
  test("opening the shelf fetches its state", () => {
    const open = /const openDocuments = \(\): void => \{[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
    expect(open, "openDocuments must be findable in main.ts").not.toBe("");
    expect(open, "fetchShelfState must be called from openDocuments").toMatch(/fetchShelfState\(/);

    // THE VIEWER IS THE READER'S OWN SEAT, reused rather than re-parsed. `AGENT` is the module's
    // one validated `?as=` value (the page already refuses to boot without it); a second parse
    // here would be a second place to disagree with the first, and a fabricated fallback seat
    // would answer "what is owed" for nobody in particular.
    const call = /fetchShelfState\(([^)]*)\)/.exec(open)?.[1] ?? "";
    expect(call, "the fetch must be handed this page's own validated seat").toMatch(/\bAGENT\b/);
    expect(call, "no query string may be re-parsed for the seat").not.toMatch(/params\.get\(/);

    // POSITION, NOT JUST PRESENCE. `fetchShelfState(origin, viewer)` -- both parameters are
    // typed `string`, so `tsc` cannot catch a swap, and a regex that only checks `AGENT` appears
    // somewhere in the call passes just as well on `fetchShelfState(AGENT, location.origin)`,
    // which mints a URL out of the seat and hands the server a viewer named after this origin.
    // This assertion is the only thing in the toolchain that can catch that swap.
    expect(call, "location.origin must be the first argument, AGENT the second")
      .toMatch(/^location\.origin\s*,\s*AGENT\s*$/);

    // AMENDED 2026-09-02. This used to require that opening EMPTIED `shelfStates` as well, on the
    // law that "a stale answer from a previous open must not go on being shown as this open's
    // truth". The law stands; the blanking was the wrong instrument for it. Emptying on open made
    // the band and every row's second line vanish and re-appear on EVERY open -- one of the three
    // stages Julian reported from the live shelf as "three flashes and then everything is there".
    //
    // The law is now kept by SAYING SO: the last-known states survive the open and are dimmed
    // while the fetch is out (`shelfStateLoading`), so nothing is shown as current that is not.
    // The failure case is covered a layer down and asserted below: `fetchShelfState` refuses with
    // EMPTY states AND a reason, and the settle assigns the pair together -- so a failure clears
    // the stale copy at the moment it reports the failure.
    expect(open, "opening must clear the previous state error").toMatch(/shelfStateError = undefined;/);
    expect(open, "opening must NOT blank what it last knew").not.toMatch(/shelfStates = \[\];/);
    expect(open, "what is kept must be marked as being re-read").toMatch(/shelfStateLoading = true;/);
  });

  test("the late-answer guard applies to the state fetch, same as the arrangement fetch", () => {
    const settle = /void fetchShelfState\([\s\S]*?\n {2}\}\);/.exec(main)?.[0] ?? "";
    expect(settle, "the fetchShelfState continuation must be findable in main.ts").not.toBe("");

    // A fetch that resolves after the reader has navigated on must not paint stale state over
    // the current view -- `read !== documentsRead` is the only mechanism this file uses for that,
    // and it is load-bearing here exactly as it is for `fetchArrangement`.
    expect(settle, "a late answer must check it is still the open it was asked for")
      .toMatch(/if \(read !== documentsRead\) return;/);
  });

  test("the state's refusal is carried into the pane, not into the console", () => {
    const settle = /void fetchShelfState\([\s\S]*?\n {2}\}\);/.exec(main)?.[0] ?? "";
    expect(settle, "the fetchShelfState continuation must be findable in main.ts").not.toBe("");

    // The defect this whole task exists to prevent, restated: a caught refusal that never
    // reaches the reader is indistinguishable from "nothing is owed", which is the one state
    // this feature exists to keep separate.
    expect(settle, "a refusal the reader cannot see is a refusal that did not happen")
      .not.toMatch(/console\.warn/);
    expect(settle).toMatch(/shelfStateError = answer\.error/);
    expect(settle).toMatch(/shelfStates = answer\.states/);

    // And it must actually reach the pane's props, both of them.
    expect(main).toMatch(/states: shelfStates/);
    expect(main).toMatch(/stateError: shelfStateError/);

    // WIRED BUT INERT is exactly the failure this task exists to close: the state variables can
    // update in memory while the screen never repaints them, and nothing above this line would
    // notice -- `shelfStateError`/`shelfStates` getting set is not the same claim as the reader
    // SEEING it. The band and lines would then only ever appear because some unrelated event
    // happened to call `paintDocuments()` later (the arrangement fetch settling, or a close and
    // reopen), which is not wiring, it is luck.
    expect(settle, "the settle body must repaint, or the answer never reaches the screen")
      .toMatch(/paintDocuments\(\);/);
  });

  test("the state fetch is independent of the arrangement fetch, not chained after it", () => {
    // Phase two must never hold phase three back (or vice versa): both start in the same tick
    // `openDocuments` runs, and neither `.then` is nested inside the other's.
    const open = /const openDocuments = \(\): void => \{[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
    expect(open, "openDocuments must be findable in main.ts").not.toBe("");
    const arrangementAt = open.indexOf("void fetchArrangement(");
    const stateAt = open.indexOf("void fetchShelfState(");
    expect(arrangementAt, "fetchArrangement must be called in openDocuments").toBeGreaterThan(-1);
    expect(stateAt, "fetchShelfState must be called in openDocuments").toBeGreaterThan(-1);

    // Neither call sits inside the other's `.then` body: the arrangement's continuation must not
    // contain "fetchShelfState".
    const arrangementSettle = /void fetchArrangement\([\s\S]*?\n {2}\}\);/.exec(open)?.[0] ?? "";
    expect(arrangementSettle, "the arrangement continuation must be findable").not.toBe("");
    expect(arrangementSettle, "the state fetch must not be nested inside the arrangement's .then")
      .not.toMatch(/fetchShelfState/);

    // THE STATE CALL IS A SIBLING STATEMENT, TEXTUALLY AFTER THE ARRANGEMENT'S CLOSING `});` --
    // not merely "somewhere later in the string", which `stateAt > arrangementAt` alone would
    // accept even from a position still inside the arrangement's own continuation body. Requiring
    // it to start at or after `arrangementSettle`'s own end is what actually rules that out.
    const arrangementEndsAt = open.indexOf(arrangementSettle) + arrangementSettle.length;
    expect(stateAt, "fetchShelfState must appear after the arrangement continuation's closing `});`")
      .toBeGreaterThanOrEqual(arrangementEndsAt);

    // ...AND AT THE SAME NESTING DEPTH, which position alone cannot tell apart from "later, but
    // one level deeper inside some other callback that itself starts after the arrangement's
    // `});`". Indentation is what stripped source has to say about nesting: both calls are direct
    // statements of `openDocuments`'s own body, so both start their line at the same indent.
    const indentBefore = (at: number): string => {
      const lineStart = open.lastIndexOf("\n", at - 1) + 1;
      return open.slice(lineStart, at);
    };
    expect(indentBefore(stateAt), "the state fetch must sit at the same nesting depth as the arrangement's, not a deeper one")
      .toBe(indentBefore(arrangementAt));
  });
});
