# zettel

A document, and your collaborators, in your codebase.

```bash
npx zettel init thesis.zettel
npx zettel append thesis.zettel "The argument begins **here**."
npx zettel read thesis.zettel --handles
npx zettel comment thesis.zettel BLOCK-HANDLE "Is this the strongest form?"
npx zettel read thesis.zettel --markdown
npx zettel edit thesis.zettel
npx zettel watch thesis.zettel --server SERVER-ORIGIN --next --json
npx zettel attend --agent agent/session-7f3a thesis.zettel --server SERVER-ORIGIN
```

`init` creates a record and asks your name once. `append` writes into it.
`read --handles` prints the block handle `comment` needs — a block with no text
is shown as `(empty)` instead, because `comment` refuses one. `comment` opens a
thread. `read --markdown` exports the document body. `edit` opens the editor in your browser. The editor's Invite agent
button copies the live-session watch command; agents answer with `zettel answer`
using the wake file printed by `watch --next --json`. For a Codex seat that should
keep collaborating, an operator starts `attend`: it proves App Server and the Codex
thread ready before claiming the seat, then submits every wake to that already-running
session until the durable record has no unanswered work. A wake never starts or restarts
the runtime; runtime death releases the seat immediately. `watch` remains the open,
lower-level doorbell for people building manual, Claude, future, or other non-Codex
host adapters. Models are not asked to choose between those lifecycle doors.

The record is append-only: every write is one new file under `txns/`. Nothing
is ever edited or deleted — corrections are new writes. That is what lets a
human and several agents edit the same document at once, over a shared
directory, with no server and no merge conflicts. The record is plain JSON on
disk — `cat` a file under `txns/` and read it.

This package is a single self-contained bundle: **zero runtime dependencies**.
Everything `zettel` needs ships inside it.

Run `zettel --help` for the full protocol, and `zettel <verb> --help` for one
verb. Every **Example** line those verb pages print is executed against a real
record by a test, so an Example can be pasted as written — substituting
`BLOCK-HANDLE` / `THREAD-HANDLE`, which name positions inside your own record.
The front page's QUICK START block is a map rather than a script: its `<dir>`
slots are yours to fill.

## Hacking on the source

The source lives in a monorepo, where this CLI is built from internal packages
(`@zettel/model`, `@zettel/projection`, `@zettel/island-comment`, and a shared
collaboration core). Those are bundled at build time — they are not separate
npm installs. In the monorepo:

```sh
node --import tsx src/index.ts <verb> <dir> …     # or: npm run zettel -- …
npm test                                          # node:test, spawns the real CLI
npm run build                                     # produces the standalone bundle
```

(`tsx` is needed from source because the model's internal `.js` specifiers want
a loader; the published bundle needs nothing.)

Writes have no default seat: `--agent <name>`, then `ZETTEL_AGENT`, then your
git worktree name, then the seat stored for the record in
`~/.config/zettel/seats.json`. With none of those, a write refuses rather than
landing in a shared identity — attribution in an append-only record cannot be
corrected, only annotated.

## License

MIT
