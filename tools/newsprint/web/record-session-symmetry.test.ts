// tools/newsprint/web/record-session-symmetry.test.ts
//
// THE SYMMETRY GATE: `closeRecord` must release everything `openRecord` -- and the `connect()` it
// ends with -- acquires.
//
// `main.ts` now carries two lifetimes. `load()` builds the page -- the shell, the presenters,
// every listener on `#editor` and on `document` -- once, for as long as the tab is open.
// `openRecord(base)` builds one RECORD onto that furniture, and `closeRecord()` takes it back off
// again before the next one arrives. The whole slice rests on those two being inverses.
//
// `goToRecord` calls `closeRecord()` now -- this file was written a task earlier, when nothing
// did, and the argument it made then was that the gate had to exist BEFORE the caller. It still
// holds for the reason that outlives the caller: the failure modes here are the quiet kind -- a
// listener still armed on a destroyed mount, a buffered typing burst folded into the NEXT
// record's Store, a stale roster of peers who are in a record the reader has left, a handle that
// makes a gesture take a dead path instead of the fallback the code already has for it. Each of
// those stays green in every content assertion, because the DOM they produce is not wrong so much
// as it belongs to the wrong document. A behavioural test would have to know to look.
//
// So this reads `main.ts` itself, the way `single-subscribe.test.ts` and `changes-wiring.test.ts`
// already read this directory, and asks the one question no behavioural test can ask today:
// **is there a module-scope binding that `openRecord`, its bound mount adapter, or `connect()`
// writes and `closeRecord` never mentions?**
// A fourth acquisition, added by a later slice and forgotten, reds here on the day it lands
// rather than on the day someone navigates twice.
//
// The escape hatch is an ALLOWLIST WITH REASONS, not a switch. A binding may go unreleased, but
// only by being named here with why -- and the gate reds just as hard on a stale excuse (a name
// that is no longer acquired, or that IS released now) as on a missing one, so the list cannot
// quietly outlive the thing it excuses.
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const read = (f: string) => readFileSync(resolve(process.cwd(), "tools/newsprint/web", f), "utf8");

// Same strip as changes-wiring.test.ts's: prose is not reachable, and every one of these bindings
// is discussed by name in the comments around it -- on purpose.
const codeOf = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/**
 * A top-level function's body, by its exact declaration.
 *
 * Terminated on `\n};` at COLUMN ZERO, which is the only place a top-level arrow function closes
 * in this file. The importable `mountEditor` is module-scoped; its call and the record-owned
 * objects built from the returned editor remain inside `openRecord`.
 */
const bodyOf = (code: string, declaration: string): string => {
  const start = code.indexOf(declaration);
  if (start === -1) return "";
  const end = code.indexOf("\n};", start);
  return end === -1 ? "" : code.slice(start, end);
};

const initializerOf = (code: string, declaration: string): string => {
  const start = code.indexOf(declaration);
  if (start === -1) return "";
  const end = code.indexOf("\n});", start);
  return end === -1 ? "" : code.slice(start, end);
};

/**
 * Bindings that `openRecord` writes and `closeRecord` deliberately does not take back, each with
 * the reason it is safe. Adding a name here is a claim someone has to defend at review; the test
 * below reds if the claim stops being true in either direction.
 */
const UNRELEASED: Readonly<Record<string, string>> = {
  recordBase:
    "the ADDRESS of the record on screen, which is replaced by the next `openRecord` rather than " +
    "released. Nulling it would leave the page unable to say which record it was showing in the " +
    "window between two -- and the boot-failure notice and `flushForPageExit` both read it.",
  attentionRecord:
    "the NAME of the same record, assigned on the line below `recordBase` and out of the same " +
    "string. It is replaced, never released, for exactly the reason `recordBase` is: a null " +
    "record name is not a page between records, it is a page that cannot name what it is showing.",
  shelf:
    "the server-wide roster from `GET /` -- the same answer for every record on this shelf, so " +
    "there is nothing record-specific in it to release. `openRecord` refreshes it.",
  tableOfContents:
    "replaced wholesale by the next `openRecord`. It installs no listener on `#editor` and " +
    "inserts no node outside the `#contents` host it renders into, so a dropped one leaves " +
    "nothing armed (table-of-contents.ts).",
  figureCaptionDoors:
    "same: a `refresh()` closure that walks `#editor` on demand. It owns no listener of its own " +
    "on the host and no node outside the figures it decorates (figure-caption.ts).",
  writer:
    "REPLACED by `mountEditor` on every mount, not released -- and the reason nulling it buys " +
    "nothing is now a guard rather than an argument. The excuse here used to be `editorReady: " +
    "() => editor !== null`, said to turn a late upload into a clean `MintRefusedError`. It does " +
    "not: once a navigation has COMPLETED that predicate is true again for the NEXT record's " +
    "editor, so there was no refusal at all and `installImageIngest`'s `onInsert` minted an " +
    "image transaction in record B carrying an asset uploaded into record A. `onInsert` now " +
    "compares the stamp its gesture was accepted under against `recordGeneration` and throws " +
    "before it dereferences `writer!`; every other reader in this file is a synchronous gesture " +
    "under a live mount and goes through `writer?.`.",
  lastPaneHandle:
    "write-only. Assigned in the mount's `onOpen` and read by nothing in this surface (grep the " +
    "directory: one declaration, one assignment, no reader), so a stale value is unobservable.",
};

