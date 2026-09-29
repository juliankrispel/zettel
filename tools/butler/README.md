# The file butler

A ~200-line node server with **no opinions**. It delivers a Zettel document directory over HTTP so a browser (which cannot append files) can read and grow it.

## The one design rule

> **This process never reads an edit.** It moves opaque JSON files — it never parses, merges, transforms, or validates document content. All convergence is client-side, in the model.

`GET /doc` and `GET /txns` splice on-disk file **bytes verbatim** into the response envelope; `POST /txn` writes the request body **verbatim**. The butler parses nothing but filenames. Swap `fs` for a websocket and the trust model is unchanged — this is the dumb relay's dumbest ancestor, on purpose.

## A document is a directory

```
doc.zettel/
  base.json            # a serialized Doc snapshot (canonical, ADR 015 v1)
  txns/
    julian.0-4.json          # one file per transaction batch
    advisor/sess-1.0-9.json  # agent ids may be namespaced with "/"
```

Filenames are `<agent>.<counter-range>.json`. Agent-owned counter spaces mean names never collide, so the directory **cannot conflict** and files are **only ever added, never edited**. Read order is immaterial — the model converges regardless (see `docs/sneakernet-collab.md` §3).

## Endpoints

| Method & path | Behaviour |
|---|---|
| `GET /doc` | `{ base, txns: [{ name, content }, …] }` — the base body plus every txn file, ordered by name. `404` if `base.json` is absent. |
| `GET /txns` | `{ txns: [{ name, content }, …] }` — every txn file. A `since` parameter is **refused with 400**: it compared filenames, which is neither causal nor arrival order (row 171). |
| `POST /txn?name=<agent>.<range>.json` | Append-only write of the raw request body. `201` on success; **`409` if the name already exists** (never overwritten); `400` for a malformed or path-escaping name. |
| `GET /events` | SSE. Emits `event: txn` / `data: <name>` when a new txn file appears (via an `fs` watcher), so a browser sees the advisor's writes live. |

`/doc` and `/txns` are ordered by filename, which is neither causal nor arrival order: `julian.10-12.json` sorts BEFORE `julian.5-7.json`. Never derive a cursor from it — select by an explicit set of `{agent, range}` identities, or resume a live stream from `/events?since=<seq>`, which is host-assigned arrival order.

## Run it

There is no standalone butler process any more (row 73 retired the one-process-per-document
launcher). `zettel serve` starts the ONE server per person, which serves every record under your
configured roots at `/<name>/` through `serveRoots` (`src/serve.ts`); the per-record machinery
above lives in `createRecord` (`src/server.ts`) and is unchanged.

No dependencies. Requires Node ≥ 22.18 (native TypeScript type-stripping).

### Idle

`serveRoots` accepts an in-process `idleExit` option (`src/idle.ts`). "Idle" means no connected
SSE clients, not no recent requests: one-shot POSTs like `/working` are fire-and-forget and must
not extend a life; a reader's open page, or an agent parked on `zettel_wait`, holds a real SSE
connection and therefore counts.

## Test

```sh
npm test        # node --test against real tmp directories
```

Covers: `/doc` bundling + ordering, missing `base.json`, append, verbatim bytes, **reject-overwrite (409)**, filename validation + traversal rejection, `since` refusal, and SSE emission on a new file.
