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
| `GET /txns?since=<name>` | `{ txns: [{ name, content }, …] }` — only files whose name sorts after `<name>`. Omit `since` for all. |
| `POST /txn?name=<agent>.<range>.json` | Append-only write of the raw request body. `201` on success; **`409` if the name already exists** (never overwritten); `400` for a malformed or path-escaping name. |
| `GET /events` | SSE. Emits `event: txn` / `data: <name>` when a new txn file appears (via an `fs` watcher), so a browser sees the advisor's writes live. |

`since` ordering and the `/doc` txn order are filename-lexicographic — a convenience for clients, never a correctness dependency.

## Run it

```sh
node src/index.ts <docDir> [port]     # or: npm start -- <docDir> [port]
PORT=8080 node src/index.ts ./doc.zettel
```

No dependencies. Requires Node ≥ 22.18 (native TypeScript type-stripping).

## Test

```sh
npm test        # node --test against real tmp directories
```

Covers: `/doc` bundling + ordering, missing `base.json`, append, verbatim bytes, **reject-overwrite (409)**, filename validation + traversal rejection, `since` filtering, and SSE emission on a new file.
