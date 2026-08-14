# `zettel init` names the record, or refuses

**Date:** 2026-08-14 · **Status:** design, approved in brainstorm · **Surface:** `tools/zettel-cli`

## The problem

A record directory is servable only if `scan()` finds it, and `scan()` finds a directory when it
is named `*.zettel` and holds a `base.json` (`tools/zettel-cli/src/shelf.ts:139`, `:204-209`).
Nothing at birth enforces the first half: `cmdInit` (`src/init.ts:24`) writes `base.json` into
whatever path it is handed and never looks at the name. So `zettel init plainbox` succeeds, every
CLI verb works against it — `read`, `append`, `comment` all reach the record through `readDir`,
which asks only for `base.json` (`src/doc-io.ts:14`) — and then `zettel edit` cannot open it,
because the server that serves documents has never heard of it. Verified 2026-08-14 against
`zettel 0.14.1 (505343b)`: `init` → `append` → `read` all succeeded on a suffixless directory.

The failure is silent, it is discovered late (at the moment someone wants the editor), and the
remedy — rename the directory — is unavailable to anyone who does not know the shelf rule exists.

## Decisions

1. **`init` corrects an omitted suffix** rather than refusing it. `zettel init plainbox` creates
   `plainbox.zettel/` and says so in the receipt.
2. **`init` refuses a name it cannot correct into a servable one**, creating nothing.
3. **Every other verb is unchanged.** They keep working on any directory holding a `base.json`,
   suffix or no suffix, silently.
4. **The rule is birth-only. There is no migration.** A directory that already lacks the suffix
   stays exactly as invisible to `scan()` as it is today; nothing renames it and nothing warns
   about it. After this lands, the population of unservable records stops growing.

## The rule

`recordDirName()` lives in `shelf.ts`, beside `RECORD_SUFFIX` (`:139`) and `prunes` (`:154`) —
the two mechanisms every clause of it derives from, so the derivation is readable from the rule.
It returns a discriminated union rather than throwing, following `resolve()` in the same module
(`{kind: "one" | "ambiguous" | "unknown"}`, consumed at `edit.ts:141`):

```ts
export type RecordName =
  | { readonly kind: "ok"; readonly path: string; readonly corrected: boolean }
  | { readonly kind: "refused"; readonly reason: string };

export const recordDirName = (typed: string): RecordName
```

### Correct first, then validate the corrected name

The order is the design. Every check runs against the name that will be **created**, not the one
that was **typed**; the typed string is kept only so a refusal can quote it back.

1. Strip trailing slashes.
2. Append `.zettel` to the basename unless it already ends in exactly that.
3. Validate the corrected basename: non-empty, does not begin with `.`, ends in exactly `.zettel`.

That closes a class instead of enumerating members. `zettel init /` has an empty basename, which
corrects to `.zettel`, which begins with a dot and is refused. `.` and `..` correct to `..zettel`
and are refused the same way. Neither needed its own case, and neither will the next input nobody
has thought of.

**Correction operates on the typed string, never on a resolved one.** `resolve(".")` is the
current working directory, so appending to *that* would create a record **beside** the cwd while
looking like it created one inside it — a silent reinterpretation of the argument. Resolution
appears in this rule exactly once, and only to feed a check (below), never to build the path that
gets created.

### The refusals

| Corrected name | Refusal | Cause |
| --- | --- | --- |
| empty basename (`/`, `""`) | *"that names no record — `zettel init <name>`"* | there is no name to correct |
| begins with `.` (`.`, `..`, `.notes`) | *"`scan()` skips dot-named directories, so this record could never be served"* | `prunes` (`shelf.ts:154`) |
| case-variant suffix (`Foo.ZETTEL`) | *"records end in `.zettel` exactly — did you mean `Foo.zettel`?"* | `scan()` matches `endsWith(".zettel")`, case-sensitively |
| double suffix (`Foo.zettel.zettel`) | *"a record directory ends in `.zettel` once, and this ends in it twice — did you mean `Foo.zettel`?"* | `candidatesFor`/`resolve()` each strip exactly one `.zettel` (`shelf.ts:47`, `:114`) |
| a `.zettel` ancestor (`docs.zettel/notes`) | *"a record cannot live inside another record — `scan()` never descends into one"* | `shelf.ts:204-209` |

**One predicate can serve two causes; the message is chosen by cause.** The empty basename and
the dot-named basename are both caught by "does not begin with `.`", because `"" + ".zettel"`
begins with a dot. But a caller who typed `/` did not type a dot, and a sentence about pruned
dot-directories would be true of the corrected name and baffling about theirs. They get their own
reason string.

