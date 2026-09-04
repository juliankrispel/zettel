// tools/newsprint/web/shelf-state-wiring.test.ts
//
// THE WIRING, WHERE THE FEATURE IS ACTUALLY TURNED ON.
//
// `shelf-state.ts` (the kernel), the `/.shelf/state` route, and `documents-pane.tsx`'s render of
// `states`/`stateError` are all built and tested in isolation -- and none of that proves anything
// calls `fetchShelfState`. Before this gate `main.ts` had zero references to shelf state: the
// shelf would render with no band and no dots, forever, with the whole suite green.
//
// `main.ts` cannot be imported by a test -- fetch/EventSource/location.search all run at its
// module top level -- so, same as `changes-wiring.test.ts` and `shelf-open-does-not-blank.test.ts`,
// the wiring is gated by reading the source.
//
// AMENDED 2026-09-02. The state used to be fetched from `openDocuments` with a continuation of
// its own; it is now one of the three reads `readShelf` starts together and awaits together
// (spec 2026-09-02 §3). The claims below are the same claims, made against the read.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

// Comments stripped, same helper (and same reason) as `changes-wiring.test.ts`'s `codeOf`: a
// gate built from raw source cannot tell a live call from a commented-out one.
const codeOf = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const main = codeOf(readFileSync(resolve(process.cwd(), "tools/newsprint/web/main.ts"), "utf8"));
const open = /const openDocuments = \(find = false\): void => \{[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
const read = /const readShelf = async \(read: number\)[\s\S]*?\n\};/.exec(main)?.[0] ?? "";

describe("main.ts's shelf-state wiring", () => {
  test("opening the shelf reads its state", () => {
    expect(open, "openDocuments must be findable in main.ts").not.toBe("");
    expect(open, "the open must hand off to readShelf").toMatch(/readShelf\(/);
    expect(read, "readShelf must be findable in main.ts").not.toBe("");
    expect(read, "fetchShelfState must be called from readShelf").toMatch(/fetchShelfState\(/);

    // THE VIEWER IS THE READER'S OWN SEAT, reused rather than re-parsed. `AGENT` is the module's
    // one validated `?as=` value (the page already refuses to boot without it); a second parse
    // here would be a second place to disagree with the first, and a fabricated fallback seat
    // would answer "what is owed" for nobody in particular.
    const call = /fetchShelfState\(([^)]*)\)/.exec(read)?.[1] ?? "";
    expect(call, "the fetch must be handed this page's own validated seat").toMatch(/\bAGENT\b/);
    expect(call, "no query string may be re-parsed for the seat").not.toMatch(/params\.get\(/);

    // POSITION, NOT JUST PRESENCE. `fetchShelfState(origin, viewer)` -- both parameters are
    // typed `string`, so `tsc` cannot catch a swap, and a regex that only checks `AGENT` appears
    // somewhere in the call passes just as well on `fetchShelfState(AGENT, location.origin)`,
    // which mints a URL out of the seat and hands the server a viewer named after this origin.
    expect(call, "location.origin must be the first argument, AGENT the second")
      .toMatch(/^location\.origin\s*,\s*AGENT\s*$/);

    // The law 0.66.2 installed still holds: opening clears the previous sentence and does NOT
    // blank what it last knew; the read replaces it wholesale.
    expect(open, "opening must clear the previous state error").toMatch(/shelfStateError = undefined;/);
    expect(open, "opening must NOT blank what it last knew").not.toMatch(/shelfStates = \[\];/);
    expect(open, "what is kept must be marked as being re-read").toMatch(/shelfLoading = true;/);
  });

  test("the late-answer guard applies to the combined read", () => {
    // A read that resolves after the reader has navigated on must not paint stale state over
    // the current view -- `read !== documentsRead` is the only mechanism this file uses for that.
    expect(read, "a late answer must check it is still the read it was asked for")
      .toMatch(/if \(read !== documentsRead\) return;/);
    // ...and it checks AFTER the await (before it, every answer is on time).
    expect(read.indexOf("if (read !== documentsRead) return;"))
      .toBeGreaterThan(read.indexOf("await Promise.all("));
  });

  test("the state's refusal is carried into the pane, not into the console", () => {
    // The defect this whole task exists to prevent, restated: a caught refusal that never
    // reaches the reader is indistinguishable from "nothing is owed", which is the one state
    // this feature exists to keep separate.
    expect(read, "a refusal the reader cannot see is a refusal that did not happen")
      .not.toMatch(/console\.warn/);
    expect(read).toMatch(/shelfStateError = state\.error/);
    expect(read).toMatch(/shelfStates = state\.states/);

    // And it must actually reach the pane's props, both of them.
    expect(main).toMatch(/states: shelfStates/);
    expect(main).toMatch(/stateError: shelfStateError/);

    // WIRED BUT INERT is exactly the failure this task exists to close: the state variables can
    // update in memory while the screen never repaints them. The read paints.
    expect(read, "the read must repaint, or the answer never reaches the screen")
      .toMatch(/paintDocuments\(\);/);
  });

  test("the state read is started alongside the others, not chained after either", () => {
    // Independence AS REQUESTS: all three are started before the one await, so none waits on
    // another's departure. Their ARRIVAL is shared, by design (spec 2026-09-02 §3).
    const awaitAt = read.indexOf("await Promise.all(");
    expect(awaitAt).toBeGreaterThan(-1);
    expect(read.indexOf("fetchShelfState(")).toBeLessThan(awaitAt);
    expect(read.indexOf("fetchArrangement(")).toBeLessThan(awaitAt);
    expect(read.indexOf("fetchShelfIndex(")).toBeLessThan(awaitAt);
    expect(read, "no fetch is chained behind another with .then").not.toMatch(/\.then\(/);
  });
});
