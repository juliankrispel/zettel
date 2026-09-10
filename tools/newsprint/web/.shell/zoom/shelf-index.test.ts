// Gates for the zoom page's record index (0.107.0). Record links resolve against it; before it
// existed the zoom page had no index at all, and every `[[record]]` rendered as unresolved.

import { expect, test } from "vitest";
import { mountShelfIndex } from "./shelf-index.ts";

const doc = (name: string) => ({ name, path: `/r/${name}.zettel`, root: "/r", seat: null, active: null });

/** A fetch that answers from a queue, recording what was asked. */
const scripted = (...answers: (() => Response | Promise<Response>)[]) => {
  const asked: (string | null)[] = [];
  const fetch = (async (_url: URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    asked.push(headers.get("If-None-Match"));
    const next = answers.shift();
    if (next === undefined) throw new Error("no scripted answer left");
    return next();
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked };
};

const ok = (docs: unknown[], etag: string) => () =>
  new Response(JSON.stringify(docs), { status: 200, headers: { etag } });

test("the index is read, published, and its ETag sent back on the next read", async () => {
  const { fetch, asked } = scripted(ok([doc("other")], '"v1"'), () => new Response(null, { status: 304 }));
  const index = mountShelfIndex({ origin: "http://h", fetch });
  const seen: string[][] = [];
  index.onIndex((answer) => seen.push(answer.docs.map((d) => d.name)));
  await index.refresh();
  expect(index.currentIndex()?.docs.map((d) => d.name)).toEqual(["other"]);
  await index.refresh();
  expect(asked, "the second read asks whether anything changed").toEqual([null, '"v1"']);
  expect(seen, "an unchanged index is not re-announced").toEqual([["other"]]);
});

// THE RULE THAT IS EASY TO GET WRONG. A failed read must keep the last good list. Replacing it with an
// empty one would turn every resolved `[[record]]` back into an unresolved one on a transient network
// error -- telling the reader a record does not exist, when all that failed was the connection.
test("a failed read keeps the last good list rather than emptying it", async () => {
  const { fetch } = scripted(ok([doc("other")], '"v1"'), () => { throw new Error("offline"); });
  const index = mountShelfIndex({ origin: "http://h", fetch });
  await index.refresh();
  await index.refresh();
  expect(index.currentIndex()?.docs.map((d) => d.name), "still resolvable").toEqual(["other"]);
  expect(index.currentIndex()?.error).toBeUndefined();
});

test("a failure with nothing to fall back on says so, rather than claiming an empty shelf", async () => {
  const { fetch } = scripted(() => new Response("nope", { status: 500 }));
  const index = mountShelfIndex({ origin: "http://h", fetch });
  await index.refresh();
  expect(index.currentIndex()?.docs).toEqual([]);
  expect(index.currentIndex()?.error, "an unknown list is not an empty one").toMatch(/500/);
});

test("an invalidation during a read reads again once it lands", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const { fetch, asked } = scripted(
    async () => { await gate; return ok([doc("other")], '"v1"')(); },
    ok([doc("other"), doc("born")], '"v2"'),
  );
  const index = mountShelfIndex({ origin: "http://h", fetch });
  const first = index.refresh();
  index.invalidate(); // a record was born while the first read was in flight
  release();
  await first;
  // NO SECOND refresh() FROM THE TEST. The first draft of this gate called one here, and so it passed
  // with the invalidation re-read deleted outright -- it was measuring its own extra call. The re-read
  // must happen on its own, because nothing else will ask: `invalidate()` during a read gets the
  // in-flight promise back, and that read's answer predates the record that was just born.
  await expect.poll(() => index.currentIndex()?.docs.map((d) => d.name)).toEqual(["other", "born"]);
  expect(asked, "exactly one follow-up read, carrying the first read's ETag").toEqual([null, '"v1"']);
});

test("the shelf's UI methods are inert, and destroy stops announcements", async () => {
  const { fetch } = scripted(ok([doc("other")], '"v1"'));
  const index = mountShelfIndex({ origin: "http://h", fetch });
  let waited = false;
  const stop = index.onWaiting(() => { waited = true; });
  expect(() => { index.openWaiting(); index.setCurrent("x"); index.setRecordClick(null); index.close(); stop(); })
    .not.toThrow();
  expect(waited, "this page has no shelf to owe anything through").toBe(false);
  const seen: unknown[] = [];
  index.onIndex((answer) => seen.push(answer));
  index.destroy();
  await index.refresh();
  expect(seen).toEqual([]);
});
