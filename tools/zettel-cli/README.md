# zettel-cli

The advisor's headless CLI — model + projection only, no DOM, no editor. Consumer-zero for the collaboration core: it reads a doc **directory** from disk, projects it, and appends txn files as agent **`advisor/cli`**. Writing into the same directory the butler serves is how the advisor's turns reach Julian's browser live.

```sh
node --import tsx src/index.ts <verb> <dir> …     # or: npm run zettel -- <verb> <dir> …

zettel read <dir> [--authors] [--comments]   # integrate all, print the reading
zettel comment <dir> <block-handle> <text>   # comment a block + first reply
zettel reply   <dir> <thread-handle> <text>  # append a reply to a thread
zettel resolve <dir> <thread-handle>         # resolve a thread (LWW)
zettel stat    <dir>                          # growth instrumentation (JSON)
```

- **`read`** projects the integrated doc to text. `--authors` prefixes each block with its insertion author; `--comments` lists every thread with its anchor text and attributed replies.
- **`comment` / `reply` / `resolve`** append new txn files (`advisor/cli.<range>.json`) to `<dir>/txns/` — append-only, never overwriting. Block/thread handles are ADR-014 tokens (`serializePositionId`).
- **`stat`** prints one JSON object per run — a longitudinal, parseable dataset:
  `{ docBytes, runs, atoms, runsPer1000Atoms, markOps, txnFiles, loadMs }`. `runsPer1000Atoms` is the fragmentation metric (runs per 1000 full-space atoms).

Runs under `tsx` (the model's internal `.js` specifiers need a loader). Depends on `@zettel/model` + `@zettel/projection` + `@zettel/island-comment` and the shared collaboration core in `../collab-proto/src` (client-core, comments, doc-dir).

## Test

```sh
npm test        # spawns the CLI against tmp dirs: read, stat, comment→reply, resolve
```
