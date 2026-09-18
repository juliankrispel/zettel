import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerCommentIsland } from "@zettel/island-comment";
import { classifyRecord, parseAnyTxn, seatAvatarsOfEnvelopes, type TxnEnvelopeV2 } from "@zettel/collaboration";
import { custodyHandlers } from "../src/custody.ts";
import { zettelTools } from "../src/mcp-tools.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "../src/mcp.ts";
import { readDir } from "../src/doc-io.ts";
import { introduceSeat, introductionOf } from "../src/keystore.ts";
import { unsealerFor } from "../src/epoch-keys.ts";

registerCommentIsland();

// AGENT AVATARS (ADR 030): a seat introduces itself with a picture; the door stamps it as
// `meta.avatar` on the seat's next write into each record that does not hold it yet.

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" fill="teal"/></svg>`;
const SVG_URI = `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}`;
const OTHER = SVG.replace("teal", "tomato");
const OTHER_URI = `data:image/svg+xml;base64,${Buffer.from(OTHER).toString("base64")}`;

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

const host = () => {
  const base = tmp("avatar-");
  const held = join(base, "held");
  const keysRoot = join(base, "keys");
  const configDir = join(base, "config");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "runners.json"), "[]");
  const tools = zettelTools(custodyHandlers(held, { keysRoot }), { keysRoot, meet: { configDir } });
  const list = (): McpRecordEntry[] => existsSync(held) ? readdirSync(held)
    .filter((n) => n.endsWith(".zettel"))
    .map((n) => ({ name: n.slice(0, -".zettel".length), dir: join(held, n), custody: "held" as const })) : [];
  const ctx: McpCtx = { list, resolveDir: (name) => list().find((e) => e.name === name) ?? null };
  const tool = (name: string): McpTool => {
    const t = tools.find((x) => x.name === name);
    assert.ok(t, `no tool named ${name}`);
    return t;
  };
  return { held, keysRoot, ctx, tool };
};

/** Files as a reader holding this keystore sees them: a sealed file's meta, unsealed. */
const readable = (dir: string, keysRoot: string) => {
  const { txns } = readDir(dir);
  const unsealer = unsealerFor(txns, keysRoot, () => {});
  return txns.map((f) => {
    const env = parseAnyTxn(f.json);
    const meta = env.tv !== 2 ? env.meta : unsealer?.unsealTxn(env as TxnEnvelopeV2, f.name)?.meta ?? {};
    return { name: f.name, agent: env.agent, seq: env.seq, range: env.range, meta: meta as Record<string, unknown> };
  });
};
const stampsBy = (dir: string, keysRoot: string, seat: string) =>
  readable(dir, keysRoot).filter((f) => f.name.startsWith(`${seat}.`) && "avatar" in f.meta).map((f) => f.meta["avatar"]);

test("zettel_introduce stores a normalized avatar; omitting it keeps it, '' clears it", async () => {
  const h = host();
  const introduce = h.tool("zettel_introduce");
  const receipt = JSON.parse(await introduce.call({ seat: "cc/owl", purpose: "draws owls", avatar: SVG }, h.ctx));
  assert.equal(receipt.avatar, "set");
  assert.equal(introductionOf("cc/owl", h.keysRoot)?.avatar, SVG_URI);
  await introduce.call({ seat: "cc/owl", purpose: "draws better owls" }, h.ctx);
  assert.equal(introductionOf("cc/owl", h.keysRoot)?.avatar, SVG_URI, "omitted keeps the picture");
  assert.equal(introductionOf("cc/owl", h.keysRoot)?.purpose, "draws better owls");
  await introduce.call({ seat: "cc/owl", purpose: "draws better owls", avatar: "" }, h.ctx);
  assert.equal(introductionOf("cc/owl", h.keysRoot)?.avatar, "", "'' clears the picture");
});

test("a refused avatar writes nothing, the purpose included", async () => {
  const h = host();
  introduceSeat("cc/owl", "draws owls", h.keysRoot);
  await assert.rejects(
    h.tool("zettel_introduce").call({ seat: "cc/owl", purpose: "something new", avatar: "https://x.test/a.png" }, h.ctx),
    /avatar: not a png or svg data uri/,
  );
  assert.equal(introductionOf("cc/owl", h.keysRoot)?.purpose, "draws owls");
  assert.equal(introductionOf("cc/owl", h.keysRoot)?.avatar, undefined);
});

for (const regime of ["clear", "sealed"] as const) {
  test(`the door stamps a ${regime} record once, restamps on a change, and the writes stay chain-valid`, async () => {
    const h = host();
    introduceSeat("cc/owl", "draws owls", h.keysRoot, Date.now(), SVG_URI);
    await h.tool("zettel_create_record").call({ name: "notes", seat: "cc/owl", ...(regime === "clear" ? { clear: true } : {}) }, h.ctx);
    const dir = join(h.held, "notes.zettel");
    const append = (markdown: string) => h.tool("zettel_append").call({ record: "notes", markdown, seat: "cc/owl" }, h.ctx);

    await append("first");
    await append("second");
    assert.deepEqual(stampsBy(dir, h.keysRoot, "cc/owl"), [SVG_URI], "stamped once, not on every write");

    introduceSeat("cc/owl", "draws owls", h.keysRoot, Date.now(), OTHER_URI);
    await append("third");
    await append("fourth");
    assert.deepEqual(stampsBy(dir, h.keysRoot, "cc/owl"), [SVG_URI, OTHER_URI], "a change restamps once");

    assert.equal(seatAvatarsOfEnvelopes(readable(dir, h.keysRoot)).get("cc/owl"), OTHER_URI, "the record reads the new picture");
    const cls = classifyRecord(readDir(dir).txns);
    assert.equal(cls.kind, "signed");
    if (cls.kind === "signed") assert.deepEqual(cls.quarantined, [], "every stamped write verifies");
    if (regime === "sealed") {
      assert.ok(!readDir(dir).txns.some((f) => f.json.includes(SVG_URI) || f.json.includes(OTHER_URI)), "the picture never appears in the clear");
    }
  });
}

test("a seat whose introduction carries no avatar is never stamped", async () => {
  const h = host();
  introduceSeat("cc/plain", "no picture", h.keysRoot);
  await h.tool("zettel_create_record").call({ name: "notes", seat: "cc/plain", clear: true }, h.ctx);
  await h.tool("zettel_append").call({ record: "notes", markdown: "hello", seat: "cc/plain" }, h.ctx);
  assert.deepEqual(stampsBy(join(h.held, "notes.zettel"), h.keysRoot, "cc/plain"), []);
});