**The case-variant check is the one check on the typed input, deliberately.** `Foo.ZETTEL`
corrects to `Foo.ZETTEL.zettel`, which *passes* every result check — non-empty, no leading dot,
exact suffix — and would be created and served. Result validation genuinely cannot catch it, so
the input check stays. The reason to refuse rather than accept the double suffix is the
filesystem, not taste: macOS is case-insensitive by default, so `Foo.ZETTEL` and `Foo.zettel` are
**one directory on disk** while being two different strings to `scan()`'s `endsWith`. Appending
would mint a name the filesystem equates with a servable record and `scan()` does not match.
Refusing never constructs the ambiguity.

**The double-suffix check is a second check on the typed input, for the same reason as the
case-variant one beside it.** A basename that already ends in `.zettel` is accepted **verbatim**
below — that is the pass-through half of "append only when it doesn't already end in the
suffix" — and one that already ends in it *twice* passes that unchanged. Result validation cannot
catch it either: non-empty, no leading dot, ends in exactly `.zettel` are all true of
`Foo.zettel.zettel`. Left unrefused, the record would be born, `scan()` would find it, and the
shelf could never name it — `candidatesFor` (`shelf.ts:47`) and `resolve()` (`shelf.ts:114`) each
strip exactly **one** `.zettel`, so the shelf name comes out one suffix shorter than the directory
name, and no query built from the directory name reaches it. Refusing never constructs the
ambiguity.

**Nesting is checked against real paths, because `scan()` uses real paths.** `resolve()` is
lexical and never touches the filesystem; `scan()` realpaths its roots (`shelf.ts:184`). A cwd
reached through a symlink into a record directory would pass a lexical check and be inside a
record from `scan()`'s point of view — the two-rules-disagree failure this whole change exists to
close, rebuilt inside the rule. So the check realpaths the **nearest existing ancestor** of the
corrected path (the target itself does not exist yet), then tests the segments of that realpath
plus any not-yet-existing segments between it and the corrected parent. Resolution here is safe
because it feeds a check and never the created path — and it is load-bearing: it is the only
thing that catches `zettel init notes` typed while the cwd is already inside a record directory.

### Two scope notes that must sit at the rule, not only here

These look inconsistent and are not, and a later reader will unify them and reopen nesting unless
the judgement is written where the code is:

- **The dot rule is basename-only.** A dot-named *ancestor* is fine, because `prunes` applies to
  what is found **below** a root and an explicitly configured root is exempt (`shelf.ts:150-153`)
  — `zettel roots add ~/.notes` is a supported configuration, and `init` has no business
  overruling it.
- **The `.zettel` rule is ancestor-wide**, even though a record directory handed to `roots add`
  becomes a root that `scan()` *does* walk into (observed 2026-08-14 while probing this design).
  The difference is not mechanism, it is a judgement about which configurations deserve support:
  a dot-directory as a root is sane, a record directory as a root is pathological.

### Call site

`cmdInit` calls `recordDirName` as its first act and throws `reason` on refusal. The reason
string carries no `zettel: ` prefix — `index.ts`'s top-level handler adds one, and two reads as a
stutter (`edit.ts:52`). Everything downstream uses the corrected path: the not-empty check, the
`mkdirSync`, the receipt. So a populated `plainbox.zettel/` is refused by its real name.

The receipt gains one line, only when correction occurred:

```
zettel init /path/plainbox.zettel
  seat        : agent/probe-01
  named       : you typed 'plainbox' — records are '*.zettel', so this is 'plainbox.zettel'
  txns=1 · positions=1 · digest=sha256:…
```

## Symmetry with the open verbs

`init` will accept a bare `plainbox`. No open verb will: they all take a **filesystem path** and
require a `base.json` at it — `readDir` (`doc-io.ts:14`), `edit` before it ever consults the shelf
(`edit.ts:125`), `watch` (`watch/index.ts:477`). `resolve()`'s suffix-tolerant query
normalization (`shelf.ts:114`) lives in the shelf-*name* space (butler routes, and edit's
path→name lookup); it is not a door for `<dir>` arguments. Left alone, the CLI would teach a name
at birth that it refuses at open, and the first person to hit it would be someone following the
new help sentence.

### What the name space tolerates, and whether it agrees

Closing the path side is only half the premise. If `resolve()`'s normalization accepted a name
`recordDirName` refuses, birth and discovery would disagree on the other axis. Probed 2026-08-14
against a shelf of `/r/Foo.zettel` and `/r/notes.zettel`:

| query | result |
| --- | --- |
| `Foo`, `Foo.zettel`, `Foo.zettel/`, `notes/` | `one` |
| `Foo.ZETTEL` | `unknown` |
| `Notes` | `unknown` |
| `./notes` | `unknown` |
| `""` | `unknown` |

