import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { registerCommentIsland } from "@zettel/island-comment";
import { createButler } from "../../butler/src/server.ts";
import { importMarkdown } from "../../md-import/src/import.ts";
import { Client } from "../src/client-core.ts";
import { layoutRail } from "@zettel/marginalia";
import type { TxnFile } from "../src/doc-dir.ts";

// The proof gates of the sneakernet prototype, exercised through a REAL butler instance —
// the actual append-only transport, not an in-memory shortcut.

registerCommentIsland();
const HERE = dirname(fileURLToPath(import.meta.url));

// A realistic corpus: the first-principles import (agent import/md) — the same base the demo
// seeds. Small seed for the precise conversation/anchor gates.
const corpusBase = (): string => importMarkdown(readFileSync(join(HERE, "..", "..", "md-import", "test", "fixtures", "first-principles.md"), "utf8"));
const smallBase = (): string => importMarkdown("# Title\n\nHello world, this is the shared document.");

// Start a real butler on an ephemeral port for ONE test, closing it via t.after so no
// server handle leaks (a leaked listener keeps node:test from draining → the whole run hangs).
const startButler = async (t: TestContext, baseJson: string): Promise<string> => {
  const dir = mkdtempSync(join(tmpdir(), "gate-"));
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), baseJson);
  const server: Server = createButler(dir);
  t.after(() => server.close());
  const port = await new Promise<number>((res) => server.listen(0, () => res((server.address() as AddressInfo).port)));
  // The document's NAME is part of the base URL now: butler serves every route under `/<name>`,
  // and derives that name from the record directory. `B` is used as an opaque base by every caller
  // below (`${B}/txn`, `${B}/txns`), so carrying the name here is the whole change -- the same
  // property that made this migration one join in `edit.ts` rather than one per call site.
  // These fixtures are bare temp dirs rather than `*.zettel`, so the name is the basename as-is.
  return `http://127.0.0.1:${port}/${basename(dir)}`;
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
  const B = await startButler(t, base);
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
  const B = await startButler(t, base);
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
  const B = await startButler(t, base);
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
