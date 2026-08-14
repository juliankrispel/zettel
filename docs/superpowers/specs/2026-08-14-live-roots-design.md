# Live roots — a running server notices `zettel roots add`

**Date:** 2026-08-14
**Status:** approved, awaiting implementation plan

## The problem

`zettel roots add <dir>` writes `roots.json` and takes effect at the next `zettel serve`.
A server that is already running never learns about the new folder, so the documents
under it are invisible until somebody restarts the process. `edit.ts:156` currently
says this out loud, as an instruction:

> Run 'zettel roots add …' to put this record on the shelf, then restart the server so
> it picks the new root up.

That instruction is the defect wearing a help string.

It is worth being precise about what *does* already work, because the hole is narrower
than it looks and the fix is correspondingly small. The **shelf** is already live:
`serve.ts:140-152` re-scans on a lookup miss and on every endpoint that lists documents,
with a comment that rejects read-once in as many words —

> a document created after boot is invisible until a restart, which is the "nothing to
> restart" promise broken.

So a new `*.zettel` directory under an *existing* root appears without a restart. What
is frozen is the **root list itself**: `serve-verb.ts:132` reads `roots.json` once and
hands `serveRoots` a `readonly string[]`, and every later `shelfFor(roots)` re-walks
that same boot-time array. The staleness reaches three further places — the `roots`
field of the discovery file, the `roots` array in the `/.well-known/zettel` handshake,
and through the handshake into `edit.ts:143` and `serve-control.ts:218`.

The promise `serve.ts` already makes for documents is simply not kept for roots.

## The governing constraint

Reading `roots.json` once made the running server **immune** to everything that file can
do wrong. Live reads spend that immunity. So the rule for every section below:

> **The old path's failure mode is the new path's floor.** A server that was serving
> correctly a second ago must not be made to serve *less* by a change to a config file,
> whatever state that file is in.

Two of the four hazards this raises are pre-existing bugs that live roots merely make
reachable (§3), and two are genuinely introduced here (§2, §4). All four are in scope,
because a feature that introduces a failure mode owns it.

## Non-goals

**The ephemeral port stays.** `serve-verb.ts:28-31` and `discovery.ts:7-13` argue for
`listen(0)` on grounds that still hold: a fixed port collides with whatever else is on
the machine, and it invites a second server to assume the first one's address is free.
The discovery file is the single source of the address and nothing probes a range. The
real cost — a bookmark dies at every restart — is a *URL stability* problem, and its fix
is a stable entry point, not a fixed port. Out of scope here.

**Evicting cached `ServedRecord`s when a root is removed.** `serve.ts`'s `records` map
keeps a record keyed by name; when its root goes away the router stops finding it (404)
but the in-memory record, its seat book and its SSE streams live until the process ends.
Pre-existing, small, and folding it in would widen this past one idea.

**Nested or duplicate roots** — one document reachable under two configured roots — is
pre-existing and stays out. `addRoot` already refuses overlaps in both directions, and
`shelve` already deduplicates by path. Named here for one reason: **if it surfaces during
implementation, it gets reported, not absorbed.** Silently fixing an adjacent defect
inside this change is how a slice stops being reviewable.

---

## §1 The seam: `serveRoots` takes a question, not an answer

```ts
export const serveRoots = (rootsNow: () => RootsRead, opts: ServeOptions = {}): Server
```

`serve-verb.ts` passes a reader closed over its `RootsOpts`. The ten existing call sites
in `tools/butler/test/` and `tools/zettel-cli/test/` become thunks.

Mechanical, and done as **targeted edits — never a batch substitution**. This repository
has already paid once for a `perl -0pi` sweep across test files that inverted assertions
while looking like a rename.

The type is the whole point. `readonly string[]` *promises* the roots do not change, and
every consumer downstream believed the promise. A thunk says out loud that they do, and
makes the frozen-array bug unconstructible rather than merely fixed. `RootsRead` rather
than a bare array is §2's business.

## §2 Cheap read, gated walk, last good roots

### The failure this introduces, which is not the one it looks like

`readRoots` (`roots.ts:30-43`) does **not** throw on a corrupt `roots.json`. It degrades
to `[]`: a `JSON.parse` failure returns `[]` (`roots.ts:40`), and a parsed non-array
returns `[]` (`roots.ts:38`). That degradation is *correct* for the CLI verbs it was
written for, and its comment says why —

> one bad byte must not make every verb refuse. An empty shelf is visible and fixable;
> a crash on startup is neither.

