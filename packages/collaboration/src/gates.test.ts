import { onTestFinished, test } from "vitest";
import assert from "node:assert/strict";
import { corpus } from "./corpus.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { registerCommentIsland } from "@zettel/island-comment";
import { recordDir, serveOne } from "../../../tools/butler/test/one-record.ts";
import { Client } from "./client-core.ts";
import { layoutRail } from "@zettel/marginalia";
import type { TxnFile } from "./doc-dir.ts";

// The proof gates of the sneakernet prototype, exercised through a REAL record server
// (serveRoots over one record) — the actual append-only transport, not an in-memory shortcut.

registerCommentIsland();

// A realistic corpus: the first-principles import (agent import/md) — the same base the demo
// seeds. Small seed for the precise conversation/anchor gates.
const corpusBase = (): string => corpus("first-principles");
const smallBase = (): string => corpus("title-shared");

// Start a real record server on an ephemeral port for ONE test, closed via onTestFinished so no
// server handle leaks (a leaked listener keeps node:test from draining → the whole run hangs).
// The document's NAME is part of the base URL: the server serves every route under `/<name>`,
// and derives that name from the record directory. `B` is used as an opaque base by every caller
// below (`${B}/txn`, `${B}/txns`), so carrying the name in the base is the whole shape.
const startButler = async (baseJson: string): Promise<string> => {
  const dir = recordDir("gate");
  writeFileSync(join(dir, "base.json"), baseJson);
  const { base, stop } = await serveOne(dir);
  onTestFinished(stop);
  return base;
};

const postTxn = (B: string) => async (f: TxnFile): Promise<void> => {
  const res = await fetch(`${B}/txn?name=${encodeURIComponent(f.name)}`, { method: "POST", body: f.json });
  if (!res.ok && res.status !== 409) throw new Error(`POST ${f.name} -> ${res.status}`);
};
const getFiles = (B: string) => async (): Promise<TxnFile[]> => {
  const body = (await (await fetch(`${B}/txns`)).json()) as { txns: { name: string; content: unknown }[] };
  return body.txns.map((t) => ({ name: t.name, json: JSON.stringify(t.content) }));
};

// ---- Gate: two-agent convergence through the actual transport --------------

test("GATE convergence: two agents exchanging through the butler converge; read order is immaterial", async (t) => {
  const base = corpusBase();
  const B = await startButler(base);
  const post = postTxn(B), pull = getFiles(B);

  const julian = new Client("julian", base);
  const advisor = new Client("advisor/cli", base);

  // both edit concurrently and POST to the butler
  await post(julian.insertText(1, "★ ", "test"));
  await post(advisor.comment(1, 6, "test").file);
  await post(julian.insertText(1, "☆ ", "test"));

  // each pulls the full set and integrates → identical documents
  const files = await pull();
  julian.integrate(files);
  advisor.integrate(files);
  assert.equal(julian.digest(), advisor.digest(), "the two agents converge");

  // and the §3 property: integrating the same files in any order yields identical bytes
  const forward = new Client("obs", base); forward.integrate(files);
  const reversed = new Client("obs", base); reversed.integrate([...files].reverse());
  assert.equal(forward.digest(), reversed.digest(), "read order is immaterial");
  assert.equal(forward.digest(), julian.digest());
});

// ---- Gate: comment-anchor survives; the rail still places the card ---------

test("GATE anchor survival: heavy edits incl. deletion keep the thread resolvable + placeable", async (t) => {
  const base = smallBase();
  const B = await startButler(base);
  const post = postTxn(B);
  const julian = new Client("julian", base);

  const { file, handle } = julian.comment(1, 6, "test"); // "Title" heading text
  await post(file);
  assert.ok(julian.threads()[0]!.anchorText.length > 0);

  // hammer the doc: insert around, then delete the commented span itself
  await post(julian.insertText(julian.positionCount(), " …appended", "test"));
  const anchor0 = julian.threads()[0]!.anchor!;
  await post(julian.deleteRange(anchor0.from, anchor0.to - anchor0.from, "test"));

  const thread = julian.threads()[0]!;
  assert.equal(thread.handle, handle);
  assert.notEqual(thread.anchor, null, "anchor still resolves to the collapse point");

  // the rail can still place a card for it (layout is total over any anchorY)
  const placed = layoutRail([{ id: handle, anchorY: thread.anchor!.from, height: 80 }], 12);
  assert.equal(placed.length, 1);
  assert.equal(placed[0]!.id, handle);
});

// ---- Gate: the first recorded conversation, through the butler -------------

test("GATE first-conversation: julian comments, advisor replies, julian replies — all through the butler, correctly attributed", async (t) => {
  const base = smallBase();
  const B = await startButler(base);
  const post = postTxn(B), pull = getFiles(B);

  const julian = new Client("julian", base);
  const advisor = new Client("advisor/cli", base);

  // julian comments
  const { file: cf, handle } = julian.comment(1, 6, "test");
  await post(cf);

  // advisor pulls, sees the thread, replies
  advisor.integrate(await pull());
  assert.equal(advisor.threads().length, 1);
  await post(advisor.replyMarkdown(handle, "The record proves who said it.", "test"));

  // julian pulls the reply and replies back
  julian.integrate(await pull());
  await post(julian.replyMarkdown(handle, "And survives every edit around it.", "test"));

  // a fresh reader loads the whole conversation from the butler
  const reader = new Client("reader", base);
  reader.integrate(await pull());
  const thread = reader.threads()[0]!;
  // Reply now also carries `handle` (the reply block's react target) and `reactions`
  // (empty here — no reactions were filed); assert those separately from author/text.
  assert.deepEqual(
    thread.replies.map((r) => ({ author: r.author, text: r.text })),
    [
      { author: "advisor/cli", text: "The record proves who said it." },
      { author: "julian", text: "And survives every edit around it." },
    ],
  );
  for (const r of thread.replies) {
    assert.equal(typeof r.handle, "string");
    assert.deepEqual(r.reactions, []);
  }
});
