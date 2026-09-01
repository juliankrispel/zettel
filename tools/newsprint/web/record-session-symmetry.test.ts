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
// **is there a module-scope binding that `openRecord` or `connect()` writes and `closeRecord`
// never mentions?**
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
 * in this file -- so `openRecord`'s range deliberately includes the whole of `mountEditor`, which
 * is nested inside it and is where four of the acquisitions actually happen.
 */
const bodyOf = (code: string, declaration: string): string => {
  const start = code.indexOf(declaration);
  if (start === -1) return "";
  const end = code.indexOf("\n};", start);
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
    "deliberately NOT nulled. Its own `editorReady: () => editor !== null` IS the release, and " +
    "it is documented as such -- `installImageIngest`'s `onInsert` dereferences `writer!`, so " +
    "nulling it would turn a clean `MintRefusedError` refusal into a TypeError on an upload that " +
    "resolves after a navigation. `mountEditor` rebuilds it on every mount.",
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
  const connectBody = bodyOf(code, "const connect = (): void => {");
  const acquiring = openBody + connectBody;
  const close = bodyOf(code, "const closeRecord = (): void => {");
  expect(openBody, "openRecord must be findable in main.ts").not.toBe("");
  expect(connectBody, "connect must be findable in main.ts").not.toBe("");
  expect(close, "closeRecord must be findable in main.ts").not.toBe("");
  for (const known of ["eventSource", "remoteSelections", "rosterSeats", "workingClaims"]) {
    expect(connectBody, `${known} is written by connect(), which this gate must be reading`)
      .toContain(`${known} =`);
  }
  // A fixture floor on the ranges themselves. A regex that silently matched a few characters
  // would find no acquisitions and pass forever -- the shape of decorative gate this repo has
  // been bitten by before.
  expect(openBody.length, "openRecord's range must be the whole function, mountEditor included")
    .toBeGreaterThan(3000);
  expect(openBody, "openRecord's range must include mountEditor").toContain("const mountEditor");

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
    "openRecord or connect writes these and closeRecord never mentions them. Release them in " +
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