— and it is **wrong as a server input**. A running server that re-read a half-saved
`roots.json` would see zero roots, build an empty shelf, and answer every document with
a 404 and the shelf listing with a well-formed empty array. No throw, so no `try` fires
and nothing is logged: the server reports success while serving nothing. That is worse
than a 503, because a 503 is at least loud.

This matters concretely rather than hypothetically: `help.ts:379` invites people to open
and edit `roots.json` by hand, and a text editor mid-save is an ordinary event.

### The read

A discriminated read, so absence and corruption stop being the same answer:

```ts
export type RootsRead =
  | { readonly kind: "ok"; readonly roots: readonly string[] }
  | { readonly kind: "unreadable"; readonly reason: string };
```

`readRoots` keeps its current signature and its degrade-to-`[]` behaviour — every CLI
verb that calls it is right to want that, and changing it would be a second change
wearing this one's clothes. The discriminated form is what the server uses.

**An empty list is `ok`, not `unreadable`.** A missing file (`roots.ts:32`) and a literal
`[]` both mean *no roots are configured*, which is a true and ordinary first-run state.
Only a read error, a parse failure, or a non-array shape is `unreadable`.

### The cache

```ts
let cachedRoots = <the strict boot read; see §3>;
let shelf = build(cachedRoots);
let rootsProblem: string | null = null;

const currentShelf = (): Shelf => {
  const read = rootsNow();
  if (read.kind === "unreadable") { rootsProblem = read.reason; return shelf; }  // last good
  rootsProblem = null;
  if (!sameRoots(read.roots, cachedRoots)) { cachedRoots = read.roots; shelf = build(read.roots); }
  return shelf;
};
```

`build()` is the shelf construction §3 defines — a tolerant `scan()` composed with
`shelve()`, keeping the unreachable roots beside the shelf rather than throwing them.

**At construction there is no last good, so construction is strict.** If `rootsNow()`
returns `unreadable` while `serveRoots` is building its first shelf, it throws — there is
no previous state to hold, and an empty shelf would be the silent degradation §2 exists to
prevent. That throw happens before `listen`, so nothing is ever bound behind it. `cmdServe`
performs the same check one layer up (§3) purely so the person gets a refusal naming
`roots.json` rather than a stack from inside the butler; the safety is here, the wording is
there. Tests that call `serveRoots` directly inherit the strictness without `cmdServe`.

**Last good is the floor.** An unreadable `roots.json` leaves the server exactly where it
was: same shelf, same documents, same URLs — which is precisely what read-once gave for
free, now kept deliberately. The problem is *reported*, in the same three places as an
unreachable root (§3), so it is never silent. It is not a 503 and not an empty shelf,
because both of those serve less than the server was serving a second earlier.

Two costs, deliberately split:

- Reading `roots.json` is a `stat` plus ~200 bytes plus a `JSON.parse`, and it happens on
  **every** shelf consultation, including hits.
- The directory **walk** — the expensive half, 10ms for a chosen root by the measurement
  recorded at `shelf.ts:329` — happens only when the list actually differs.

That split is what makes it affordable to invalidate on hits rather than only on misses,
and **invalidating on hits is load-bearing**. `shelf.ts:19` records that adding a root can
*lengthen* an existing document's name, because the set the name has to be unique within
just grew. Under miss-only refresh a request for `/margin/` would still *hit* the stale
shelf and be served from it, while `margin` had already become ambiguous — the server
would answer confidently with a document the shelf no longer names. The existing
miss-refresh stays on top, unchanged, for new documents under existing roots; **gate 3
exists because that is the property this change is most likely to drop.**

`sameRoots` compares element-wise. `addRoot` stores the list sorted, so order carries no
information, and a persistently unsorted hand-edited file costs **one** redundant walk
rather than one per request — `cachedRoots` takes the new value either way.

## §3 An unreachable root is a sentence, not a crash and not a silence

`scan()` has two distinct defects here, and they fail in opposite directions.

### 3a — the throw that kills the process

`scan()` throws on a root it cannot resolve (`shelf.ts:349`), and the reason is good:

> a bad root is a configuration mistake the person must be told about, and a shelf that
> silently omitted it would look like an empty shelf.

But `shelfFor` is called *inside the request handler* (`serve.ts:149` and `:182`, and
every listing endpoint) with no `try` around it, so that throw is an uncaught exception
in an http listener — which kills the whole server and every other document with it.
This is a bug **today**: unmount a root, hit a lookup miss, the process dies.

