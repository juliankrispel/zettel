# Structured Writes v1 — implementation spec

- **Status:** Approved by the settled decisions in `docs/structured-writes.zettel`; owner named this the next slice on 2026-08-08.
- **Branch:** `codex/structured-writes-v1`
- **Scope:** CLI write door only. No new storage or merge engine.

## Question this slice answers

Can an agent make one exact textual change against the snapshot it actually read, preserve every
unchanged character's identity and attribution, and recover from ambiguity using only the CLI's
refusal text?

The answer must use Zettel's existing substrate: deterministic replay for frozen readings,
permanent position names for targets, and ordinary splice transactions for merging.

## Public surface

### Frozen readings

`zettel read <dir> --handles --json` adds the same `reading` field to every emitted block object.
The v1 token is `r1:<through>:<digest>`, where `through` is the highest valid Lamport sequence
present in that read and `digest` pins the exact canonical replay. The spelling is opaque to
callers and versioned from birth. The digest makes a later-arriving transaction at an old/equal
Lamport sequence a loud re-read instead of silently changing what the token means.

A writer resolves the token by replaying only transactions with `seq <= through`, exactly the
snapshot rule already used by `read --since`. Invalid, future, or unavailable readings refuse
before any transaction is minted.

### Surgical revise — quoted form

```text
zettel revise --reading READING --old OLD --new NEW [--require-fresh] [-m MESSAGE] <dir> <block-handle>
```

`OLD` is matched byte-for-byte within the named block in the frozen reading, never in the moving
document. The match must be unique. Zero matches refuse. Multiple matches refuse and print one
usable `span=` token per occurrence with surrounding context.

After a unique match, the CLI converts its first and last character to permanent position names.
The character diff is built against the frozen document, so the resulting splice deletes and
inserts by those names when committed to the current document. Concurrent surrounding work
survives; a same-span collision merges as peer work by default while at least one named target
position remains live. If peer work deleted the entire named span, revise refuses rather than
grafting replacement text onto some surviving fallback position.

### Surgical revise — span form

```text
zettel revise --at SPAN --new NEW [--expect EXPECT] [--require-fresh] [-m MESSAGE] <dir>
```

The v1 span token encodes exactly the settled triple: frozen reading, first position name, last
position name. It stores nothing in the record. `--expect` optionally checks the exact frozen text
before writing. A duplicate-match refusal's command can therefore be retried by replacing the
quoted address with one `--at` option.

Empty quoted targets refuse in v1 because they have no unique character names. Insert-at-boundary
is a later span-minting surface, not something this verb guesses.

Blocks containing inline objects or islands also refuse surgical revise in v1. Their displayed
placeholders are readings, not one-to-one writable text positions; whole-block revise remains the
explicit structural door.

### Freshness and idempotence

Default posture is merge. `--require-fresh` instead refuses when a transaction newer than the
reading deleted a named target character, inserted from inside the named target, or applied an
overlapping mark, and names the seats responsible. The freshness check precedes unchanged and
already-applied detection, so an identical peer edit still refuses when freshness was explicitly
required.

Repeating an identical request against the same reading is a successful no-op. The CLI recognises
the already-landed named splice shape, prints `already applied`, echoes the replacement, and writes
no transaction.

Every successful surgical revise prints the text inside the frozen target's permanent boundaries
immediately before the write. On a fresh target this is the frozen text; after a partial-overlap
merge it honestly includes surviving peer text and omits peer-deleted characters. A refusal writes
nothing.

### Anchored append placement

```text
zettel append [--before BLOCK-HANDLE | --after BLOCK-HANDLE] [-m MESSAGE] <dir> <markdown>
```

The two placement flags are mutually exclusive. Bare append retains its deployed meaning: end of
the document. Anchored appends inherit the target block's effective parent when that parent may
contain every top-level inserted block. Incompatible sibling content refuses before writing.
`--before` inserts at the target marker; `--after` inserts after the target's complete projected
subtree, so adding a sibling never cuts a list/container away from its children. Handles are
permanent names, so placement needs no reading token.

When the inherited parent is a list, a compatible Markdown list wrapper is placement sugar rather
than another nested container: bullet Markdown under `list` and ordered Markdown under
`ordered-list` emit their items directly as siblings. Mismatched list kinds still refuse.

If the target is structurally stranded under an identity-less shadow container, placement refuses
rather than minting another block under the dead recorded parent.

### Claimed intent

All CLI verbs that write record transactions accept `-m` / `--message`. A message is a non-empty
single line stored as optional `meta.message` beside the already-claimed time. It labels intent;
ops remain the evidence. Verbs that create two transactions, such as comment-with-first-reply,
stamp both parts of the one CLI act.

## Compatibility

The existing `zettel revise <dir> <block-handle> <markdown>` form remains available for explicit
whole-block and structural replacement. It is not the surgical acceptance path and the help page
leads textual corrections through frozen readings. Structured revise options must precede
`<dir>`; if legacy replacement text begins with the exact spelling of one of those options, the
CLI refuses and explains how to reorder the command instead of treating the option as prose.

Existing flat markdown append remains unchanged. Structured JSON append, batches, pre-minted span
lists, mark editing, and JSON block writes are follow-ups named by the design record, not v1.

## Acceptance gates

1. A one-character correction mints one text character; unchanged neighbours keep their original
   authors and position names. Mutation: replace the named diff with whole-block replacement.
2. A stale reading still lands against its named characters while concurrent insertions survive
   with both seats attributed. Mutation: resolve the quote against the live document.
3. `--require-fresh` refuses that same collision (including overlapping mark-only work), names the
   touching seat, and writes nothing even if the peer already landed the identical replacement.
4. A duplicated quote writes nothing and prints usable span tokens; retrying one token changes only
   the selected occurrence.
5. Repeating the identical request reports `already applied` and appends no file.
6. `append --after` places an approved opening directly below a heading; before/after around a
   container preserve its child structure and sibling parentage; incompatible content beside a
   list item refuses rather than becoming an invalid child, while matching list Markdown adds a
   real sibling item without nesting or splitting the container.
7. `-m` round-trips through the canonical transaction envelope on every CLI write family; multiline
   messages refuse.
8. Unscripted walkthrough: a fresh agent reads JSON, makes a typo fix, hits a planted duplicate,
   and recovers from the refusal text without repository-specific coaching.

## Verification

- Focused Node tests for token parsing, matching, named merge, freshness, idempotence, placement,
  messages, argument boundaries, help examples, and reload.
- Full `tools/zettel-cli` and `tools/collab-proto` suites.
- Workspace typecheck and `git diff --check`.
- A real CLI walkthrough against a temporary `.zettel` record using the built command surface.
