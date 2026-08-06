# `zettel init` promises a seat the next command refuses to honour

*Found 2026-08-06 during the margin-editor slice. **Not fixed there** — this is a CLI identity
question, not a margin-editor one. Filed so it stops living in another slice's spec section.*

---

## The claim

`zettel init` stores the seat and says so, in its own success output:

```
zettel init /tmp/…/r.zettel
  seat        : julian-krispel
  txns=1 · positions=1 · digest=sha256:c55649fd9be8ed84
  seat stored : /tmp/…/xdg/zettel/identity.json  (global human default — never inside the
                record, so it cannot travel with it)
```

The file is really written, and it really contains the seat:

```json
{ "seat": "julian-krispel", "chosen": "2026-08-06" }
```

The very next write verb, in the same directory, with the same `XDG_CONFIG_HOME`, refuses:

```
zettel: no agent identity for a write. Pass --agent <name>, set ZETTEL_AGENT, or run
'zettel seat --global <name>' from a terminal to store your human default.
```

Note the shape of the refusal: it advises running the exact command whose stored result it is
declining to read.

## The mechanism

`resolveSeat`'s global-identity arm is gated on the process having a terminal:

- `tools/zettel-cli/src/index.ts:493` — `resolveSeat(dir, ARGV_AGENT, { allowGlobal: process.stdin.isTTY })`
- `tools/zettel-cli/src/seat.ts:220` — `if (opts?.allowGlobal === true) { … }`

So the stored global default is consulted **only from an interactive terminal**. A non-TTY
invocation — a script, a CI step, a test harness, anything driving the CLI through
`spawnSync`/`execFile` — cannot see a seat that `init` told the user it had stored for them.

Whether the TTY gate is right is a real design question (there is a plausible reason for it:
a *human* default should not silently attribute writes in an automated context). What is not
defensible is the pair: `init` announces the store as a durable fact and does not say it will
be ignored the moment there is no terminal. That is a promise at one boundary quietly broken at
another — **ADR 021's shape**.

## Minimal repro

Runnable as written, from the repo root. `$L` is the tsx loader; the harness resolves it the
same way.

```sh
S=$(mktemp -d)
L=$(node --input-type=module -e "import{fileURLToPath}from'node:url';console.log(fileURLToPath(import.meta.resolve('tsx')))")
CLI=tools/zettel-cli/src/index.ts

# 1. Birth the record through the real interactive prompt, answering "Julian Krispel".
( cd "$S" && { sleep 0.4; printf 'Julian Krispel\n'; sleep 0.6; printf '\n'; sleep 0.6; } \
  | ZETTEL_AGENT="" XDG_CONFIG_HOME="$S/xdg" script -q /dev/null \
    node --import "$L" "$OLDPWD/$CLI" init "$S/r.zettel" )

# 2. The seat really is stored.
cat "$S/xdg/zettel/identity.json"        # => {"seat":"julian-krispel","chosen":"…"}

# 3. Any write verb, non-TTY, same XDG_CONFIG_HOME:
( cd "$S" && ZETTEL_AGENT="" XDG_CONFIG_HOME="$S/xdg" \
    node --import "$L" "$OLDPWD/$CLI" comment "$S/r.zettel" <handle> "note" )
# => zettel: no agent identity for a write.
```

`<handle>` is any block handle from `zettel read "$S/r.zettel" --handles` (that verb reads, so
it works).

## The cost, measured

**10 of the 13 newsprint e2e failures** are this, and nothing else. Each dies at a `zettel
append` / `zettel comment` setup line returning status 1, before its own subject is reached:

| File | Line | Verb |
|---|---|---|
| `conversation.e2e.ts` | 81, 394, 455 | `zettel append` |
| `conversation.e2e.ts` | 160, 205, 250, 351, 595 | `zettel comment` |
| `surface.e2e.ts` | 258, 311 | `zettel comment` |

Only `surface.e2e.ts:258` prints the message (it passes stdout/stderr as its assertion
message); the other nine assert a bare `.status`, which is why the mechanism had to be
confirmed by the repro above rather than read off nine stack traces.

The harness cannot work around it: `tools/newsprint/e2e/harness.ts:67-71` deliberately blanks
`ZETTEL_AGENT` and isolates `XDG_CONFIG_HOME`, which is correct for hermetic tests, and calls
the CLI through `spawnSync`, which is inherently non-TTY.

**This is a fixture-coverage hole, not just a red suite.** Those ten gates cover the rail, the
mentions menu, the refusal banner and the object-replacement-glyph regression. While they
cannot run, a green `--project=newsprint` says little about the pane. The margin-editor slice's
own headline gate (`conversation.e2e.ts` whole-scene) is unaffected only because it comments
through the *browser* rather than the CLI.

## Not fixed here, and why

Out of scope for the margin-editor slice. Two directions, both cheap, both someone's call:

1. **Honour the stored seat when it exists**, TTY or not — the file was written by a human
   answering a prompt, and that is a decision a person made.
2. **Keep the gate and tell the truth at `init`** — say the seat will be used from a terminal
   and that scripted invocations need `--agent` or `ZETTEL_AGENT`.

Either closes the promise/refusal gap. Choosing between them is an identity decision, not a
margin-editor one.

## The roadmap row this deserves — BLOCKED

Filing it as a roadmap row is blocked, and re-verified on 2026-08-06 at the end of the slice
rather than assumed: `zettel read docs/roadmap.zettel` still fails with

```
TypeError: Cannot read properties of undefined (reading 'agent')
    at serializePositionId
    at walk (bodyReadings)   ← tools/zettel-cli/src/reading.ts:76
    at cmdRead
```

Cause (owner's diagnosis): the shadow-container merge `096836c`. `bodyReadings` walks
`project(doc).children` and calls `serializePositionId(block.id)` on every node — a `ShadowNode`
has no id, by design. `roadmap.zettel` is precisely the record the shadow fix heals, so it is
the record that crashes. `read`, `find` and `since` all route through `bodyReadings`, so **no
agent can read any record containing a stranded container**, and the CLI is the agents' only
door.

That fix belongs to the shadow slice's ledger. This row lands the moment it does; it is not
worked around here, because absorbing another slice's defect to unblock this slice's paperwork
would hide both.

Verified blocked at `main` = `831a1cc`, with no shadow handling in `tools/zettel-cli/src/reading.ts`.