test("closeRecord releases everything openRecord acquires", () => {
  const code = codeOf(read("main.ts"));

  // TWO ACQUIRING FUNCTIONS, NOT ONE. `connect()` is where the live stream's frames are folded
  // into the roster, the working claims and the remote carets -- state as record-specific as the
  // Store, and the reason `closeRecord`'s comment used to be able to claim "the live stream" was
  // enforced when nothing was reading this function at all. It is a SIBLING of `openRecord`
  // (called from its last line), so its body has to be added rather than falling inside the
  // range. Functions those two merely call are still not followed; `closeRecord`'s own doc
  // comment names what that leaves out.
  const openBody = bodyOf(code, "const openRecord = async (base: string): Promise<void> => {");
  const mountBinding = initializerOf(code, "const mountEditor = createEditorMount({");
  const connectBody = bodyOf(code, "const connect = (): void => {");
  const acquiring = openBody + mountBinding + connectBody;
  const close = bodyOf(code, "const closeRecord = (): void => {");
  expect(openBody, "openRecord must be findable in main.ts").not.toBe("");
  expect(mountBinding, "the bound mount adapter must be findable in main.ts").not.toBe("");
  expect(connectBody, "connect must be findable in main.ts").not.toBe("");
  expect(close, "closeRecord must be findable in main.ts").not.toBe("");
  for (const known of ["eventSource", "remoteSelections", "rosterSeats", "workingClaims"]) {
    expect(connectBody, `${known} is written by connect(), which this gate must be reading`)
      .toContain(`${known} =`);
  }
  // A fixture floor on the ranges themselves. A regex that silently matched a few characters
  // would find no acquisitions and pass forever -- the shape of decorative gate this repo has
  // been bitten by before.
  expect(openBody.length, "openRecord's range must be the whole function")
    .toBeGreaterThan(3000);
  expect(openBody, "openRecord must mount through the shared adapter")
    .toContain('editor = mountEditor(client.doc, $("editor"), {');
  for (const callback of ["onCommit", "onPassageArrival", "onRefusal"]) {
    expect(openBody, `the mount call must supply ${callback}`).toContain(`${callback}:`);
  }

  // Module-scope mutable bindings: the only things that can survive a record.
  const moduleLets = new Set([...code.matchAll(/^let (\w+)/gm)].map((m) => m[1]!));
  expect(moduleLets.size, "a positive control: main.ts really does declare module-scope `let`s")
    .toBeGreaterThan(20);

  const named = (source: string, re: RegExp): Set<string> =>
    new Set([...source.matchAll(re)].map((m) => m[1]!).filter((n) => moduleLets.has(n)));

  // ACQUIRED = written. Assignment covers the objects (`client`, `editor`, `writer`, the detach
  // handles); the mutator arm covers the collections that are filled rather than replaced, which
  // is how `seatsInRecord` is loaded and would otherwise read as untouched.
  const acquired = new Set([
    ...named(acquiring, /(?:^|[\s{;(])(\w+) (?:=|\+=|\?\?=) /g),
    ...named(acquiring, /(?:^|[\s{;(])(\w+)\.(?:add|set|delete|clear|push)\(/g),
  ]);
  // Positive control: if this ever comes back empty or tiny, the extraction broke, not the code.
  expect(acquired.size, "openRecord and connect must be seen to acquire the record's own state")
    .toBeGreaterThan(10);
  for (const known of ["client", "editor", "attentionReadLedger", "seatsInRecord", "recordAlloc"]) {
    expect([...acquired], `${known} is an acquisition this gate must be able to see`).toContain(known);
  }

  const releases = (name: string): boolean => new RegExp(`\\b${name}\\b`).test(close);

  const unaccounted = [...acquired].filter((n) => !releases(n) && !(n in UNRELEASED)).sort();
  expect(
    unaccounted,
    "openRecord, its mount adapter, or connect writes these and closeRecord never mentions them. Release them in " +
    "closeRecord, or add each to UNRELEASED above with the reason it is safe to leave.",
  ).toEqual([]);

  // The excuses cannot outlive what they excuse, in either direction.
  for (const name of Object.keys(UNRELEASED)) {
    expect([...acquired], `UNRELEASED names ${name}, but openRecord no longer acquires it`)
      .toContain(name);
    expect(
      releases(name),
      `UNRELEASED names ${name}, but closeRecord releases it now -- delete the excuse`,
    ).toBe(false);
    expect(UNRELEASED[name]!.length, `${name}'s reason must actually say something`)
      .toBeGreaterThan(40);
  }
});

// The two hazards that are about ORDER rather than presence, and that the symmetry check above
// cannot see: a release is only a release if it happens while the thing it needs is still there.
test("closeRecord drains the commit scheduler, and does it before it drops the client", () => {
  const code = codeOf(read("main.ts"));
  const close = bodyOf(code, "const closeRecord = (): void => {");

  // The buffered typing burst must leave through the scheduler, not be abandoned to its idle
  // timer -- which would otherwise fire after the swap and fold record A's ops into record B.
  expect(close, "closeRecord must drain the commit scheduler").toMatch(/scheduler\.(setComposing|flush)\(/);

  // And it must do so while `client` is still assigned: the flush lands through
  // `client.commitLocal`, so a drain after `client = null` is a TypeError in a bare timer.
  const drain = close.search(/scheduler\.(setComposing|flush)\(/);
  const drop = close.search(/\bclient = null\b/);
  expect(drop, "closeRecord must be seen to null the client").toBeGreaterThan(-1);
  expect(drain, "the scheduler drain must come BEFORE the client is dropped").toBeLessThan(drop);
});

test("a late answer cannot paint under the record that replaced it", () => {
  const code = codeOf(read("main.ts"));
  const open = bodyOf(code, "const openRecord = async (base: string): Promise<void> => {");
  const close = bodyOf(code, "const closeRecord = (): void => {");

  // The generation is bumped on every close, captured once per open, and checked by the one
  // response in `openRecord` that outlives its record with no handle to release.
  expect(close, "closeRecord must bump the record generation").toMatch(/recordGeneration \+= 1/);
  expect(open, "openRecord must capture the generation it was opened under")
    .toMatch(/const generation = recordGeneration;/);
  expect(open, "the backlinks response must decline to paint for a record that has been replaced")
    .toMatch(/if \(generation !== recordGeneration\) return;/);
});

// ---- what the symmetry sweep above is blind to -----------------------------
//
// That gate reads module-scope `let`s, because a `let` is the only thing it can enumerate. Two of
// this slice's fixes are invisible to it by construction -- one lives on a `const`, the other is
// control flow rather than a binding at all -- so deleting either leaves the whole suite green.
// These are the gates for exactly those two.

test("closeRecord empties the arrival feed, which the symmetry sweep cannot enumerate", () => {
  const code = codeOf(read("main.ts"));
  const close = bodyOf(code, "const closeRecord = (): void => {");
  expect(close, "closeRecord must be findable in main.ts").not.toBe("");

  // `arrivals` is a `const` (`const arrivals = createArrivalLog()`), so the sweep above filters it
  // out with everything else that is not a module `let`. It is also the per-record collection with
  // the worst failure: it dedupes by FILE NAME, and file names collide across records
  // (`julian.1.json` is in nearly all of them), so a feed carried over refuses the next record's
  // own arrivals AND paints the previous record's seat, time and thread over the survivors.
  expect(close, "the arrival feed belongs to the record that was reading it")
    .toMatch(/\barrivals\.clear\(\)/);
  expect(close, "and so does the queue of threads it has not been able to place yet")
    .toMatch(/\bpendingAttentionThreads\.clear\(\)/);
});

test("a swap that throws says so on screen, and cannot become an unhandled rejection", () => {
  const code = codeOf(read("main.ts"));
  const go = bodyOf(code, "const goToRecord = async (name: string): Promise<void> => {");
  expect(go, "goToRecord must be findable in main.ts").not.toBe("");

  // BOTH of the navigator's call paths discard this promise (`void options.go(name)`), and this
  // page installs no `unhandledrejection` handler -- so an unguarded throw here leaves a reader
  // with no editor, no stream and nothing on screen to say why. A shelf row for a record deleted
  // elsewhere reaches this on a stale list, which is a state this page is designed to be in.
  expect(go, "the open must be guarded").toMatch(/try \{[\s\S]*?await openRecord\(base\);[\s\S]*?\} catch/);
  expect(go, "and the catch must SAY it, not swallow it")
    .toMatch(/\} catch \(\w+\) \{[\s\S]*?reportRecordLoadFailure\(/);
});

// THE RECOVERY, which is the half that was missing. `reportRecordLoadFailure` sets
// `data-writes="failing"` and an alarm reading "nothing typed here could be saved" -- true while
// it is true, and the worst thing this surface can say once it is not. Only `setHealthy` used to
// clear either, and it fires on a successful POST drain, so the natural next act after a failed
// swap -- clicking another, VALID, shelf row -- left a working mounted record under a
// not-connected banner with the editor dimmed until the reader's first successful write.
test("the swap that lands takes down the failed swap's notice", () => {
  const code = codeOf(read("main.ts"));
  const go = bodyOf(code, "const goToRecord = async (name: string): Promise<void> => {");
  expect(go, "goToRecord must be findable in main.ts").not.toBe("");

  // AFTER the identity check, with the other page-level facts: a swap that was overtaken is not
  // the swap on screen and has nothing to say about what the page is showing.
  const identity = go.search(/if \(attentionRecord !== name\) return;/);
  const cleared = go.search(/clearRecordLoadFailure\(\)/);
  expect(identity, "goToRecord must still check that this swap is the one on screen").toBeGreaterThan(-1);
  expect(cleared, "the swap that lands must clear the failed swap's notice").toBeGreaterThan(-1);
  expect(cleared, "and only once it knows it is the swap on screen").toBeGreaterThan(identity);

  // AND IT MUST NOT TAKE DOWN A BANNER IT DOES NOT OWN. `setFailing` writes the same `#alarm` and
  // the same dataset flag for a different failure -- edits the butler has not accepted -- which a
  // record loading successfully says nothing about. That one clears on the poster's own drain.
  const clearer = bodyOf(code, "const clearRecordLoadFailure = (): void => {");
  expect(clearer, "clearRecordLoadFailure must be findable in main.ts").not.toBe("");
  expect(clearer, "undelivered writes are a different failure with a different recovery")
    .toMatch(/if \(writesFailing\) return;/);
  expect(clearer, "and clearing means the dim comes off too, not just the words")
    .toMatch(/delete document\.body\.dataset\["writes"\];/);

  // THE ARMING LINE, which is the one line the rest of this gate cannot see. Everything above
  // watches the guard, the clear and the flag `clearRecordLoadFailure` DEFERS to -- but delete
  // `recordLoadFailed = true` from the reporter and `if (!recordLoadFailed) return;` returns
  // forever, the recovery becomes a no-op, and nothing anywhere reds. That is exactly the class
  // the two gates above this one were raised to close, landing on the fix this test is about.
  const reporter = bodyOf(code, "const reportRecordLoadFailure = (base: string, err: unknown): void => {");
  expect(reporter, "reportRecordLoadFailure must be findable in main.ts").not.toBe("");
  expect(reporter, "a failure nothing records is a failure nothing can recover from")
    .toMatch(/recordLoadFailed = true;/);

  // The two flags have to be maintained by the two functions that raise and lower the banner, or
  // the guard above is reading a value nobody writes.
  const failing = bodyOf(code, "const setFailing = (reason: string, pendingCount: number): void => {");
  const healthy = bodyOf(code, "const setHealthy = (): void => {");
  expect(failing, "setFailing must be findable").not.toBe("");
  expect(healthy, "setHealthy must be findable").not.toBe("");
  expect(failing, "setFailing raises the flag clearRecordLoadFailure defers to")
    .toMatch(/writesFailing = true;/);
  expect(healthy, "a successful drain lowers it").toMatch(/writesFailing = false;/);

  // AND THE MIRROR OF THE GUARD ABOVE, which is what stops the notice vanishing under a live
  // failure. `onHealthy` fires after ANY successful drain, not only after a recovery, and the
  // path is one this file already describes: `closeRecord` flushes the pending burst to the OLD
  // record's base, `openRecord` throws for a record deleted elsewhere, and that flush POST lands
  // anyway because the server is up. Without this line its `onHealthy` wipes the "not connected"
  // banner and un-dims the editor over a page with no editor, no client and no stream.
  expect(healthy, "a drain that got through says nothing about a record that would not load")
    .toMatch(/if \(recordLoadFailed\) \{/);
  expect(healthy, "and it must not lower a flag it is not the recovery for")
    .not.toMatch(/recordLoadFailed = false;/);

  // AND THE SURVIVING FAILURE KEEPS ITS OWN WORDS. `#alarm` holds ONE notice and both failures
  // write it, so when the poster's drain succeeds while the record-load failure is still true,
  // the element is still showing "N edits are not in the record" -- the wrong failure's wording,
  // over the right failure -- and nothing repaints it: the poster only repaints while it is
  // still failing. The early return has to put the surviving notice back.
  expect(healthy, "the early return must repaint the failure that is still true")
    .toMatch(/renderStatusNotice\(\$\("alarm"\), recordLoadNotice\);/);
  const reportedNotice = bodyOf(code, "const reportRecordLoadFailure = (base: string, err: unknown): void => {");
  expect(reportedNotice, "the notice must be remembered where it is raised")
    .toMatch(/recordLoadNotice = \{/);
  expect(clearer, "and forgotten where the failure it describes is cleared")
    .toMatch(/recordLoadNotice = null;/);

  // NEITHER SIDE MAY STRAND THE PAGE. Each lowers its OWN flag before consulting the other, so
  // whichever recovery arrives second finds the other flag down and clears the banner. Reverse
  // either order and two live failures recovering in the wrong sequence leave the notice up for
  // good.
  expect(healthy.search(/writesFailing = false;/), "setHealthy lowers its own flag first")
    .toBeLessThan(healthy.search(/if \(recordLoadFailed\) \{/));
  expect(clearer.search(/recordLoadFailed = false;/), "and clearRecordLoadFailure lowers its own first")
    .toBeLessThan(clearer.search(/if \(writesFailing\) return;/));
});

// ---- the wiring `main.ts` alone can do, and no behavioural test can reach ---
//
// Every other `main.ts` wiring on this branch got a gate of this shape. These two did not, and
// both are single lines whose deletion leaves the entire suite green.

test("the Back control is wired to the history stack at both ends", () => {
  const code = codeOf(read("main.ts"));
  const load = bodyOf(code, "const load = async (): Promise<void> => {");
  expect(load, "load must be findable in main.ts").not.toBe("");
  expect(load.length, "load's range must be the whole function").toBeGreaterThan(3000);

  // THE ONLY BACK A CHROME-LESS WINDOW HAS. `zettel edit` opens a window with no address bar and
  // no browser Back, so this control is the whole of "return to where you came from" -- and both
  // of its halves are one line in this file. `navigator.test.ts` proves `canGoBack` answers
  // correctly and `three-panes.test.ts` proves `#go-back` sits in the masthead and honours
  // `hidden`; neither can see the wire between them, because neither can import `main.ts`.
  expect(load, "the control must be taken from the page").toMatch(/const backButton = \$\("go-back"\);/);
  // `history.back()` rather than a name this page remembers: the stack already knows.
  expect(load, "clicking it must move the browser's stack")
    .toMatch(/backButton\.addEventListener\("click", \(\) => \{ history\.back\(\); \}\);/);
  // AND THE PAINT MUST BE THE NAVIGATOR'S `historyMoved`, not a hook off the swap: the traversal
  // that lands on the record already mounted swaps nothing and still moves the stack by one.
  expect(load, "the navigator must be handed a historyMoved that paints the control")
    .toMatch(/historyMoved: \(\) => \{ backButton\.hidden = !nav\.canGoBack\(\); \},/);
});

test("the navigator's hashchange guard is wired to the passage coordinator", () => {
  const code = codeOf(read("main.ts"));
  const load = bodyOf(code, "const load = async (): Promise<void> => {");
  expect(load, "load must be findable in main.ts").not.toBe("");

  // BOTH ENDS ARE GATED AND THE WIRE BETWEEN THEM WAS NOT. `navigator.test.ts` proves a taken
  // popstate arms the guard; `passage-hash.test.ts` proves an armed guard swallows exactly one
  // matching `hashchange`. Delete this one line and each of those stays green while a traversal
  // across a fragment is acted on TWICE in the running page -- which is the failure ruling R4
  // exists because of, so it is a seam that has already bitten once.
  expect(load, "the navigator must arm the coordinator this page actually installed")
    .toMatch(/suppressNextHashChange: \(handle\) => \{ passageHash\?\.suppressNextHashChange\(handle\); \},/);
});

// ---- "a late answer knows", applied to every path that outlives a record ----
//
// `recordGeneration` is this slice's own idea and it was applied to ONE of the paths that need
// it. These are the rest. Each is a `void`-discarded promise or a deferred callback registered
// under record A that can complete under record B, and each folds A's data into B's state --
// silently, and in two of the four cases DURABLY.

test("every answer that can arrive after its record has left checks the generation", () => {
  const code = codeOf(read("main.ts"));

  // A positive control on the mechanism itself before anything is asserted about its users.
  expect(code, "the generation must be bumped somewhere").toMatch(/recordGeneration \+= 1/);

  // 1. THE STREAM'S OWN REFRESH. A peer writes, the `txn` frame calls `refresh()`, the reader
  // clicks a shelf row before `/txns` answers. TypeScript's narrowing from the guard on line one
  // survives the await, so `client.files()` type-checks clean against a `client` that
  // `closeRecord` has nulled -- and if the swap COMPLETED, A's transactions are integrated into
  // B's Store, advancing B's allocator with A's ids.
  const refresh = bodyOf(code, "const refresh = async (): Promise<void> => {");
  expect(refresh, "refresh must be findable in main.ts").not.toBe("");
  expect(refresh, "refresh must capture the generation it was called under")
    .toMatch(/const generation = recordGeneration;/);
  expect(refresh, "and decline once the answer comes back")
    .toMatch(/if \(generation !== recordGeneration\) return;/);
  // The check has to come BEFORE the first dereference, which is what makes it a guard rather
  // than a decoration after the damage.
  expect(refresh.search(/if \(generation !== recordGeneration\) return;/), "before the Store is touched")
    .toBeLessThan(refresh.search(/client\.integrate\(/));
  // And the narrowing is re-asserted, because it is a lie across the await.
  const guards = [...refresh.matchAll(/if \(!client \|\| !editor \|\| !peerBoundary\) return;/g)];
  expect(guards.length, "the three bindings must be checked again after the suspension").toBe(2);

  // 2. THE ARRIVAL NOTED AFTER THAT REFRESH. Both stream listeners are
  // `void refresh().then(() => noteArrival(...))`, so the note runs a turn later still -- and it
  // writes `arrivals` (deduped by FILE NAME, which collides across records) and, through
  // `markOwnArrivalRead`, the next record's DURABLE read ledger.
  const connect = bodyOf(code, "const connect = (): void => {");
  expect(connect, "connect must be findable in main.ts").not.toBe("");
  expect(connect, "connect must capture the generation its stream belongs to")
    .toMatch(/const generation = recordGeneration;/);
  const note = connect.slice(connect.indexOf('const noteArrival = (raw: string, kind: "txn" | "mention"): void => {'));
  expect(note, "noteArrival must be findable inside connect").not.toBe("");
  expect(note.slice(0, 200), "and it must decline before it reads the frame")
    .toMatch(/if \(generation !== recordGeneration\) return;/);

  // 3. THE VISIBILITY DWELL. `visibleReadTracker` is page-lifetime and cannot be stopped from
  // `closeRecord`; a dwell armed under A completes ~900ms later and calls `markAttentionRead`,
  // which -- once B's ledger is published -- writes A's file names into B's DURABLE ledger and
  // permanently marks changes read that the reader never saw.
  expect(code, "each armed dwell must be stamped with the record that armed it")
    .toMatch(/dwellGenerations\.set\(dwellKey\(files\), recordGeneration\);/);
  expect(code, "and the acknowledgement it produces must be refused under any other record")
    .toMatch(/if \(armed !== recordGeneration\) return;/);
  const close = bodyOf(code, "const closeRecord = (): void => {");
  expect(close, "closeRecord must empty the stamps it cannot stop").toMatch(/dwellGenerations\.clear\(\);/);

  // 4. THE IMAGE UPLOAD. `writer` is deliberately never nulled and `editorReady: () => editor
  // !== null` is true again once a navigation has COMPLETED -- for the NEXT record's editor --
  // so nothing refused, and `writer!.image(...)` minted a transaction in record B carrying an
  // asset uploaded into record A.
  const load = bodyOf(code, "const load = async (): Promise<void> => {");
  expect(load, "the ingest must stamp the record each gesture was made in")
    .toMatch(/gesture: \(\) => recordGeneration,/);
  expect(load, "and the insert must refuse a gesture whose record has left")
    .toMatch(/if \(gesture !== recordGeneration\) \{/);
  const insert = load.slice(load.indexOf("onInsert: (image, alt, afterBlock, gesture) => {"));
  expect(insert, "onInsert must be findable").not.toBe("");
  expect(insert.search(/if \(gesture !== recordGeneration\)/), "the refusal comes before the mint")
    .toBeLessThan(insert.search(/writer!\.image\(/));
});

test("closeRecord takes the pane's per-record frames down with the record", () => {
  const code = codeOf(read("main.ts"));
  const close = bodyOf(code, "const closeRecord = (): void => {");
  expect(close, "closeRecord must be findable in main.ts").not.toBe("");

  // INVISIBLE TO THE SYMMETRY SWEEP, and the sweep's own comment names the class: `paneStack` and
  // `activeHandle` are written by CALLEES (`setPaneStack`, `showThread`), never by `openRecord`
  // itself, so no `let` sweep over that function's body can see them acquired. Left alone, the
  // dock stays open on a `{ kind: "thread", handle }` from the record just closed -- and a handle
  // is `offset.agent-b64`, which resolves against any record and looks right.
  expect(close, "the stack must be moved back to its root through the one door")
    .toMatch(/setPaneStack\(showingRoot === null \? closeStack\(\) : showRoot\(paneStack, showingRoot\)\);/);
  expect(close, "and the thread identity one layer down goes with it")
    .toMatch(/activeHandle = null;/);
  expect(close, "including the reply target, which would follow the swap into the next record")
    .toMatch(/replyTarget = null;/);
});

test("a boot whose record will not open still finishes building the page", () => {
  const code = codeOf(read("main.ts"));
  const load = bodyOf(code, "const load = async (): Promise<void> => {");
  expect(load, "load must be findable in main.ts").not.toBe("");

  // `#shelf-link`'s listener is registered at MODULE scope and `openDocuments` runs its own
  // fetches, so a failed boot is not a dead page: the reader can open the shelf and click a row.
  // Everything after this await is page furniture -- the fold, the passage machinery, the
  // attribution painter, the surface registration, the image ingest, every listener on `#editor`
  // -- so an unguarded throw here means that click mounts an editable document onto a page with
  // none of it. Before this branch the click was `location.href = ...` and a reload repaired it.
  expect(load, "the boot open must be guarded, the way goToRecord's already is")
    .toMatch(/try \{\s*await openRecord\(recordBase\);\s*\} catch \(err\) \{/);
  expect(load, "and the failure must be said on screen, not swallowed")
    .toMatch(/reportRecordLoadFailure\(recordBase, err\);/);
  // AND THE TWO THINGS THAT MUST NOT HAPPEN ANYWAY. The boot line must keep saying the editor did
  // not start, and the front door must not be told to reopen a record that would not load.
  expect(load, "the booting line survives a failed boot").toMatch(/if \(recordOpened\) \$\("booting"\)\.hidden = true;/);
  expect(load, "and a record that would not load is not remembered as the one to reopen")
    .toMatch(/if \(recordOpened\) rememberLastRecord\(localStorage, attentionRecord\);/);

  // The other half: the swap that lands is what takes the boot line down.
  const go = bodyOf(code, "const goToRecord = async (name: string): Promise<void> => {");
  expect(go, "goToRecord must be findable in main.ts").not.toBe("");
  expect(go, "a record on screen means the editor started after all")
    .toMatch(/\$\("booting"\)\.hidden = true;/);
});
