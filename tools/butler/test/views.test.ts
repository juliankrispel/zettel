import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../src/serve.ts";

test("host views transform document and catch-up bytes; shelf and records name the regime; disk stays sealed", async () => {
  const root = mkdtempSync(join(tmpdir(), "sealed-views-"));
  const dir = join(root, "sealed.zettel");
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), '{"value":"SEALED"}');
  writeFileSync(join(dir, "txns", "julian.0.json"), '{"agent":"julian","value":"SEALED"}');
  const server = serveRoots(() => ({ kind: "ok", roots: [root] }), {
    readView: () => ({
      baseJson: '{"value":"CLEAR"}',
      txns: [{ name: "julian.0.json", json: '{"agent":"julian","value":"CLEAR"}' }],
    }),
    regimeOf: () => "sealed",
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const doc = await (await fetch(`${origin}/sealed/doc`)).json() as any;
    assert.equal(doc.base.value, "CLEAR");
    assert.equal(doc.txns[0].content.value, "CLEAR");
    const txns = await (await fetch(`${origin}/sealed/txns`)).json() as any;
    assert.equal(txns.txns[0].content.value, "CLEAR");
    for (const route of ["/", "/.well-known/zettel/records"]) {
      const entries = await (await fetch(origin + route)).json() as any;
      assert.equal(entries[0].regime, "sealed");
    }
    assert.match(readFileSync(join(dir, "base.json"), "utf8"), /SEALED/);
    assert.match(readFileSync(join(dir, "txns", "julian.0.json"), "utf8"), /SEALED/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(root, { recursive: true, force: true });
  }
});
