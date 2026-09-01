# The Shelf Is A Record — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a person arrange records into named groups by writing an ordinary Zettel record, and show that arrangement in the shelf beside the two orderings that already exist.

**Architecture:** A shelf record (`<root>/shelf.zettel`) is read as a document: heading blocks open groups, `[[links]]` beneath them are members. A pure function in `tools/zettel-cli` walks the doc into groups; the butler resolves each member's name through the existing `outcomeFor` resolver and serves the result at its own endpoint; the pane gains a third view. Nothing is stored anywhere else, and no record format changes.

**Tech Stack:** TypeScript (strict), Preact for the pane, `node:test` + tsx for `tools/zettel-cli`, vitest for `tools/newsprint/web`, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-09-01-shelf-as-a-record-design.md` (which supersedes §2 and §5 of `2026-08-31-shelf-state-design.md`)

## Global Constraints

- **Nothing new is stored in a record.** No key in `base.json`, no sidecar, no `groups.json`. The shelf record is the only home for grouping. (Spec §3)
- **One resolver.** Member names resolve through `outcomeFor(shelf, name)` from `tools/zettel-cli/src/links.ts`. Do not add name-inspecting conditions anywhere else — that module's own doc comment forbids it.
- **Absence refuses; it never substitutes.** An unresolved member is rendered as unresolved. A member never disappears, and a missing shelf record is not an error. (Spec §6)
- **A view owns its ordering, at every depth.** Arrangement is ordered by the record; Activity by `byActivity`; Folder by root then path. No view mixes two. (Spec §5)
- **Depth is three.** `heading` / `heading-2` / `heading-3`, matching `HEADING_SELECTOR` in `table-of-contents.ts`.
- **Reading never writes.** No task in this plan may cause a transaction to be minted. `txns/` stays byte-identical across every read path.
- **Version and changelog:** the user-visible surface lands in Task 5; that commit bumps `tools/zettel-cli/package.json` and adds a `CHANGELOG.md` entry in the same commit (AGENTS.md).
- **Worktree:** all work happens in a feature worktree, never in the primary checkout on `main`.

---

### Task 1: Walk a document into groups

**Files:**
- Create: `tools/zettel-cli/src/arrangement.ts`
- Test: `tools/zettel-cli/test/arrangement.test.ts`

**Interfaces:**
- Consumes: `bodyReadings(doc): readonly BlockReading[]` and `BlockReading.{blockType, text}` from `../src/reading.ts`; `linksInBlock(block): readonly LinkOccurrence[]` and `LinkOccurrence.name` from `../src/links.ts`; `Doc` from `@zettel/model`.
- Produces: `ShelfGroup` (`{ title: string; level: 1 | 2 | 3; note: string; members: readonly string[] }`) and `groupsIn(doc: Doc): readonly ShelfGroup[]`. Task 2 consumes both.

**Why this is pure and resolution is not here.** `groupsIn` answers *what does this document say*, which needs no shelf. Resolving a name to a record needs the whole shelf and belongs where the shelf is known (Task 2). Keeping them apart is what stops a second resolver growing here.

- [ ] **Step 1: Write the failing test**

```ts
// tools/zettel-cli/test/arrangement.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { loadDoc } from "@zettel/collaboration";
import { groupsIn } from "../src/arrangement.ts";

/** A doc built from alternating markers and text, the shape every fixture here needs. */
const docOf = (blocks: readonly { readonly type: string; readonly text: string }[]) => {
  const nodes = blocks.flatMap((b, i) => [
    marker(pid("julian", i * 2), b.type),
    text(pid("julian", i * 2 + 1), b.text),
  ]);
  return loadDoc(serialize(doc(...nodes)), []);
};

