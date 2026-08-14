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

---

## §1 The seam: `serveRoots` takes a question, not an answer

```ts
export const serveRoots = (rootsNow: () => readonly string[], opts: ServeOptions = {}): Server
```

`serve-verb.ts` passes `() => readRoots(opts)`. The ten existing call sites in
`tools/butler/test/` and `tools/zettel-cli/test/` become `serveRoots(() => [root], …)`.

Mechanical, and done as **targeted edits — never a batch substitution**. This repository
has already paid once for a `perl -0pi` sweep across test files that inverted assertions
while looking like a rename.

The type is the whole point. `readonly string[]` *promises* the roots do not change, and
every consumer downstream believed the promise. A thunk says out loud that they do, and
makes the frozen-array bug unconstructible rather than merely fixed.

## §2 Cheap read, gated walk

The shelf cache stays. What changes is what invalidates it:

```ts
let cachedRoots = rootsNow();
let shelf = build(cachedRoots);
const currentShelf = (): Shelf => {
  const now = rootsNow();
  if (!sameRoots(now, cachedRoots)) { cachedRoots = now; shelf = build(now); }
  return shelf;
};
```

`build()` is the shelf construction §3 defines — a tolerant `scan()` composed with `shelve()`,
keeping the missing roots beside the shelf rather than throwing them.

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
miss-refresh stays on top, unchanged, for new documents under existing roots.

`sameRoots` compares element-wise. `addRoot` stores the list sorted, so order carries no
information and an order-sensitive comparison costs at worst one redundant walk.

## §3 A missing root is a sentence, not a crash

`scan()` deliberately **throws** on a root that does not exist (`shelf.ts:349`), and the
reason is good:

> a bad root is a configuration mistake the person must be told about, and a shelf that
> silently omitted it would look like an empty shelf.

But `shelfFor` is called *inside the request handler* (`serve.ts:149` and `:182`, and every
listing endpoint) with no `try` around it, so that throw is an uncaught exception in an
http listener — which kills the whole server and every other document with it. This is a
bug **today**: unmount a root, hit a lookup miss, the process dies.

Live roots make it more reachable rather than causing it. `roots.json` is a file
`help.ts:379` explicitly invites you to open and edit; once the server re-reads it, a
typo there takes down a running server instead of failing cleanly at the next
`zettel serve`.

The fix keeps the existing intent — *the person must be told* — and changes only the
messenger from a crash to a sentence.

```ts
export interface Scan {
  readonly docs: readonly string[];
  readonly malformed: readonly string[];
  readonly missing: readonly string[];        // NEW
}
export const scan = (
  roots: readonly string[],
  opts?: { readonly onMissingRoot?: "throw" | "report" },
): Scan
```

The default stays `"throw"`, so no existing caller shifts behaviour.

The field is `missing` on `Scan` and `missingRoots` on the wire, and the difference is
deliberate rather than sloppy: inside `shelf.ts` the subject is already roots and a longer
name would only repeat it, while a handshake payload that already carries `roots` and
`documents` needs to say which of the two a bare `missing` would be about.

- **`zettel serve` startup stays strict.** `cmdServe` scans once, strictly, and throws on
  a bad root *before binding* — the same clean refusal as today, delivered at the moment
  the person is watching the terminal.
- **The running server is tolerant.** It composes `scan(roots, {onMissingRoot: "report"})`
  with `shelve()` itself rather than calling `shelfFor`, keeping `missing` in a variable
  beside the shelf. Everything reachable keeps serving; one unmounted volume cannot take
  the other roots' documents down with it.
- **Reported in three places**, so the absence is never unexplained: the shelf page
  (marked, the way `zettel roots` already marks `(missing)` at `index.ts:858`),
  `zettel serve --status`, and the handshake.
- **Plus a `try` around the request-path refresh**, answering 503 with the reason. This
  guards the *failure class*, not this one corpse — a future throw from anywhere under
  `currentShelf()` must not be able to kill the process. It is proven by **injecting a
  throw**, not by reproducing the unmount.

## §4 The discovery file stops claiming to know the roots

`ServerRecord.roots` is written at `serve-verb.ts:193` and, across `tools/` and
`packages/`, **nothing reads it for a decision** — only `readServer`'s shape validation
at `discovery.ts:100`. Its own comment gives it a job that the code next door already
refuses to give it:

- `discovery.ts:54` — *"The roots this server owns, so a caller can tell whether it serves
  the document at hand."*
- `serve-control.ts:211` — *"EVERY FACT FROM THE HANDSHAKE, none from the note. The note
  is what somebody wrote down; this is what the server just said."*

Once roots are live, that field is a value that can be wrong and that nobody consults.
**Delete it** — from `ServerRecord`, from the write in `serve-verb.ts`, and from
`readServer`'s validation, with its tests.

`edit.ts:155` and `serve-control.ts:218` need no change: they read `facts.roots` from the
handshake, which becomes live for free. The one line that must go is `edit.ts:156`'s
trailing *"then restart the server so it picks the new root up."*

## §5 Protocol, version, gates

**`PROTOCOL_VERSION` 1 → 2.** `missingRoots` joins the `/.well-known/zettel` payload.
This is arguable — it is an addition, not a removal or a narrowing, and `protocol.ts:14`
says adding something nothing yet reads needs no bump. But the same comment says
*"Bumping is CHEAP and a missed bump is not"* and *"When it is arguable, bump"*, and the
new client insists on the field (`isStringArray`), which an old server cannot supply. Bump.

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
| 3 | adding a colliding root → the old short name goes 409 ambiguous **on a hit** | §2's hit-invalidation |
| 4 | a vanished root → other roots keep serving, the handshake names the missing one, the process survives | §3 |
| 5 | `zettel serve` with a bad root → still refuses at startup, nothing bound | §3's strict boot |
| 6 | an injected throw under `currentShelf()` → 503, process alive | §3's `try` |

Gate 3 is the one that justifies §2's decision to invalidate on hits; if invalidation were
miss-only it would pass every other gate here and fail this one.

Gate 5 is the counterweight to gate 4: tolerance must not leak into startup, or a typo in
`roots.json` becomes a server that quietly serves less than you asked for.