**They agree.** The normalization tolerates trailing slashes and one exact `.zettel`
(`shelf.ts:114`), and candidate names are built with `basename(seg, ".zettel")` — also exact
(`shelf.ts:47`) — into a `Map`, which is case-sensitive. So a case variant is refused at birth and
`unknown` at open; a dot-named or nested record is unshelvable and therefore `unknown`; an empty
query is `unknown`. Every name `recordDirName` refuses is a name the shelf cannot resolve.

One divergence exists, and it **was** reachable: `resolve()` strips only **one** `.zettel`
(`shelf.ts:114`), so a directory named `Foo.zettel.zettel` shelves as `Foo.zettel`. The reasoning
above — "`recordDirName` cannot mint that input, it appends only when the basename does not
already end in the suffix" — covers the *append* path and forgets the *pass-through* one: a
basename that already ends in `.zettel` is accepted verbatim, including one ending in
`.zettel.zettel`. Reproduced 2026-08-14: the record is born, `scan()` finds it, and
`candidatesFor` strips one `.zettel` while `resolve()` strips another when normalizing a query —
the document's shelf name `Foo.zettel` resolves to `unknown`, butler 404s on `/Foo.zettel/`, and
`zettel edit` misdirects the caller to start a server that is already running. **Closed, not
noted:** `recordDirName` now refuses a basename whose corrected form, with one `.zettel` stripped,
still ends in `.zettel` (the double-suffix row above). Birth and discovery agree on this axis for
the same reason they agree on every other row in the table: every name `recordDirName` refuses is
a name the shelf cannot resolve.

**Fix: the refusal names the door.** At those three user-typed sites, when `<typed>.zettel` exists
and holds a `base.json`, the message says so:

```
zettel: no base.json in /path/plainbox — did you mean /path/plainbox.zettel?
```

No substitution and no fallback — the verb still refuses, exactly as it does today. It is the
same refuse-and-name-the-remedy idiom as the retired-flag and off-shelf-edit messages
(`edit.ts:54`, `:141`). Butler's 404 (`tools/butler/src/server.ts:97`) is **not** in this set: it
reports on a directory the server resolved itself, not on a path a person typed.

## Gates

**The property, two arms** — `tools/zettel-cli/test/init-names-record.test.ts`. Either arm alone
is satisfiable by a broken rule; the pair is what pins "birth and discovery are one rule":

- **Positive:** `cmdInit(join(root, "plainbox"))`, then `scan([root]).docs` contains
  `<root>/plainbox.zettel`.
- **Negative:** a hand-built `base.json` in a bare `<root>/plainbox2/`, bypassing `init`, is **not**
  in `scan([root]).docs` — and not in `.malformed` either, so "found but broken" cannot pass for
  "not found".

Both arms compare `realpathSync`'d paths: `scan()` realpaths its roots, so a `mkdtemp` root under
`/var` comes back as `/private/var` and a naive comparison false-reds on macOS.

**The refusal table, asserted per case, on the reason string.** A table-driven unit test over
`recordDirName` (pure, no filesystem) covering every refusal row and every correction. Asserted
**per case, not aggregated**: an aggregating table keeps passing when one row goes dead, and would
certify that most of the rule works. Each row asserts **which reason came back**, not merely that
something was refused — otherwise the "one predicate can serve two causes" paragraph is ungated,
and an implementation that answers `/` with the dot-directory message passes every test here.

**The did-you-mean clause, per site and both ways.** The symmetry fix introduces new user-facing
text at three sites, so it gets three cases plus the arm that keeps it contained:

- **Positive, once per site** (`readDir` via `zettel read`, `cmdEdit`, `watch`): `<typed>` holds no
  `base.json`, `<typed>.zettel` exists and holds one — the refusal names `<typed>.zettel`.
- **Negative:** `<typed>.zettel` does not exist — the message is byte-identical to today's. This is
  the arm that matters more: it stops the clause leaking into every ordinary "no base.json"
  refusal, which is the failure a positive-only test would ship.

**Refusal leaves the filesystem byte-identical**, asserted at the two layers that own the two
halves of the claim. "Creates nothing" is `cmdInit`'s: for each refusal, `assert.throws`, then a
**recursive** `readdirSync(root, {recursive: true})` deep-equals the pre-call listing — no
directory, no partial `base.json`, no `txns/`, and nothing landing inside an existing parent.
"Exits non-zero" is `index.ts`'s: one spawned end-to-end case asserting a non-zero status and the
reason on stderr. Structurally the refusal precedes any write, because `recordDirName` is
`cmdInit`'s first act and `mkdirSync` is downstream of it; the gate is what keeps that true after
someone reorders the function.

**Liveness, run and recorded rather than assumed.** Each mutation must red the named gate **and
only it**:

