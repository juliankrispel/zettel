import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, text, pid, serialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { loadDoc, docDigest, type TxnFile } from "../src/doc-dir.ts";

registerCommentIsland(); // the comment-thread island must be registered for island ops to apply

const seedBase = (): string =>
  serialize(doc(marker(pid("import/md", 0), "paragraph"), text(pid("import/md", 1), "Hello world")));

test("two clients converge to identical digests after exchanging txn files", () => {
  const base = seedBase();
  const julian = new Client("julian", base);
  const advisor = new Client("advisor/cli", base);

  const a = julian.insertText(11, "!", "test"); // "Hello world!"
  const b = advisor.insertText(0, "X", "test"); // "XHello world"

  advisor.integrate([a]);
  julian.integrate([b]);

  assert.equal(julian.digest(), advisor.digest(), "both agents see the same document");
});

test("integration is order-independent (canonical-order replay) — the §3 property", () => {
  const base = seedBase();
  const julian = new Client("julian", base);
  const advisor = new Client("advisor/cli", base);
  const f1 = julian.insertText(11, "!", "test");
  const { file: f2 } = julian.comment(0, 5, "test");
  const f3 = advisor.insertText(0, "X", "test");

  const one = new Client("obs", base); one.integrate([f1, f2, f3]);
  const two = new Client("obs", base); two.integrate([f3, f2, f1]);
  const three = new Client("obs", base); three.integrate([f2, f3, f1]);
  assert.equal(one.digest(), two.digest());
  assert.equal(two.digest(), three.digest());
});

test("a recorded conversation: comment → reply → reply, attributed to the right agents", () => {
  const base = seedBase();
  const julian = new Client("julian", base);
  const advisor = new Client("advisor/cli", base);

  const { file: cf, handle } = julian.comment(1, 6, "test"); // julian comments on "Hello" (offset 0 is the marker)
  advisor.integrate([cf]);
  const r1 = advisor.replyMarkdown(handle, "good point", "test"); // advisor replies
  julian.integrate([r1]);
  const r2 = julian.replyMarkdown(handle, "thanks", "test"); // julian replies back
  advisor.integrate([r2]);

  for (const c of [julian, advisor]) {
    const thread = c.threads()[0]!;
    // Reply now also carries `handle` (the reply block's react target) and `reactions`
    // (empty here — no reactions were filed); assert those separately from author/text.
    assert.deepEqual(
      thread.replies.map((r) => ({ author: r.author, text: r.text })),
      [
        { author: "advisor/cli", text: "good point" },
        { author: "julian", text: "thanks" },
      ],
    );
    for (const r of thread.replies) {
      assert.equal(typeof r.handle, "string");
      assert.deepEqual(r.reactions, []);
    }
  }
});

test("resolving a thread flips its resolved flag (LWW), record kept", () => {
  const base = seedBase();
  const julian = new Client("julian", base);
  const { handle } = julian.comment(0, 5, "test");
  assert.equal(julian.threads()[0]!.resolved, false);
  julian.resolve(handle, "test");
  assert.equal(julian.threads()[0]!.resolved, true);
  assert.equal(julian.threads().length, 1, "resolved thread stays in the record");
});

test("comment anchor survives heavy editing INCLUDING deletion of the commented text", () => {
  const base = seedBase();
  const julian = new Client("julian", base);
  const { handle } = julian.comment(1, 6, "test"); // comment "Hello" (offset 0 is the leading marker)
  assert.equal(julian.threads()[0]!.anchorText, "Hello");

  julian.insertText(12, " everyone", "test"); // edit around it
  julian.deleteRange(1, 5, "test"); // delete the commented text itself

  const thread = julian.threads()[0]!;
  assert.equal(thread.handle, handle);
  assert.notEqual(thread.anchor, null, "anchor still resolves (to the collapse point)");
  assert.equal(thread.anchorText, "", "commented text is gone but the thread is recoverable");
});

test("a fresh client loading the exchanged files reproduces the same doc", () => {
  const base = seedBase();
  const julian = new Client("julian", base);
  julian.insertText(11, "!", "test");
  const { handle } = julian.comment(0, 5, "test");
  julian.replyMarkdown(handle, "note", "test");
  const fresh = loadDoc(base, julian.files() as TxnFile[]);
  assert.equal(docDigest(fresh), julian.digest());
});