test("a heading opens a group and the links beneath it are its members", () => {
  const d = docOf([
    { type: "heading", text: "Margins & threads" },
    { type: "paragraph", text: "· [[margin]] · [[question-cards]]" },
  ]);

  assert.deepEqual(groupsIn(d), [
    { title: "Margins & threads", level: 1, note: "", members: ["margin", "question-cards"] },
  ]);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/arrangement.test.ts`
Expected: FAIL — `Cannot find module '../src/arrangement.ts'`.

- [ ] **Step 3: Write the minimal implementation**

```ts
// tools/zettel-cli/src/arrangement.ts
//
// A SHELF RECORD READ AS WHAT IT IS: a document. Heading blocks open groups, `[[links]]` beneath
// them are members, and depth is the heading's own depth. Nothing here is invented for the shelf
// — the medium already carries a tree, and this is the walk that reads it.
//
// PURE, AND RESOLUTION IS NOT HERE. This answers *what does this document say*, which needs no
// shelf. Turning a member's NAME into a record needs the whole shelf and lives at the call site
// (see the butler's arrangement handler). Keeping the two apart is what stops a second resolver
// growing in this file — `links.ts` says the same thing about itself and means it.
import type { Doc } from "@zettel/model";
import { bodyReadings } from "./reading.ts";
import { linksInBlock } from "./links.ts";

/** One heading in a shelf record, with the members listed under it. */
export interface ShelfGroup {
  readonly title: string;
  /** 1, 2 or 3 — `heading`, `heading-2`, `heading-3`. Deeper is not representable. */
  readonly level: 1 | 2 | 3;
  /** Prose under the heading, saying why these belong together. `""` when there is none. */
  readonly note: string;
  /** Member names AS TYPED, in document order, deduplicated within this group. */
  readonly members: readonly string[];
}

const LEVELS: Readonly<Record<string, 1 | 2 | 3>> = {
  heading: 1,
  "heading-2": 2,
  "heading-3": 3,
};

export const groupsIn = (doc: Doc): readonly ShelfGroup[] => {
  const groups: { title: string; level: 1 | 2 | 3; note: string; members: string[] }[] = [];
  for (const block of bodyReadings(doc)) {
    const level = LEVELS[block.blockType];
    if (level !== undefined) {
      groups.push({ title: block.text.trim(), level, note: "", members: [] });
      continue;
    }
    const open = groups.at(-1);
    // A LINK ABOVE THE FIRST HEADING BELONGS TO NO GROUP, and is therefore not a member. It is
    // not dropped from the record — it is simply not an arrangement.
    if (open === undefined) continue;
    const names = linksInBlock(block).map((link) => link.name);
    if (names.length === 0) {
      // The first link-free paragraph after a heading is that group's note. Later ones are prose
      // the shelf does not show; a group says why once.
      if (open.note === "" && block.blockType === "paragraph") open.note = block.text.trim();
      continue;
    }
    for (const name of names) if (!open.members.includes(name)) open.members.push(name);
  }
  return groups.map((g) => ({ title: g.title, level: g.level, note: g.note, members: g.members }));
};
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd tools/zettel-cli && node --import tsx --test test/arrangement.test.ts`
Expected: PASS, 1/1.

- [ ] **Step 5: Add the rest of the walk's gates**

```ts
test("heading depth is the group's depth, and three is as deep as it goes", () => {
  const d = docOf([
    { type: "heading", text: "The shelf" },
    { type: "heading-2", text: "Anchors" },
    { type: "paragraph", text: "[[comment-anchor-resolution]]" },
    { type: "heading-3", text: "Deeper" },
    { type: "paragraph", text: "[[margin]]" },
  ]);
  assert.deepEqual(groupsIn(d).map((g) => [g.title, g.level]), [
    ["The shelf", 1], ["Anchors", 2], ["Deeper", 3],
  ]);
});

test("the first link-free paragraph under a heading is the group's note", () => {
  const d = docOf([
    { type: "heading", text: "Margins & threads" },
    { type: "paragraph", text: "Everything about the panel beside the text." },
    { type: "paragraph", text: "[[margin]]" },
    { type: "paragraph", text: "A second sentence the shelf does not show." },
  ]);
  const [group] = groupsIn(d);
  assert.equal(group!.note, "Everything about the panel beside the text.");
  assert.deepEqual(group!.members, ["margin"]);
});

test("a member named twice in one group is one member", () => {
  const d = docOf([
    { type: "heading", text: "Margins" },
    { type: "paragraph", text: "[[margin]] and again [[margin]]" },
  ]);
  assert.deepEqual(groupsIn(d)[0]!.members, ["margin"]);
});

// A RECORD CAN BE IN TWO GROUPS. This is the property that makes the arrangement a tree AND
// tags at once, so it is pinned rather than left to emerge.
test("a member in two groups appears in both", () => {
  const d = docOf([
    { type: "heading", text: "Margins" },
    { type: "paragraph", text: "[[margin]]" },
    { type: "heading", text: "Sync" },
    { type: "paragraph", text: "[[margin]]" },
  ]);
  assert.deepEqual(groupsIn(d).map((g) => g.members), [["margin"], ["margin"]]);
});

test("a link above the first heading is not a member of anything", () => {
  const d = docOf([
    { type: "paragraph", text: "[[margin]] — an orphan" },
    { type: "heading", text: "Margins" },
    { type: "paragraph", text: "[[question-cards]]" },
  ]);
  assert.deepEqual(groupsIn(d), [
    { title: "Margins", level: 1, note: "", members: ["question-cards"] },
  ]);
});

test("a document with no headings arranges nothing, and does not throw", () => {
  const d = docOf([{ type: "paragraph", text: "Just prose, with a [[margin]] in it." }]);
  assert.deepEqual(groupsIn(d), []);
});
```

- [ ] **Step 6: Run the whole file**

Run: `cd tools/zettel-cli && node --import tsx --test test/arrangement.test.ts`
Expected: PASS, 7/7.

- [ ] **Step 7: Prove one gate red by mutation**

Delete the `if (!open.members.includes(name))` guard so duplicates append twice.
Run the file again. Expected: FAIL on "a member named twice in one group is one member".
Restore the guard and confirm 7/7 again.

- [ ] **Step 8: Commit**

```bash
git add tools/zettel-cli/src/arrangement.ts tools/zettel-cli/test/arrangement.test.ts
git commit -m "feat(cli): read a shelf record's headings and links as groups"
```

---

### Task 2: Serve the arrangement

**Files:**
- Modify: `tools/butler/src/serve.ts` (add a route beside the `/` shelf handler)
- Test: `tools/zettel-cli/test/arrangement-served.test.ts`

**Interfaces:**
- Consumes: `groupsIn`, `ShelfGroup` (Task 1); `outcomeFor(shelf, name): LinkOutcome` and `LinkOutcome` from `../src/links.ts`; `shelfFor` from `../src/shelf.ts`; `readDir` from `../src/doc-io.ts`; `loadDoc` from `@zettel/collaboration`.
- Produces: `GET /.shelf/arrangement` returning `ArrangedGroup[]` as JSON, where

```ts
interface ArrangedMember {
  readonly name: string;
  readonly outcome: "resolved" | "ambiguous" | "dangling";
  /** The record's shelf name. Present only when `outcome === "resolved"`. */
  readonly record?: string;
  /** Every record answering to this name. Present only when `outcome === "ambiguous"`. */
  readonly candidates?: readonly string[];
}
interface ArrangedGroup {
  readonly title: string;
  readonly level: 1 | 2 | 3;
  readonly note: string;
  readonly root: string;
  readonly members: readonly ArrangedMember[];
}
```

Task 3 consumes this shape.

**Why its own endpoint and not `/`.** `/` is on the shelf's render path and must stay immediate (previous spec §6). The arrangement is one record per root — a handful of `loadDoc` calls, not 41 — so it needs no sweeper, but it does not belong in the response the pane blocks on.

- [ ] **Step 1: Write the failing test**

```ts
// tools/zettel-cli/test/arrangement-served.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { serveRoots } from "../../butler/src/serve.ts";

// REALPATH THE FIXTURE ROOT. mkdtemp says /var, the shelf says /private/var, and a comparison of
// the two fails on the shelf being right. Every server fixture in this package does this.
const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "zettel-arrangement-")));

const record = (name: string, blocks: readonly { type: string; text: string }[]): void => {
  const dir = join(ROOT, `${name}.zettel`);
  mkdirSync(join(dir, "txns"), { recursive: true });
  const nodes = blocks.flatMap((b, i) => [
    marker(pid("julian", i * 2), b.type),
    text(pid("julian", i * 2 + 1), b.text),
  ]);
  writeFileSync(join(dir, "base.json"), serialize(doc(...nodes)));
};

