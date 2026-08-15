// tools/collab-proto/web/doors.ts
//
// meta.door for this surface's five write paths (structured-writes-v2, Task 6 fix round 1).
// This page (main.ts) was the one live browser surface the original Task 6 sweep missed --
// tools/newsprint/web stamps its ten doors, tools/zettel-cli stamps its CLI doors, but this
// one posted five kinds of transaction with no door at all. "No door means pre-instrument" is
// the whole point of the additive field (see tools/newsprint/web/writes.ts's own header
// comment); a live unstamped surface makes that read "pre-instrument OR here", which is
// exactly the ambiguity the design exists to remove.
//
// Pulled out into their own module, rather than stamped inline in main.ts, so they are
// unit-testable without a DOM: main.ts runs `registerCommentIsland()`, reads `location.search`,
// and touches `document`/`fetch`/`EventSource` at module top level (its own header comment says
// "this page owns the doc + transaction pipeline"), so nothing defined there is importable from
// a plain node:test file -- exactly why this package's other tests (e.g.
// test/sibling-order-live.test.ts) already drive `Client` directly rather than importing
// main.ts. Each function here takes the same arguments its main.ts call site already had and
// returns the same shape `Client`'s own method returns, just with `meta.door` stamped in.
//
// Same decode-patch-reencode shape as tools/newsprint/web/writes.ts's `withDoor`: every one of
// `Client`'s verbs (replyMarkdown, resolve, insertText, deleteRange, comment) mints AND
// serializes in one call, inside client-core.ts, so there is no bare `Transaction` in hand here
// to stamp before the file is built -- only an already-built `{name, json}` to patch before
// `post()` (main.ts) ever sees it.
//
// GRANULARITY: five call sites, five doors -- reply, resolve, insert, delete, comment are five
// genuinely distinct `Client` methods (not the same mechanism reached two ways), so the "fine
// grain only where the mechanism distinguishes" rule reads the same way here as it did for
// newsprint's eight writer verbs. A flat `editor/collab-proto` was the other option the owner's
// ruling allowed; not chosen here because nothing about this file makes the split awkward -- it
// is exactly as mechanical as newsprint's own per-verb split, just five call sites instead of
// eight.
import type { Client } from "../src/client-core.ts";
import type { TxnFile } from "../src/doc-dir.ts";
import { txnFromJson, txnToJson } from "../src/txn-io.ts";

const withDoor = (file: TxnFile, door: string): TxnFile => {
  const env = txnFromJson(file.json);
  const meta = { ...env.meta, door };
  return { name: file.name, json: txnToJson({ ...env, meta }) };
};

export const replyWithDoor = (client: Client, handle: string, markdown: string, time?: number): TxnFile =>
  withDoor(client.replyMarkdown(handle, markdown, time), "editor/collab-proto/reply");

export const resolveWithDoor = (client: Client, handle: string, time?: number): TxnFile =>
  withDoor(client.resolve(handle, time), "editor/collab-proto/resolve");

export const insertTextWithDoor = (client: Client, offset: number, s: string, time?: number): TxnFile =>
  withDoor(client.insertText(offset, s, time), "editor/collab-proto/insert");

export const deleteRangeWithDoor = (client: Client, offset: number, count: number, time?: number): TxnFile =>
  withDoor(client.deleteRange(offset, count, time), "editor/collab-proto/delete");

export const commentWithDoor = (
  client: Client, from: number, to: number, time?: number,
): { file: TxnFile; handle: string } => {
  const { file, handle } = client.comment(from, to, time);
  return { file: withDoor(file, "editor/collab-proto/comment"), handle };
};
