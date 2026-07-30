# zettel

A document, and your collaborators, in your codebase.

```bash
npx zettel init thesis.zettel
npx zettel append thesis.zettel "The argument begins **here**."
npx zettel read thesis.zettel --handles
npx zettel comment thesis.zettel BLOCK-HANDLE "Is this the strongest form?"
npx zettel edit thesis.zettel
npx zettel summon thesis.zettel THREAD-HANDLE
```

`init` creates a record and asks your name once. `append` writes into it.
`read --handles` prints the block handle `comment` needs — a block with no text
is shown as `(empty)` instead, because `comment` refuses one. `comment` opens a
thread. `edit` opens the editor in your browser; the editor is TEXT ONLY in this
milestone, so threads are opened and answered from the CLI. `summon` prints one
paste-ready line that hands a thread to an agent — `THREAD-HANDLE` is a
placeholder; `zettel read <dir> --comments` prints the real ones.

The record is append-only: every write is one new file under `txns/`. Nothing
is ever edited or deleted — corrections are new writes. That is what lets a
human and several agents edit the same document at once, over a shared
directory, with no server and no merge conflicts.

Run `zettel --help` for the full protocol, and `zettel <verb> --help` for one
verb. Every **Example** line those verb pages print is executed against a real
record by a test, so an Example can be pasted as written — substituting
`BLOCK-HANDLE` / `THREAD-HANDLE`, which name positions inside your own record.
The front page's QUICK START block is a map rather than a script: its `<dir>`
slots are yours to fill.

## Developing in this repo

```sh
node --import tsx src/index.ts <verb> <dir> …     # or: npm run zettel -- …
npm test                                          # node:test, spawns the real CLI
```

Runs under `tsx` from source (the model's internal `.js` specifiers need a
loader); `npm run build` produces the standalone bundle the package ships.
Depends on `@zettel/model` + `@zettel/projection` + `@zettel/island-comment`
and the shared collaboration core in `../collab-proto/src` (client-core,
comments, doc-dir).

Writes have no default seat: `--agent <name>`, then `ZETTEL_AGENT`, then your
git worktree name, then the seat stored for the record in
`~/.config/zettel/seats.json`. With none of those, a write refuses rather than
landing in a shared identity — attribution in an append-only record cannot be
corrected, only annotated.
