import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { custodyHandlers } from "../src/custody.ts";
import { grantAtDoor } from "../src/identity-door.ts";
import { writabilityNotice } from "../src/watch/writability.ts";
import { runWatch } from "../src/watch/index.ts";

// THE DOORBELL'S WRITABILITY NOTICE. A seat can be summoned into a record it cannot write to —
// that is what happened on 2026-09-01, when an agent was woken onto a signed record, composed its
// answer, and only then learned nothing it could run would land it. These tests pin the three
// states apart, and pin the one side effect this must never have.

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));

// FLIPPED BACK TO THE SEALED DEFAULT (task 10): the doors seal now, and every claim below —
// who holds a granted key, what a pending join says, what a watcher may write — is about the
// trust CHAIN, whose fields are clear in both regimes. So these fixtures take the real
// default a host gives them, and prove the claim holds over ciphertext too.
const signedRecord = (held: string, keysRoot: string, name: string, founder: string): string => {
  const custody = custodyHandlers(held, { keysRoot });
  const receipt = custody.birth(name, founder);
  assert.ok(receipt.keyPath, "setup: custody.birth with a keysRoot signs by default");
  return join(held, `${name}.zettel`);
};

test("an unsigned record warns about nothing — the CLI writes there", () => {
  const held = tmp("writ-unsigned-");
  const custody = custodyHandlers(held); // no keysRoot => unsigned birth
  custody.birth("notebook", "julian");
  assert.equal(writabilityNotice(join(held, "notebook.zettel"), "agent/session-1"), null);
});

test("a signed record warns an ungranted seat, naming the seat, the grant, and the door", () => {
  const held = tmp("writ-ungranted-");
  const keysRoot = tmp("writ-ungranted-keys-");
  const dir = signedRecord(held, keysRoot, "notebook", "julian");

  const notice = writabilityNotice(dir, "agent/session-1", { keysRoot });
  assert.notEqual(notice, null, "an ungranted seat on a signed record must be warned");
  assert.match(notice!, /agent\/session-1/, "names the seat that cannot write");
  assert.match(notice!, /zettel_grant/, "names the remedy");
  assert.match(
    notice!,
    /http:\/\/127\.0\.0\.1:\d+\/\.well-known\/zettel\/mcp/,
    "names the door as an address, not a product",
  );
});

test("a granted seat is not warned — the notice tracks AUTHORIZATION, not mere key existence", () => {
  const held = tmp("writ-granted-");
  const keysRoot = tmp("writ-granted-keys-");
  const dir = signedRecord(held, keysRoot, "notebook", "julian");

  // Before the grant: warned. This half is what makes the assertion below mean something — a
  // notice that returned null for every seat would pass the second half on its own.
  assert.notEqual(writabilityNotice(dir, "nik", { keysRoot }), null, "setup: nik starts ungranted");

  const ctx = { resolveDir: (n: string) => (n === "notebook" ? { dir } : null) };
  const granted = grantAtDoor(ctx, keysRoot)({ record: "notebook", seat: "julian", grantee: "nik" });
  assert.ok(granted.ok, "setup: nik must actually be granted");

  assert.equal(writabilityNotice(dir, "nik", { keysRoot }), null, "a granted seat writes fine");
});

test("the founder is not warned about their own record", () => {
  const held = tmp("writ-founder-");
  const keysRoot = tmp("writ-founder-keys-");
  const dir = signedRecord(held, keysRoot, "notebook", "julian");
  assert.equal(writabilityNotice(dir, "julian", { keysRoot }), null);
});

// THE SIDE EFFECT THIS MUST NEVER HAVE. `keyFor` mints a keypair on first use, which is correct
// at a write door and wrong in a watcher: a read-only observation must not leave durable key
// material behind for whatever seat it was pointed at. `hasKeyFor` is what stands between them,
// and nothing but this test would notice if a later edit reached for `keyFor` directly.
test("asking the question never mints a key for the seat", () => {
  const held = tmp("writ-nomint-");
  const keysRoot = tmp("writ-nomint-keys-");
  const dir = signedRecord(held, keysRoot, "notebook", "julian");

  const before = readdirSync(keysRoot).sort();
  const notice = writabilityNotice(dir, "agent/never-seen", { keysRoot });
  assert.notEqual(notice, null, "setup: this seat is genuinely ungranted");

  assert.deepEqual(readdirSync(keysRoot).sort(), before, "the keystore is untouched");
  assert.equal(
    existsSync(join(keysRoot, "agent", "never-seen.pem")), false,
    "no key was minted for the seat that was merely asked about",
  );
});