test("the arrangement is served, with each member resolved", async () => {
  record("margin", [{ type: "paragraph", text: "the margin" }]);
  record("shelf", [
    { type: "heading", text: "Margins" },
    { type: "paragraph", text: "Why these belong together." },
    { type: "paragraph", text: "[[margin]] and [[nowhere]]" },
  ]);

  const server = serveRoots(() => ({ kind: "ok", roots: [ROOT] }));
  const { port } = server.address() as AddressInfo;
  const got = await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  server.close();

  assert.deepEqual(got, [{
    title: "Margins",
    level: 1,
    note: "Why these belong together.",
    root: ROOT,
    members: [
      { name: "margin", outcome: "resolved", record: "margin" },
      { name: "nowhere", outcome: "dangling" },
    ],
  }]);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd tools/zettel-cli && node --import tsx --test test/arrangement-served.test.ts`
Expected: FAIL — the response is a 404 body, not JSON matching the shape.

- [ ] **Step 3: Write the minimal implementation**

In `tools/butler/src/serve.ts`, **inside the `serveRoots` closure, below `refreshed`** (it closes over `refreshed`, `cachedRoots` and `heldRoot`, all closure-local), add — `SHELF_RECORD` may sit at module scope:

```ts
/**
 * The arrangement, read from each root's own shelf record.
 *
 * ITS OWN ROUTE, NOT PART OF `/`. The shelf list is on the render path and must stay immediate;
 * this is a second phase the pane fills in. It is cheap by construction -- one record per root,
 * not one per record -- so unlike the thread-state sweep it needs no child process.
 *
 * A ROOT WITHOUT A SHELF RECORD CONTRIBUTES NOTHING, and that is not an error: it means nobody
 * has arranged anything there yet, and every record in it is unfiled.
 */
const SHELF_RECORD = "shelf.zettel";

const arrangementJson = (): string => {
  const shelf = refreshed();
  const out: unknown[] = [];
  // THE HELD ROOT IS A ROOT HERE TOO. `cachedRoots` is the `roots.json` list alone; `scan()` a few
  // lines up already unions it with `heldRoot` for exactly this reason, and an arrangement that
  // iterated `cachedRoots` only would leave every held record permanently unfiled with no way to
  // arrange it. Same union, same order.
  const arrangeable = heldRoot === null ? cachedRoots : [...cachedRoots, heldRoot];
  for (const root of arrangeable) {
    const dir = join(root, SHELF_RECORD);
    let groups: readonly ShelfGroup[];
    try {
      const { baseJson, txns } = readDir(dir);
      groups = groupsIn(loadDoc(baseJson, txns));
    } catch {
      continue; // no shelf record here, or it will not load — either way, no groups
    }
    for (const group of groups) {
      out.push({
        title: group.title,
        level: group.level,
        note: group.note,
        root,
        members: group.members.map((name) => {
          const outcome = outcomeFor(shelf, name);
          if (outcome.kind === "resolved") {
            return { name, outcome: "resolved", record: outcome.doc.name };
          }
          if (outcome.kind === "ambiguous") {
            return { name, outcome: "ambiguous", candidates: outcome.candidates.map((c) => c.name) };
          }
          return { name, outcome: "dangling" };
        }),
      });
    }
  }
  return JSON.stringify(out);
};
```

and route it before the record-path fallthrough:

```ts
if (req.method === "GET" && url.pathname === "/.shelf/arrangement") {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(arrangementJson());
  return;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `cd tools/zettel-cli && node --import tsx --test test/arrangement-served.test.ts`
Expected: PASS, 1/1.

- [ ] **Step 5: Add the refusal and absence gates**

```ts
test("an ambiguous member names every candidate rather than picking one", async () => {
  const nested = join(ROOT, "a");
  mkdirSync(nested, { recursive: true });
  // Two records answering to `twin`, which is what makes the name ambiguous.
  for (const dir of [join(ROOT, "twin.zettel"), join(nested, "twin.zettel")]) {
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"),
      serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "x"))));
  }
  record("shelf", [
    { type: "heading", text: "Twins" },
    { type: "paragraph", text: "[[twin]]" },
  ]);

  const server = serveRoots(() => ({ kind: "ok", roots: [ROOT] }));
  const { port } = server.address() as AddressInfo;
  const got = await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  server.close();

  const member = got[0].members[0];
  assert.equal(member.outcome, "ambiguous");
  assert.equal(member.candidates.length, 2);
  assert.equal(member.record, undefined, "an ambiguous member resolves to no single record");
});

// THE HELD ROOT IS ARRANGEABLE. Held records belong to no repository, so if the held directory
// were left out of the loop they could never be grouped at all -- they would sit in Unfiled
// forever with no way out, which is the opposite of what a shelf record is for.
test("a shelf record in the held root arranges held records", async () => {
  const held = realpathSync(mkdtempSync(join(tmpdir(), "zettel-arrangement-held-")));
  const heldRecord = (name: string, blocks: readonly { type: string; text: string }[]): void => {
    const dir = join(held, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    const nodes = blocks.flatMap((b, i) => [
      marker(pid("julian", i * 2), b.type),
      text(pid("julian", i * 2 + 1), b.text),
    ]);
    writeFileSync(join(dir, "base.json"), serialize(doc(...nodes)));
  };
  heldRecord("scratch", [{ type: "paragraph", text: "notes" }]);
  heldRecord("shelf", [
    { type: "heading", text: "Mine" },
    { type: "paragraph", text: "[[scratch]]" },
  ]);

  const server = serveRoots(() => ({ kind: "ok", roots: [ROOT] }), { heldRoot: held });
  const { port } = server.address() as AddressInfo;
  const got = await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  server.close();

  const mine = got.find((g: { title: string }) => g.title === "Mine");
  assert.ok(mine, "the held root's own shelf record must be read");
  assert.deepEqual(mine.members, [{ name: "scratch", outcome: "resolved", record: "scratch" }]);
});

// A MISSING SHELF RECORD IS NOT AN ERROR. It means nobody has arranged anything here.
test("a root with no shelf record serves an empty arrangement, not a failure", async () => {
  const bare = realpathSync(mkdtempSync(join(tmpdir(), "zettel-arrangement-bare-")));
  const server = serveRoots(() => ({ kind: "ok", roots: [bare] }));
  const { port } = server.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`);
  const got = await response.json();
  server.close();

  assert.equal(response.status, 200);
  assert.deepEqual(got, []);
});
```

- [ ] **Step 6: Prove reading never writes**

```ts
test("serving the arrangement mints no transaction", async () => {
  const dir = join(ROOT, "shelf.zettel", "txns");
  const before = readdirSync(dir).length;
  const server = serveRoots(() => ({ kind: "ok", roots: [ROOT] }));
  const { port } = server.address() as AddressInfo;
  await (await fetch(`http://127.0.0.1:${port}/.shelf/arrangement`)).json();
  server.close();
  assert.equal(readdirSync(dir).length, before, "reading the shelf record must not write to it");
});
```

Add `readdirSync` to the `node:fs` import at the top of the file.

Run: `cd tools/zettel-cli && node --import tsx --test test/arrangement-served.test.ts`
Expected: PASS, 5/5.

- [ ] **Step 7: Commit**

```bash
git add tools/butler/src/serve.ts tools/zettel-cli/test/arrangement-served.test.ts
git commit -m "feat(butler): serve each root's arrangement at /.shelf/arrangement"
```

---

### Task 3: Fetch the arrangement in the client

**Files:**
- Modify: `tools/newsprint/web/documents.ts`
- Test: `tools/newsprint/web/documents.test.ts`

**Interfaces:**
- Consumes: `GET /.shelf/arrangement` (Task 2); the existing `fetchDocuments(origin, doFetch)` pattern in the same file.
- Produces: `ArrangedMember`, `ArrangedGroup`, `UnreadableShelf`, and `fetchArrangement(origin: string, doFetch?: typeof fetch): Promise<{ groups: readonly ArrangedGroup[]; unreadable: readonly UnreadableShelf[]; error?: string }>`. Task 5 consumes all of them.

**The endpoint answers an envelope, not a bare array** (ruling R5 during Task 2): `{ groups, unreadable }`, where `unreadable` names each root whose `shelf.zettel` exists but would not load. A root that simply has no shelf record appears in neither list. Three states, kept apart all the way to the reader: *arranged*, *not arranged*, *arrangement broken*.

**Follow `fetchDocuments` exactly.** That function's header states the law this one inherits: *absence refuses; it never substitutes*. A failed fetch returns an empty list **and** a sentence, never an empty list alone.

- [ ] **Step 1: Write the failing test**

```ts
test("the arrangement is fetched, and a failure carries a sentence rather than an empty list", async () => {
  const groups = [{
    title: "Margins", level: 1, note: "", root: "/r",
    members: [{ name: "margin", outcome: "resolved", record: "margin" }],
  }];
  const unreadable = [{ root: "/broken", detail: "Unexpected end of JSON input" }];
  const ok = await fetchArrangement("http://x/", async () =>
    new Response(JSON.stringify({ groups, unreadable }), { status: 200 }));
  expect(ok.groups).toEqual(groups);
  // A ROOT WHOSE ARRANGEMENT WILL NOT LOAD SURVIVES THE FETCH. Dropping it here would put the
  // lie back one layer up: the pane would say "nothing arranged" about a root that IS arranged.
  expect(ok.unreadable).toEqual(unreadable);
  expect(ok.error).toBeUndefined();

  const bad = await fetchArrangement("http://x/", async () => { throw new Error("ECONNREFUSED"); });
  expect(bad.groups).toEqual([]);
  expect(bad.unreadable).toEqual([]);
  expect(bad.error, "an empty arrangement and a failed one are different answers")
    .toContain("ECONNREFUSED");
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/documents.test.ts`
Expected: FAIL — `fetchArrangement is not exported`.

- [ ] **Step 3: Write the minimal implementation**

```ts
/** One member of a group, with what its name turned out to mean on this shelf. */
export interface ArrangedMember {
  readonly name: string;
  readonly outcome: "resolved" | "ambiguous" | "dangling";
  readonly record?: string;
  readonly candidates?: readonly string[];
}

/** One heading in a shelf record, with its members already resolved by the server. */
export interface ArrangedGroup {
  readonly title: string;
  readonly level: 1 | 2 | 3;
  readonly note: string;
  readonly root: string;
  readonly members: readonly ArrangedMember[];
}

/** A root whose `shelf.zettel` exists and would not load. Its groups are absent and this says why. */
export interface UnreadableShelf {
  readonly root: string;
  readonly detail: string;
}

/**
 * The arrangement, or the reason there is none.
 *
 * SAME LAW AS `fetchDocuments`, and for the same reason: "nobody has arranged anything" and "I
 * could not ask" are different answers, and a caller must be able to tell them apart. Every
 * refusal below returns BOTH empty lists and a sentence.
 *
 * THREE STATES, NOT TWO, all the way to the reader. `groups` is what is arranged; `unreadable`
 * is what somebody arranged and the server could not read; a root in neither is a root nobody
 * has arranged. Folding the middle one into either of the others is the failure this whole
 * envelope exists to prevent -- it would tell a reader "nothing arranged here" about a root
 * whose arrangement is sitting on disk, broken, with nothing on screen to say so.
 */
export const fetchArrangement = async (
  origin: string,
  doFetch: typeof fetch = fetch,
): Promise<{ groups: readonly ArrangedGroup[]; unreadable: readonly UnreadableShelf[]; error?: string }> => {
  const refuse = (error: string) => ({ groups: [], unreadable: [], error });
  let url: string;
  try {
    url = new URL("/.shelf/arrangement", origin).toString();
  } catch {
    return refuse(`Cannot work out an arrangement URL from ${JSON.stringify(origin)}.`);
  }
  let response: Response;
  try {
    response = await doFetch(url);
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return refuse(`Could not reach ${url} for the arrangement (${detail}).`);
  }
  if (!response.ok) return refuse(`${url} answered ${response.status} for the arrangement.`);
  let body: unknown;
  try {
    body = await response.json();
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return refuse(`The arrangement from ${url} was not readable JSON (${detail}).`);
  }
  // THE SHAPE IS CHECKED, NOT ASSERTED -- `body as …` compiles for a string and iterates to zero
  // groups, which is how a server's complaint becomes "nothing is arranged".
  const envelope = body as { groups?: unknown; unreadable?: unknown };
  if (typeof body !== "object" || body === null
    || !Array.isArray(envelope.groups) || !envelope.groups.every(isGroup)
    || !Array.isArray(envelope.unreadable) || !envelope.unreadable.every(isUnreadable)) {
    return refuse(`The arrangement from ${url} was not an arrangement.`);
  }
  return { groups: envelope.groups, unreadable: envelope.unreadable };
};

// A GUARD VALIDATES EVERY FIELD IT PROMISES. An `is X` return type silences the compiler that
// would otherwise catch the missing field, so a guard that checks two of five is worse than no
// guard at all: it vouches for content it never looked at, and the renderer downstream trusts it.
const isMember = (value: unknown): value is ArrangedMember => {
  if (typeof value !== "object" || value === null) return false;
  const m = value as { name?: unknown; outcome?: unknown; record?: unknown; candidates?: unknown };
  if (typeof m.name !== "string") return false;
  if (m.outcome !== "resolved" && m.outcome !== "ambiguous" && m.outcome !== "dangling") return false;
  if (m.record !== undefined && typeof m.record !== "string") return false;
  if (m.candidates !== undefined
    && (!Array.isArray(m.candidates) || !m.candidates.every((c) => typeof c === "string"))) return false;
  return true;
};

const isGroup = (value: unknown): value is ArrangedGroup => {
  if (typeof value !== "object" || value === null) return false;
  const g = value as { title?: unknown; level?: unknown; note?: unknown; root?: unknown; members?: unknown };
  return typeof g.title === "string"
    && (g.level === 1 || g.level === 2 || g.level === 3)
    && typeof g.note === "string"
    && typeof g.root === "string"
    && Array.isArray(g.members) && g.members.every(isMember);
};

const isUnreadable = (value: unknown): value is UnreadableShelf =>
  typeof value === "object" && value !== null
  && typeof (value as { root?: unknown }).root === "string"
  && typeof (value as { detail?: unknown }).detail === "string";
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/documents.test.ts`
Expected: PASS.

- [ ] **Step 5: Prove the refusal gate red**

Change the `catch (thrown)` arm of the fetch to `return { groups: [], unreadable: [] }` (dropping the sentence).
Run the test. Expected: FAIL on "an empty arrangement and a failed one are different answers".
Restore it.

Then prove the second gate: change the success return to `{ groups: envelope.groups, unreadable: [] }`.
Run the test. Expected: FAIL on the `ok.unreadable` assertion — a broken arrangement must survive the
fetch. Restore it.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/documents.ts tools/newsprint/web/documents.test.ts
git commit -m "feat(newsprint): fetch the arrangement, refusing rather than substituting"
```

---

### Task 4: The view becomes three-valued

**Files:**
- Modify: `tools/newsprint/web/documents-pane.tsx:~250-290` (the `byFolder` state and the band)
- Modify: `tools/newsprint/web/newsprint.css` (the switcher's rules)
- Test: `tools/newsprint/web/documents-pane.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `type ShelfView = "arrangement" | "activity" | "folder"` exported from `documents-pane.tsx`. Task 5 renders the `"arrangement"` case.

**Why this is its own task.** A two-state toggle growing a third state is where an off-by-one hides, and `aria-pressed` on a boolean button is the wrong control for three choices. This task ships Activity and Folder through the new control with **no arrangement rendering at all**, so a reviewer can reject the control without rejecting the feature.

- [ ] **Step 1: Write the failing test**

```ts
test("the shelf offers three views, and the switcher is a group of choices rather than a toggle", () => {
  const { host } = paint();
  const options = [...host.querySelectorAll<HTMLElement>(".documents-view-option")];
  expect(options.map((o) => o.dataset["view"])).toEqual(["arrangement", "activity", "folder"]);

  // A three-way choice is a radiogroup, not a pressed button. `aria-pressed` on one of three
  // says "this one is on" and nothing about the other two.
  expect(host.querySelector(".documents-views")?.getAttribute("role")).toBe("radiogroup");
  expect(options.filter((o) => o.getAttribute("aria-checked") === "true")).toHaveLength(1);
  expect(options.every((o) => !o.hasAttribute("aria-pressed"))).toBe(true);
});

test("choosing folder groups by root; choosing activity flattens again", () => {
  const { host } = paint();
  const choose = (view: string) =>
    act(() => { host.querySelector<HTMLElement>(`[data-view="${view}"]`)!.click(); });

  choose("folder");
  expect(host.querySelectorAll(".documents-group")).toHaveLength(2);
  choose("activity");
  expect(host.querySelectorAll(".documents-group")).toHaveLength(0);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/documents-pane.test.ts`
Expected: FAIL — no `.documents-view-option` elements exist.

- [ ] **Step 3: Replace the boolean with the view**

In `documents-pane.tsx`, delete `const [byFolder, setByFolder] = useState(false);` and its button, and add:

```tsx
/** Which reading of the shelf is showing. A view owns its ordering, at every depth. */
export type ShelfView = "arrangement" | "activity" | "folder";

const VIEW_LABELS: Readonly<Record<ShelfView, string>> = {
  arrangement: "Arrangement",
  activity: "Activity",
  folder: "Folder",
};
```

and inside `Pane`:

```tsx
// DEFAULT: the arrangement when there is one, the feed when there is not. A reader who has
// arranged nothing gets exactly the shelf that shipped in 0.55.0.
const [view, setView] = useState<ShelfView>(state.groups.length > 0 ? "arrangement" : "activity");
```

> **SUPERSEDED BY RULING R7 — Task 5 Step 3a replaces this line.** `useState`'s initializer runs
> only on first mount, and this pane is never unmounted (`main.ts` hides it with
> `aria-hidden`/`inert`), so the same component instance and its hooks survive every repaint. The
> arrangement arrives in a second phase, AFTER the first paint: a default frozen at mount from an
> empty list leaves a reader who HAS arranged records in Activity forever. It cannot manifest in
> Task 4, whose `main.ts` passes `groups: []` unconditionally — which is exactly why it has to be
> written down here rather than discovered later.

```tsx
```

replacing the band's toggle with:

```tsx
<div className="documents-views" role="radiogroup" aria-label="How to order the shelf">
  {(["arrangement", "activity", "folder"] as const).map((option) => (
    <button
      key={option}
      type="button"
      role="radio"
      className="documents-view-option"
      data-view={option}
      aria-checked={view === option}
      onClick={() => setView(option)}
    >{VIEW_LABELS[option]}</button>
  ))}
</div>
```

and the results switch:

```tsx
{filtered
  ? matches.map(rowFor)
  : view === "folder"
    ? groupsFor(matches).map((group) => (
      <section className="documents-group" role="group" key={group.root || "other"}>
        <h3 className="documents-root" title={group.root || "Root metadata unavailable"}>
          {group.root || "Other documents"}
        </h3>
        {group.docs.map(rowFor)}
      </section>
    ))
    : byActivity(matches).map(rowFor)}
```

Add `readonly groups: readonly ArrangedGroup[];` and `readonly unreadable: readonly UnreadableShelf[];` to `DocumentsPaneState`, both defaulting to `[]` at every call site in `main.ts`. The `"arrangement"` case renders as Activity for now — Task 5 replaces it.

- [ ] **Step 4: Add the CSS for the switcher**

```css
/* THREE CHOICES, NOT A TOGGLE. The old control was one button whose label named the OTHER state
   -- fine for two, incoherent for three. */
.documents-views { display: flex; flex-direction: row; gap: 0.5rem; }
.documents-view-option {
  border: 0;
  background: none;
  padding: 0;
  color: var(--ink-caption);
  font: inherit;
  letter-spacing: 0.04em;
  text-transform: none;
  cursor: pointer;
}
.documents-view-option[aria-checked="true"] { color: var(--ink); text-decoration: underline; text-underline-offset: 0.2em; }
.documents-view-option:hover { color: var(--accent); }
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `./node_modules/.bin/vitest run tools/newsprint/web`
Expected: PASS apart from the pre-existing `commit-scheduler.test.ts > Gate 1` failure, which fails identically on the merge base and is unrelated.

- [ ] **Step 6: Prove a gate red**

Change `aria-checked={view === option}` to `aria-checked={true}`.
Run the pane's tests. Expected: FAIL on exactly one option being checked.
Restore it.

- [ ] **Step 7: Commit**

```bash
git add tools/newsprint/web/documents-pane.tsx tools/newsprint/web/documents-pane.test.ts tools/newsprint/web/newsprint.css
git commit -m "refactor(newsprint): the shelf's view is three-valued, not a boolean"
```

---

### Task 5: Render the Arrangement view

**Files:**
- Modify: `tools/newsprint/web/documents-pane.tsx`
- Modify: `tools/newsprint/web/main.ts` (fetch the arrangement, pass it in)
- Modify: `tools/newsprint/web/newsprint.css`
- Modify: `tools/zettel-cli/package.json`, `tools/zettel-cli/CHANGELOG.md`
- Test: `tools/newsprint/web/documents-pane.test.ts`

**Interfaces:**
- Consumes: `ArrangedGroup`, `ArrangedMember`, `UnreadableShelf`, `fetchArrangement` (Task 3); `ShelfView` (Task 4).

**The Arrangement view has three states to draw, not two** (ruling R5 during Task 2): a root's groups, the Unfiled remainder, and any root whose `shelf.zettel` exists and would not load. The third is the one that vanishes if nobody draws it, and a reader who cannot see it is told "nothing arranged here" about a root they have arranged.
- Produces: the finished surface. Nothing later depends on it.

- [ ] **Step 1: Write the failing tests**

```ts
const ARRANGED: ArrangedGroup[] = [{
  title: "Margins", level: 1, note: "Why these belong together.", root: "/Users/j/notes",
  members: [
    { name: "margin", outcome: "resolved", record: "margin" },
    { name: "twin", outcome: "ambiguous", candidates: ["a/twin", "b/twin"] },
    { name: "nowhere", outcome: "dangling" },
  ],
}];

test("the arrangement renders its groups, in the record's order and not activity's", () => {
  const { host } = paint({ groups: ARRANGED });
  expect(host.querySelector(".documents-arranged-title")?.textContent).toBe("Margins");
  expect(host.querySelector(".documents-arranged-note")?.textContent)
    .toBe("Why these belong together.");
});

// EVERY MEMBER IS RENDERED. A member may change appearance; it may never vanish.
test("an unresolved member is shown as unresolved, never dropped", () => {
  const { host } = paint({ groups: ARRANGED });
  const members = [...host.querySelectorAll<HTMLElement>(".documents-member")];
  expect(members).toHaveLength(3);
  expect(members.map((m) => m.dataset["outcome"]))
    .toEqual(["resolved", "ambiguous", "dangling"]);
  expect(members[1]!.textContent, "an ambiguous member names its candidates")
    .toContain("a/twin");
});

// UNFILED IS A PARTITION, and "looks right" cannot see a record that fell out of both sides.
test("every record appears exactly once: in a group, or unfiled", () => {
  const { host } = paint({ groups: ARRANGED });
  const arranged = [...host.querySelectorAll<HTMLElement>(".documents-member[data-outcome='resolved']")]
    .map((m) => m.dataset["record"]);
  const unfiled = [...host.querySelectorAll<HTMLElement>(".documents-unfiled .documents-row")]
    .map((r) => r.dataset["documentName"]);
  const shelfNames = shelf.map((d) => d.name);

  expect([...arranged, ...unfiled].sort()).toEqual([...shelfNames].sort());
  expect(new Set([...arranged, ...unfiled]).size).toBe(shelfNames.length);
});

test("a shelf with no arrangement opens on Activity and says nothing about groups", () => {
  const { host } = paint({ groups: [] });
  expect(host.querySelector("[data-view='activity']")?.getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector(".documents-unfiled")).toBeNull();
});

// THE THIRD STATE. Without this row a root whose arrangement is broken is indistinguishable from
// a root nobody has arranged -- the same collapse Task 2's ruling R5 removed from the server, put
// back one layer up. Assert the ROOT and the REASON both reach the reader.
test("a root whose arrangement would not load says so, rather than reading as unarranged", () => {
  const { host } = paint({
    groups: [],
    unreadable: [{ root: "/Users/j/notes", detail: "Unexpected end of JSON input" }],
  });
  const said = host.querySelector<HTMLElement>(".documents-unreadable-row")?.textContent ?? "";
  expect(said).toContain("/Users/j/notes");
  expect(said).toContain("Unexpected end of JSON input");
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `./node_modules/.bin/vitest run tools/newsprint/web/documents-pane.test.ts`
Expected: FAIL — no `.documents-arranged-title` exists.

- [ ] **Step 3a: Fix the default so it survives the second phase (ruling R7)**

The default must mean *what you get until you choose*, not *what was true at mount*. Hold the
reader's CHOICE, and derive the view from it:

```tsx
// THE DEFAULT IS DERIVED, THE CHOICE IS HELD. `useState`'s initializer runs once, at mount, and
// this pane is never unmounted -- so a view computed there is frozen against a list that arrives
// in a second phase. Deriving it means the arrangement can turn up late and still be the default,
// while a reader who has actually picked a view keeps it. An effect that flipped the view when
// groups arrived would do the opposite: it would overrule someone who chose Activity on purpose.
const [chosen, setChosen] = useState<ShelfView | null>(null);
const view: ShelfView = chosen ?? (state.groups.length > 0 ? "arrangement" : "activity");
```

and the option's handler becomes `onClick={() => setChosen(option)}`.

Test it, because this is the one behaviour the specified tests would otherwise miss:

```tsx
test("an arrangement arriving after the first paint still becomes the default view", () => {
  const host = document.createElement("div");
  document.body.append(host);
  // FIRST PAINT WITH NOTHING ARRANGED -- the shape of a real boot, where the shelf list answers
  // immediately and the arrangement is a second fetch.
  renderDocumentsPane(host, stateOf({ groups: [], unreadable: [] }));
  expect(checkedView(host)).toBe("activity");

  renderDocumentsPane(host, stateOf({ groups: ARRANGED, unreadable: [] }));
  expect(checkedView(host), "the arrangement arrived late and must still win the default")
    .toBe("arrangement");
  host.remove();
});

test("a view the reader chose is not overruled when the arrangement arrives", () => {
  const host = document.createElement("div");
  document.body.append(host);
  renderDocumentsPane(host, stateOf({ groups: ARRANGED, unreadable: [] }));
  host.querySelector<HTMLElement>('.documents-view-option[data-view="folder"]')!.click();
  expect(checkedView(host)).toBe("folder");

  renderDocumentsPane(host, stateOf({ groups: ARRANGED, unreadable: [] }));
  expect(checkedView(host), "a deliberate choice outranks the default").toBe("folder");
  host.remove();
});
```

where `checkedView(host)` reads the `data-view` of the option whose `aria-checked` is `"true"`.

Prove it red: restore the `useState<ShelfView>(...)` initializer form. Expected: the first test
fails with `"activity"` where `"arrangement"` was wanted. Restore.

- [ ] **Step 3: Render the view**

```tsx
/**
 * The arrangement: groups in the record's order, members in the order they are linked.
 *
 * NO SECOND ORDERING, at any depth. A reader must be able to tell that a row is where it is
 * because somebody put it there -- which stops being true the moment anything here sorts.
 */
const ArrangedView = ({ groups, docs, rowFor }: {
  readonly groups: readonly ArrangedGroup[];
  readonly docs: readonly ShelfDocument[];
  readonly rowFor: (doc: ShelfDocument) => preact.JSX.Element;
}) => {
  const named = new Set(
    groups.flatMap((g) => g.members.flatMap((m) => (m.record === undefined ? [] : [m.record]))),
  );
  const unfiled = docs.filter((doc) => !named.has(doc.name));
  return <>
    {groups.map((group) => (
      <section className="documents-arranged" data-level={group.level} key={`${group.root}:${group.title}`}>
        <h3 className="documents-arranged-title">{group.title}</h3>
        {group.note !== "" && <p className="documents-arranged-note">{group.note}</p>}
        {group.members.map((member) => {
          const doc = member.record === undefined
            ? undefined
            : docs.find((d) => d.name === member.record);
          return (
            <div className="documents-member" data-outcome={member.outcome} data-record={member.record} key={member.name}>
              {doc !== undefined
                ? rowFor(doc)
                : <span className="documents-member-unresolved">
                    {member.name}
                    {member.outcome === "ambiguous"
                      ? ` — two records answer to this: ${(member.candidates ?? []).join(", ")}`
                      : " — no such record"}
                  </span>}
            </div>
          );
        })}
      </section>
    ))}
    {/* THE COUNT IS THE POINT. It is the honest measure of what filing costs, and a shelf that
        hid it would make every later judgement about this feature dishonest. */}
    <section className="documents-unfiled">
      <h3 className="documents-arranged-title">
        Unfiled <span className="documents-unfiled-count">{unfiled.length}</span>
      </h3>
      {byActivity(unfiled).map(rowFor)}
    </section>
    {/* AN ARRANGEMENT THAT WILL NOT LOAD IS NOT AN ABSENT ONE. Drawn only when non-empty, and
        never as a group -- there is nothing to show, only a root and the reason. */}
    {unreadable.length > 0 && <section className="documents-unreadable">
      {unreadable.map((shelf) => (
        <div className="documents-unreadable-row" key={shelf.root}>
          The arrangement in {shelf.root} would not load — {shelf.detail}
        </div>
      ))}
    </section>}
  </>;
};
```

Render it from the results switch when `view === "arrangement"`.

- [ ] **Step 4: Wire the fetch in `main.ts`**

Beside the existing `fetchDocuments` call, add a second phase that never blocks the first:

```ts
// PHASE TWO. The list is already painted; this fills the arrangement in. A slow or failed
// arrangement leaves a working shelf with no groups -- never a spinner where a list should be.
void fetchArrangement(BUTLER).then((answer) => {
  if (answer.error !== undefined) console.warn("newsprint:", answer.error);
  renderDocumentsPane(documentsPaneHost($("left-pane")), {
    ...documentsState(), groups: answer.groups, unreadable: answer.unreadable,
  });
});
```

- [ ] **Step 5: Add the CSS**

```css
.documents-arranged { display: flex; flex-direction: column; }
.documents-arranged[data-level="2"] { padding-left: 0.9rem; }
.documents-arranged[data-level="3"] { padding-left: 1.8rem; }
.documents-arranged-title {
  margin: 0.9rem 0 0.3rem;
  padding: 0 0.4rem;
  color: var(--ink-muted);
  font-family: var(--font-address);
  font-size: 0.58rem;
  letter-spacing: 0.13em;
  text-transform: uppercase;
}
.documents-arranged-note {
  margin: 0 0 0.35rem;
  padding: 0 0.4rem;
  color: var(--ink-caption);
  font-size: 0.66rem;
  line-height: 1.45;
}
/* An unresolved member is SHOWN, in a register that says it needs a hand -- never the quiet grey
   a settled row wears. */
.documents-member-unresolved {
  display: block;
  padding: 0.34rem 0.4rem;
  color: var(--attention);
  font-family: var(--font-address);
  font-size: 0.66rem;
}
.documents-unfiled-count { font-variant-numeric: tabular-nums; color: var(--ink-caption); }
.documents-unreadable { margin-top: 0.9rem; }
.documents-unreadable-row {
  font-size: 0.62rem;
  line-height: 1.5;
  color: var(--ink-caption);
  border-left: 2px solid rgb(var(--ink-soft-rgb) / 0.3);
  padding-left: 0.5rem;
}
```

If `--attention` does not exist in the palette, add it beside the other role tokens in both the light and dark blocks — `theme-css.test.ts` fails on a raw hex anywhere in the sheet, comments included.

- [ ] **Step 6: Run the whole suite**

Run: `./node_modules/.bin/vitest run tools/newsprint/web`
Expected: PASS apart from the pre-existing `commit-scheduler.test.ts > Gate 1`.

- [ ] **Step 7: Prove the partition gate red**

Change `docs.filter((doc) => !named.has(doc.name))` to `docs.filter(() => false)`.
Run the tests. Expected: FAIL on "every record appears exactly once".
Restore it.

- [ ] **Step 8: Bump the version and write the changelog entry**

`tools/zettel-cli/package.json`: bump the minor (new surface, and a reader of the help text has something new to learn — AGENTS.md's novelty test).

`tools/zettel-cli/CHANGELOG.md`, newest entry:

```markdown
## 0.57.0 — The shelf is a record

- **Arrange your records by writing a record.** A `shelf.zettel` in any root groups its records:
  a heading is a group, a deeper heading a subgroup, and a `[[link]]` beneath one is a member.
  It is committed with the records it organises, so a clone arrives with the structure — and a
  record can sit in two groups, because it is linked from both.
- The shelf has three views — **Arrangement**, **Activity**, **Folder** — and each owns its
  ordering completely. Arrangement is the default where a shelf record exists; without one the
  shelf is exactly what it was.
- A member that names nothing, or names two records, is **shown as such** rather than dropped.
- **Unfiled** is drawn with its count, because that number is what filing actually costs.
```

- [ ] **Step 9: Commit**

```bash
git add tools/newsprint/web/documents-pane.tsx tools/newsprint/web/main.ts \
        tools/newsprint/web/newsprint.css tools/newsprint/web/documents-pane.test.ts \
        tools/zettel-cli/package.json tools/zettel-cli/CHANGELOG.md
git commit -m "feat(newsprint): the Arrangement view, with Unfiled counted"
```

- [ ] **Step 10: Verify in the browser**

Create a shelf record and look at it:

```bash
zettel init "$PWD/shelf.zettel"
zettel append "$PWD/shelf.zettel" '# Margins & threads'
zettel append "$PWD/shelf.zettel" 'Everything about the panel beside the text.'
zettel append "$PWD/shelf.zettel" '· [[margin]] · [[question-cards]]'
cd tools/zettel-cli && node build.mjs && npm i -g . && launchctl kickstart -k gui/$(id -u)/com.zettel.serve
```

**The global install is a frozen copy, not a symlink** — `node build.mjs` alone does not reach the running server; `npm i -g .` is required. Confirm the live build with
`curl -s http://127.0.0.1:9388/.well-known/zettel | grep build` before trusting what the browser shows.

Check: the three views switch; Arrangement is the default; Unfiled carries a count; a deliberately misspelled member renders as dangling.

---

## Self-Review

**Spec coverage.** §2 (the decision) → Tasks 1–2. §3 (no second store, no new syntax, depth 3) → Task 1's `LEVELS` and its gates. §4 (the record, per root, held root) → Task 2, including the held root: the loop unions `cachedRoots` with `heldRoot` exactly as `scan()` already does, and a gate covers a shelf record living in the held directory. (This was a genuine gap on the first pass — the loop read `cachedRoots` alone, which would have left every held record permanently unfiled with no way to arrange it. Fixed before dispatch rather than left for an implementer to discover.) §5 (three views, orderings, Unfiled, default) → Tasks 4–5. §6 (unresolved members) → Tasks 2 and 5. §7 (bootstrap by convention) → Task 2's `SHELF_RECORD`. §9 (testing) → each task's gates.

**Placeholders.** None: every step carries the code or the command.

**Type consistency.** `ShelfGroup` (Task 1, names only) and `ArrangedGroup` (Tasks 2–5, resolved) are deliberately different types with different jobs; `groupsIn` returns the first, the endpoint returns the second. `ArrangedMember.record` is the record's **shelf name**, not its path, in every task that touches it.

**Not covered, deliberately:** the "Waiting on you" band inside the Arrangement view, which the spec marks as its least settled decision. It needs the thread-state sweeper from the previous spec, which no task here builds. Arrangement ships without it.