| Mutation | Must red | Must stay green |
| --- | --- | --- |
| delete the append in `recordDirName` | positive arm | negative arm |
| broaden `scan()` to match any directory | negative arm | positive arm |
| delete the case-variant check | the case-variant row | every other row |
| delete the double-suffix check | the double-suffix rows | every other row |
| delete the nesting check | the nesting rows | every other row |
| move `recordDirName` below `mkdirSync` | refusal-leaves-nothing | the refusal reasons |
| collapse the empty-basename reason into the dot reason | the empty-basename row | every other row |
| delete the did-you-mean clause | the three symmetry positives | the symmetry negative, and every other refusal |

## Blast radius

**Method, so the claim can be re-run rather than believed.** The census is

```
grep -rnE '(cmdInit\(|\["init",|\["init"\])' tools/zettel-cli/test --include='*.ts'
```

which finds **86 `init` call sites across 35 files**. Resolving each site's `<dir>` expression back
to its definition leaves **five files** whose target lacks the suffix; every other site already
types it.

A first pass over this — spot-checking variable definitions in the files a `head`-limited grep
happened to show — reported *three*. It missed `read-markdown.test.ts:42` and
`revise-adopts-children.test.ts:110`, both of which init `.../record`. That is the difference
between a sample wearing an enumeration's clothes and an enumeration, and it is why the command is
written down here.

The five, each fixed by appending `.zettel` at the site or in its one-line helper:

- `init.test.ts:11` (`tmp()`)
- `init-reload-continue.test.ts:15` (`tmp()`)
- `init-zero-run.test.ts:22` (`tmp()`)
- `read-markdown.test.ts:42` (`freshRecord()`)
- `revise-adopts-children.test.ts:110`

**`init.test.ts:26-34` (G-B2) needs two tests, not one re-point.** It writes a sentinel into `dir`
and asserts `cmdInit` throws `/not empty/`. Under correction, `dir.zettel` is a different, empty
directory, so init succeeds and the assertion fails loudly. Re-pointing it at a `.zettel`
directory preserves its claim — but the scenario it used to occupy is exactly the new behaviour:
**a populated non-record directory beside a free corrected name, where init now succeeds.**
Re-pointing alone moves the only witness out of the way of the change. So:

- **G-B2, re-pointed:** non-empty *corrected* target → refuses `/not empty/`, filesystem unchanged.
- **G-B2b, new sibling:** populated `plainbox/` that is not a record, corrected name free → init
  **succeeds**, the record lands at `plainbox.zettel`, the `named :` line appears, and `plainbox/`
  is untouched.

## Version, changelog, help

**`0.14.1` → `0.15.0`, minor, with a `CHANGELOG.md` entry in the same commit.** By the novelty
test in `AGENTS.md` this is not a close call: `zettel init plainbox` now means something different
from what it meant last week, there is a new `named :` receipt line, and there are five refusals
that did not exist. A reader of the help text has something to unlearn. `test/version.test.ts`
fails if the newest entry is not the manifest's version, or has no bullets.

`init`'s help description (`help.ts:102`) gains a sentence stating the naming rule. **The shipped
Example stays `zettel init thesis.zettel`.** Writing it as `zettel init thesis` to gate correction
end-to-end is not the free win it appears to be: `help-examples.test.ts:162` substitutes on the
literal token `"thesis.zettel"`, so a bare `thesis` would go unsubstituted, run against the CLI
directory's cwd, and drop a `thesis.zettel` into the repo — and the `EXAMPLE_PLACEHOLDERS` guard
(`:187-193`) would need a second token taught to it first. Correction is gated in
`init-names-record.test.ts`, where it belongs.

## Out of scope, deliberately

- **`tools/homepage/src/extract.ts:109` and `tools/md-import`** also write a `base.json`, but to a
  path their caller names — `extract` to the fixed `site/homepage.zettel`. This rule governs the
  place a **person types a record's name**, which is the CLI's birth verb. Their omission is a
  decision, not an oversight.
- **Migration.** See decision 4 above.
- **Any change to how the open verbs resolve `<dir>`.** They take paths; they keep taking paths.
  The only change on that surface is the wording of a refusal that already exists.

## Named follow-up, deliberately not in this slice

**A one-line notice from `read`/`append` when the target is a `base.json` outside a `.zettel`
directory.** This spec's problem statement opens with a failure discovered late — at the moment
someone wants the editor — and decision 4 leaves that exactly as true for every record that
already exists. The population stops growing and stays invisible. A single line at the moment
someone touches such a record would close it at near-zero cost, and it is not a migration:
nothing gets renamed, nothing gets refused.

It is out of **this** slice because decision 3 buys the zero-blast-radius property that lets the
rule land without touching the read path at all, and because a line printed on every invocation
against an old record is a wording decision that deserves its own look. Named here so the silence
is a decision rather than an omission.