**The predicate here is already wide enough.** The `catch` at `shelf.ts:348` is bare, so
it already covers `EIO`, `EACCES`, `ELOOP` and timeouts, not only `ENOENT` — network
volumes that fail with something other than absence are already caught. What 3a needs is
not a wider predicate but a different response: **report instead of throw, and carry the
reason** so the report can say which failure it was.

### 3b — the silence that hides the case §3 exists for

One line lower, `readdirSync`'s failure is swallowed (`shelf.ts:358`):

```ts
} catch {
  continue; // unreadable subdirectory -- noise, not a mistake
}
```

The comment is true of subdirectories and false of the **root**, because the first
`stack.pop()` is the root itself. A network volume whose mount point still resolves —
so 3a's `realpathSync` succeeds — but whose listing fails with `EIO` or a timeout is
therefore **silently skipped**. That is the "skip silently" behaviour rejected in this
design's own framing, firing for exactly the unmounted-volume scenario §3 was written
for, and it is pre-existing.

Root-level readdir failure must be reported like 3a. Subdirectory failure stays noise —
that judgement is correct and unchanged.

### The shape

```ts
export interface RootTrouble {
  readonly root: string;
  /** Why it could not be walked -- errno or message, so the report can distinguish. */
  readonly reason: string;
}
export interface Scan {
  readonly docs: readonly string[];
  readonly malformed: readonly string[];
  readonly unreachable: readonly RootTrouble[];        // NEW
}
export const scan = (
  roots: readonly string[],
  opts?: { readonly onUnreachableRoot?: "throw" | "report" },
): Scan
```

`unreachable`, not `missing`: the set includes a volume that times out and a directory
that denies permission, neither of which is absent, and a name that says *missing* would
make the shelf page lie in the common network case. The wire field is `unreachableRoots`
for the same reason `roots` and `documents` are spelled out there — a bare `unreachable`
in a handshake payload does not say what of.

The default stays `"throw"`, so no existing caller shifts behaviour.

- **`zettel serve` startup stays strict.** `cmdServe` reads roots and scans once,
  strictly, and refuses *before binding* on either an unreadable `roots.json` or an
  unreachable root — the same clean refusal as today, delivered while the person is
  watching the terminal. **This is not belt-and-braces.** Boot strictness is currently a
  free side effect of the eager `shelfFor(roots)` at `serve.ts:145`; making the server
  tolerant deletes it, and `cmdServe` is where it must be put back.
- **The running server is tolerant.** It composes `scan(roots, {onUnreachableRoot:
  "report"})` with `shelve()` itself rather than calling `shelfFor`, keeping
  `unreachable` beside the shelf. Everything reachable keeps serving; one dead volume
  cannot take the other roots' documents down with it.
- **Reported in three places**, so no absence is ever unexplained: the shelf page
  (marked, the way `zettel roots` already marks `(missing)` at `index.ts:858`, but with
  the reason), `zettel serve --status`, and the handshake. §2's `rootsProblem` is
  reported through the same three, as a separate line — an unreadable config file and an
  unreachable folder are different problems with different remedies.
- **Plus a `try` around the request-path refresh**, answering 503 with the reason. This
  guards the *failure class*, not this one corpse — a future throw from anywhere under
  `currentShelf()` must not be able to kill the process. It is proven by **injecting a
  throw**, not by reproducing the unmount. Note that it is genuinely a backstop: after
  3a, 3b and §2, no known path reaches it.

## §4 The discovery file: relax the reader now, delete the field later

`ServerRecord.roots` is written at `serve-verb.ts:193` and, across `tools/` and
`packages/`, **nothing reads it for a decision** — only `readServer`'s shape validation
at `discovery.ts:101`. Its own comment gives it a job the code next door already refuses
to give it:

- `discovery.ts:54` — *"The roots this server owns, so a caller can tell whether it serves
  the document at hand."*
- `serve-control.ts:211` — *"EVERY FACT FROM THE HANDSHAKE, none from the note. The note
  is what somebody wrote down; this is what the server just said."*

Once roots are live, that field is a value that can be wrong and that nobody consults.
The instinct is to delete it. **It cannot be deleted in this release**, and the reason is
worth spelling out because it is not obvious.

### Why the protocol bump cannot mediate this

The discovery file *does* carry a version — `protocol` is a field on `ServerRecord`. But
`readServer` only checks that it is an integer (`discovery.ts:98`); it never compares it
against `PROTOCOL_VERSION`. The file is read **before** any handshake, so the version
gate that would refuse a foreign server never runs on the file that points at it.

Trace an already-installed older CLI meeting a `roots`-less file:

1. `readServer` passes `protocol`, `port`, `pid`, `epoch`, `startedAt`, then hits
   `discovery.ts:101` — `roots` absent — and returns `null`.
