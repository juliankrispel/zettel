import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveRoots } from "../src/serve.ts";

const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "door-")));
  for (const name of names) {
    const dir = join(root, `${name}.zettel`);
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
  }
  return root;
};

const serving = async (
  roots: readonly string[],
  opts: Parameters<typeof serveRoots>[1] = {},
): Promise<{ base: string; stop: () => Promise<void> }> => {
  const server = serveRoots(() => ({ kind: "ok", roots }), opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((r) => server.close(() => r())) };
};

test("shelf JSON carries seat and active, and active orders by newest txn write", async () => {
  const root = bootRoot("older", "newer");
  // A txn makes `newer` the active one; backdate `older`'s base.json so the ordering is forced,
  // not incidental to mkdtemp timing.
  writeFileSync(join(root, "newer.zettel", "txns", "julian.0.json"), "{}");
  const past = new Date("2020-01-01T00:00:00Z");
  utimesSync(join(root, "older.zettel", "base.json"), past, past);
  const { base, stop } = await serving([root], { seatFor: (docPath) => docPath.includes("newer") ? "julian" : null });
  try {
    const entries = (await (await fetch(base)).json()) as
      { name: string; seat: string | null; active: string | null }[];
    const newer = entries.find((e) => e.name === "newer");
    const older = entries.find((e) => e.name === "older");
    assert.ok(newer && older, `both records must be listed, got ${JSON.stringify(entries)}`);
    assert.equal(newer.seat, "julian", "seat is the seatFor answer");
    assert.equal(older.seat, null, "no seat is null, never a guess");
    assert.ok(newer.active !== null && older.active !== null, "both records have an active timestamp");
    assert.ok(newer.active > older.active, `newer must sort above older: ${newer.active} vs ${older.active}`);
    assert.match(newer.active, /^\d{4}-\d{2}-\d{2}T/, "active is ISO 8601");
  } finally { await stop(); }
});