test("an unreadable record is not this function's story to tell", () => {
  assert.equal(writabilityNotice(join(tmp("writ-gone-"), "nope.zettel"), "agent/x"), null);
});

// ---- THE WIRING, not just the function -------------------------------------
//
// The unit tests above prove `writabilityNotice` answers correctly. They cannot prove the
// watcher ever ASKS it — a notice computed and dropped on the floor passes every one of them.
// This drives the real `runWatch` and reads the emitted stream.

const until = async (cond: () => boolean, ms: number, what: string): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(what);
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("the watcher EMITS the notice: a wake into a signed record carries cannotWrite", async () => {
  const held = tmp("writ-wire-");
  const keysRoot = tmp("writ-wire-keys-");
  const dir = signedRecord(held, keysRoot, "notebook", "julian");

  const lines: string[] = [];
  const w = runWatch(dir, "agent/unprovisioned", {
    json: true,
    keysRoot,
    emit: (l) => lines.push(l),
    debounceMs: 1,
    rosterOf: async () => ({ reachable: true, seats: new Set(["agent/unprovisioned"]), failure: null }),
    presenceOf: () => ({ stop: () => {} }),
  });
  try {
    // Dropped in directly rather than through `writeTxn`, which would (correctly) refuse a tv:0
    // file into a signed record. The waking file's own validity is beside the point here: the
    // notice is a fact about the RECORD's chain and the seat, not about what rang the bell.
    writeFileSync(
      join(dir, "txns", "julian.90001-90002.json"),
      JSON.stringify({ agent: "julian", seq: 9001, ops: [{ op: "splice", insert: { content: [
        { kind: "inline-object", objectType: "mention", props: { seat: "agent/unprovisioned" } },
      ] } }] }),
    );
    await until(() => lines.length >= 1, 3000, `nothing was emitted, got ${lines.join(" | ")}`);
  } finally {
    w.stop();
  }

  const o = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.equal(o["event"], "wake", "the mention is still DELIVERED — warned, never swallowed");
  assert.equal(typeof o["cannotWrite"], "string", `no cannotWrite field in ${lines[0]}`);
  assert.match(o["cannotWrite"] as string, /agent\/unprovisioned/);
  assert.match(o["cannotWrite"] as string, /zettel_grant/);
});

test("a seat that CAN write gets no cannotWrite field at all", async () => {
  const held = tmp("writ-wire-ok-");
  const keysRoot = tmp("writ-wire-ok-keys-");
  const dir = signedRecord(held, keysRoot, "notebook", "julian");
  const ctx = { resolveDir: (n: string) => (n === "notebook" ? { dir } : null) };
  assert.ok(grantAtDoor(ctx, keysRoot)({ record: "notebook", seat: "julian", grantee: "nik" }).ok);

  const lines: string[] = [];
  const w = runWatch(dir, "nik", {
    json: true,
    keysRoot,
    emit: (l) => lines.push(l),
    debounceMs: 1,
    rosterOf: async () => ({ reachable: true, seats: new Set(["nik"]), failure: null }),
    presenceOf: () => ({ stop: () => {} }),
  });
  try {
    writeFileSync(
      join(dir, "txns", "julian.90003-90004.json"),
      JSON.stringify({ agent: "julian", seq: 9002, ops: [{ op: "splice", insert: { content: [
        { kind: "inline-object", objectType: "mention", props: { seat: "nik" } },
      ] } }] }),
    );
    await until(() => lines.length >= 1, 3000, `nothing was emitted, got ${lines.join(" | ")}`);
  } finally {
    w.stop();
  }

  const o = JSON.parse(lines[0]!) as Record<string, unknown>;
  assert.equal(o["event"], "wake");
  assert.equal("cannotWrite" in o, false, `a granted seat must carry no notice, got ${lines[0]}`);
});