2. Every caller reads `null` as *no server is running*, and starts one.
3. The new `zettel serve` calls `claimServer`, which finds the file present and returns
   `"taken"` (`serve-verb.ts:198`).
4. It resolves `claim.existing` through the same `readServer` → `null` → no origin → no
   handshake to attempt.
5. It falls to `replaceServer` (`serve-verb.ts:225`) and **overwrites the live server's
   note.**

Result: two servers on one shelf — the thing `serve-verb.ts` says this whole shape exists
to abolish — with the note pointing at the newcomer and the original orphaned, still
holding its port and still serving whoever already has its URL.

**And fixing our own reader does not help, because the readers at risk are already
installed.** Deleting the *write* is the breaking act; no change we make to our own
`readServer` reaches a binary someone installed last month. `protocol.ts:5` states that
the two halves of this repository are no longer installed together, so mixed binaries are
contemplated by this codebase rather than hypothetical.

### The two-step

- **This release (0.16.0):** `readServer` stops requiring `roots` — absent or malformed
  reads as absent rather than poisoning the whole record. The writer **keeps writing it**,
  with the start-time roots, and its comment is rewritten from "so a caller can tell
  whether it serves the document at hand" to what it now is: a compatibility field, true
  only at start time, with the handshake named as the live answer and a removal note.
- **A later release:** the write goes, once readers that require it are gone.

Half of the two-step is a comment. That is the correct size: the field's danger was never
the bytes, it was a sentence telling the next person to trust it.

`edit.ts:155` and `serve-control.ts:218` need no change — they read `facts.roots` from the
handshake, which becomes live for free. The one line that must go is `edit.ts:156`'s
trailing *"then restart the server so it picks the new root up."*

## §5 Protocol, version, gates

**`PROTOCOL_VERSION` 1 → 2.** `unreachableRoots` joins the `/.well-known/zettel` payload.
This is arguable — it is an addition, not a removal or a narrowing, and `protocol.ts:14`
says adding something nothing yet reads needs no bump. But the same comment says
*"Bumping is CHEAP and a missed bump is not"* and *"When it is arguable, bump"*, and the
new client insists on the field, which an old server cannot supply. Bump.

Note that the bump governs the **handshake** and not the **discovery file**, which is
exactly §4's point: the two are read at different moments by different code, and only one
of them has a gate.

**`zettel` 0.15.0 → 0.16.0 — minor.** Two independent reasons, either sufficient under
the novelty test in `AGENTS.md`: `roots add` now means something different (it takes
effect immediately, where the help text taught a restart), and `--status` plus the shelf
page grow output a script would have to change for.

**Gates.** Each is proven red before green, and redness is measured at *gate* granularity
rather than suite granularity — a neighbouring test absorbing the failure is how a
decorative gate gets shipped.

| # | Gate | Fails without |
|---|------|---------------|
| 1 | `roots add` while a server runs → the new root's documents are served, no restart | §1 |
| 2 | `roots remove` while running → those documents 404 | §1 |
| 3 | a new `*.zettel` under an **existing** root, server running → served, no restart | the pre-existing miss-refresh, which §3's rewrite is most likely to drop |
| 4 | adding a colliding root → the old short name goes 409 ambiguous **on a hit** | §2's hit-invalidation |
| 5 | `roots.json` corrupted mid-flight → documents keep resolving from last good, `--status` names the problem | §2's last-good |
| 6 | a root that resolves but cannot be listed → other roots keep serving, it is reported with its reason | §3b |
| 7 | a root that cannot be resolved at all → other roots keep serving, the handshake names it, process survives | §3a |
| 8 | `zettel serve` with an unreachable root, or an unreadable `roots.json` → refuses at startup, nothing bound | §3's strict boot |
| 9 | an injected throw under `currentShelf()` → 503, process alive | §3's backstop `try` |
| 10 | `readServer` accepts a record with no `roots` field | §4 |

Gate 3 guards a property that works **today** and that no other gate here would miss:
every new gate can pass while the miss-refresh is quietly gone.

Gate 4 is what justifies §2's decision to invalidate on hits; miss-only invalidation
passes every other gate in this table and fails this one.

Gate 8 is the counterweight to gates 5, 6 and 7: tolerance must not leak into startup, or
a typo in `roots.json` becomes a server that quietly serves less than you asked for.

Gate 9 is expected to be unreachable through any known path once 3a, 3b and §2 land. It
is written against an injected throw for that reason — a backstop proven by injection is
a gate, and a backstop proven by "we could not make it fire" is decoration.
