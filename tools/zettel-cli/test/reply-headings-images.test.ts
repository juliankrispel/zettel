import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Thread } from "@zettel/marginalia";

const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const loader = fileURLToPath(import.meta.resolve("tsx"));
const image = fileURLToPath(new URL("../../../docs/assets/margin-quote-anchor-states.png", import.meta.url));
const cli = (...args: string[]): string => execFileSync(process.execPath, ["--import", loader, entry, "--agent", "writer", ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ZETTEL_NO_BROWSER: "1" },
});
const threads = (dir: string): Thread[] => cli("read", dir, "--comments", "--json").trim().split("\n").map(line => JSON.parse(line) as Thread);

test("CLI writes H1-H3 and an image in the second reply, read back as JSON structure", () => {
  const root = mkdtempSync(join(tmpdir(), "reply-images-"));
  const dir = join(root, "r.zettel");
  try {
    cli("init", dir);
    cli("append", dir, "Anchor");
    const block = cli("read", dir, "--handles", "--json").trim().split("\n").map(line => JSON.parse(line)).find(row => row.text === "Anchor");
    assert.ok(block);
    cli("comment", dir, block.handle, "First reply");
    const first = threads(dir)[0]!;
    const imported = cli("image", dir, image, "diagram");
    const asset = /asset=(\S+)/.exec(imported)![1]!;
    cli("reply", dir, `reply=${first.replies[0]!.handle}`, `# One\n\n## Two\n\n### Three\n\n![diagram](${asset})`);
    const saved = threads(dir)[0]!;
    assert.equal(saved.replies.length, 2);
    assert.equal(saved.replies[0]!.text, "First reply");
    const second = saved.replies[1]!;
    assert.equal(second.author, "writer");
    assert.equal(second.inReplyTo?.value, first.replies[0]!.handle);
    assert.deepEqual(second.blocks.map(b => b.kind), ["heading", "heading-2", "heading-3", "image"]);
    assert.equal(second.blocks[3]!.asset, asset);
    assert.equal(second.blocks[3]!.alt, "diagram");
    assert.match(cli("read", dir, "--comments"), /### Three/);

    const before = readdirSync(join(dir, "txns"), { recursive: true });
    assert.throws(() => cli("reply", dir, `thread=${first.handle}`, `Valid beat\n---\n![absent](assets/${"0".repeat(64)}.png)`), /image asset not found/);
    assert.deepEqual(readdirSync(join(dir, "txns"), { recursive: true }), before, "missing image refuses every beat");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
