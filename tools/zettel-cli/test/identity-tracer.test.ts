import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { Client, classifyRecord, docDigest, loadDoc, mintKeypair, signTxnFile } from "@zettel/collaboration";
import { materialize } from "@zettel/model";
import { cmdServe } from "../src/serve-verb.ts";
import { addRoot } from "../src/roots.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { defaultKeysRoot, keyFor } from "../src/keystore.ts";
import { custodyHandlers, defaultHeldRoot } from "../src/custody.ts";
import { birthAsPerson, grantAsPerson, grantAsPersonRefused, writeAsPerson } from "./person-doors.ts";

// THE ADVERSARIAL TRACER (spec §7): the slice's definition of done. Everything the trust chain
// promises, walked end to end and then attacked: a signed birth, a write signed transparently at
// BOTH doors (POST /txn and MCP), a grant admitting a second seat over both doors, a tampered
// file quarantining loudly, an unsigned record staying untouched, and the five adversarial arms
// spec §7 names by letter. Copies host-tracer.test.ts's shape (bounded doorbell, tmp/call/tool
// helpers, the real-root isolation discipline) rather than reinventing it.

const REAL_KEYS_ROOT = defaultKeysRoot(process.env);
const REAL_HELD_ROOT = defaultHeldRoot(process.env);
const snapshot = (dir: string): readonly string[] | null =>
  existsSync(dir) ? [...readdirSync(dir)].sort() : null;
const beforeKeys = snapshot(REAL_KEYS_ROOT);
const beforeHeld = snapshot(REAL_HELD_ROOT);
after(() => {
  assert.deepEqual(
    snapshot(REAL_KEYS_ROOT), beforeKeys,
    "this suite must never create or grow the developer's real ~/.local/share/zettel/keys",
  );
  assert.deepEqual(
    snapshot(REAL_HELD_ROOT), beforeHeld,
    "this suite must never create or grow the developer's real ~/.local/share/zettel/held",
  );
});

const tmp = (label: string): string => realpathSync(mkdtempSync(join(tmpdir(), label)));
const MCP = "/.well-known/zettel/mcp";
const GRANT = "/.well-known/zettel/records/grant";

let nextId = 0;
const call = async (origin: string, method: string, params: unknown): Promise<Record<string, unknown>> => {
  const res = await fetch(`${origin}${MCP}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, params }),
  });
  const parsed = (await res.json()) as { result?: Record<string, unknown>; error?: { message: string } };
  assert.equal(parsed.error, undefined, `MCP error from ${method}: ${parsed.error?.message}`);
  return parsed.result!;
};
// Every write tool call in this file: expects success and returns the tool's text.
const tool = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await call(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], false, `${name} refused: ${content}`);
  return content;
};
// Expects a REFUSAL — the mirror of `tool`, for the adversarial arms.
const toolRefused = async (origin: string, name: string, args: Record<string, unknown>): Promise<string> => {
  const r = await call(origin, "tools/call", { name, arguments: args });
  const content = (r["content"] as { text: string }[])[0]!.text;
  assert.equal(r["isError"], true, `${name} was expected to refuse but answered: ${content}`);
  return content;
};

// Deterministic LCG permutations — no Math.random, reproducible failures. Same shape as
// packages/collaboration/src/identity-fold.test.ts's own `shuffles()` helper (Ruling 13, fix
// round 1): arm (a) below permutes the in-memory TxnFile[] directly rather than varying
// on-disk write order, because `readDir` (doc-io.ts) is a bare `readdirSync` with no `.sort()`
// and this filesystem returns name-sorted entries regardless of write order — a two-directory
// construction fed classifyRecord/loadDoc byte-identical arrays every time and could not have
// caught the naive fold-in-arrival-order regression spec §3 names by name.
const shuffles = <T,>(xs: readonly T[], n = 10): T[][] => {
  let s = 42;
  const rnd = (): number => (s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  return Array.from({ length: n }, () => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  });
};

test(
  "the adversarial tracer (spec §7): signed birth, both doors sign transparently, a grant over " +
  "both doors, a tampered file quarantines, an unsigned record stays untouched, and every " +
  "adversarial arm",
  { timeout: 120_000 },
  async () => {
    const base = tmp("id-tracer-");
    const configDir = join(base, "config");
    const stateDir = join(base, "state");
    const staticDir = join(base, "static");
    mkdirSync(staticDir, { recursive: true });
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>newsprint</title>");
    const root = join(base, "root");
    mkdirSync(root, { recursive: true });
    assert.equal(addRoot(root, { configDir }).kind, "added");
    const heldRoot = join(base, "held");
    const keysRoot = join(base, "keys");

    const { origin, stop } = await cmdServe({
      configDir, stateDir, staticDir, heldRoot, keysRoot, noBrowser: true, log: () => {},
      // Port 0 ALWAYS in tests: node runs test files concurrently, and an unpinned fixture would
      // claim the real default (9388) — colliding with sibling suites and with any live host on
      // the developer's machine (and, worse, ADOPTING one — Task 4). See the plan's global rule.
      port: 0,
    });
    try {
      // `clear: true`, AND IT STAYS (task 10's ruling): the doors seal now, but every adversarial
      // arm here is a hand-signed tv:1 file and a raw-bytes reading. The sealed tracer is task 15.
      // ── 1. Birth signed, through the person's own door ────────────────────────────────────
      // (`birthAsPerson` is the app's `custody.birth`; the MCP door refuses a bare human seat
      // since 2026-09-14 -- people write through the browser, an agent writes as itself.)
      const birthReceipt = birthAsPerson(heldRoot, keysRoot, "notebook", "julian", { clear: true });
      assert.equal(birthReceipt.name, "notebook");
      assert.equal(birthReceipt.regime, "clear");
      assert.equal(typeof birthReceipt.keyPath, "string", "a signed birth's receipt carries the key's path");
      assert.match(birthReceipt.keyNote ?? "", /your key lives at/);
      assert.match(birthReceipt.keyNote ?? "", /read-only/);

      const nbDir = join(heldRoot, "notebook.zettel");
      {
        const cls = classifyRecord(readDir(nbDir).txns);
        assert.equal(cls.kind, "signed");
        if (cls.kind !== "signed") throw new Error("unreachable");
        assert.equal(cls.founder, "julian");
        assert.equal(cls.quarantined.length, 0);
        assert.equal(cls.valid.size, 1);
      }
      const birthName = readDir(nbDir).txns[0]!.name; // captured for arm (e) below

      // ── 2. MCP write signed at the door; SSE doorbell rings (bounded) ────────────────────
      // The doorbell: hold the stream open BEFORE writing, then write, then hear it ring —
      // copied verbatim from host-tracer.test.ts's shape.
      const events = await fetch(`${origin}/notebook/events?as=id-tracer-ear`);
      assert.equal(events.status, 200);
      const reader = events.body!.getReader();
      const heard = (async (): Promise<string> => {
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          assert.ok(!done, "the stream ended before the doorbell rang");
          buffer += decoder.decode(value, { stream: true });
          const frame = buffer.split("\n\n").find((f) => f.includes("event: txn"));
          if (frame !== undefined) return frame;
        }
      })();

      // Grow through the record surface's own door (POST /txn) as julian (already granted —
      // the founder): a tv:0 carrier posted to a signed record's door is UPGRADED and signed
      // transparently.
      const grown = readDir(nbDir);
      const author = new Client("julian", grown.baseJson, grown.txns);
      const grow = author.append("The first line of the notebook.", "test/tracer");
      const posted = await fetch(`${origin}/notebook/txn?name=${encodeURIComponent(grow.name)}`, {
        method: "POST", body: grow.json,
      });
      assert.equal(posted.status, 201, await posted.text());

      const DOORBELL_MS = 30_000;
      const rang = await Promise.race([
        heard,
        new Promise<never>((_, reject) => setTimeout(
          () => reject(new Error(`no txn doorbell frame within ${DOORBELL_MS}ms — the SSE/fs.watch chain for held records is broken`)),
          DOORBELL_MS,
        ).unref()),
      ]);
      assert.match(rang, /event: txn/);
      await reader.cancel();

      // The posted body landed SIGNED (tv:1), not verbatim tv:0 — the door's own upgrade.
      {
        const posted2 = readDir(nbDir).txns.find((t) => t.name === grow.name)!;
        assert.equal((JSON.parse(posted2.json) as { tv: unknown }).tv, 1, "POST /txn signed the tv:0 carrier at the door");
      }

      // Now comment on the grown block, over MCP — the OTHER door (writeAtDoor). MCP is the
      // agent's door, so the founder's agent is introduced, admitted through the person's grant
      // route (`grantAtDoor`, the same function behind `zettel_grant`), and comments as itself.
      await tool(origin, "zettel_introduce", { seat: "cc/tracer", purpose: "the founder's tracer agent" });
      assert.deepEqual(await grantAsPerson(origin, "notebook", "julian", "cc/tracer"), { granted: "cc/tracer", by: "julian" });
      const read1 = await tool(origin, "zettel_read", { record: "notebook" });
      const handle = read1.split("\n").find((l) => l.includes("first line"))!.trim().split(/\s+/)[0]!;
      await tool(origin, "zettel_comment", { record: "notebook", handle, text: "hi from the founder's agent", seat: "cc/tracer" });
      {
        const cls = classifyRecord(readDir(nbDir).txns);
        assert.equal(cls.kind, "signed");
        if (cls.kind !== "signed") throw new Error("unreachable");
        assert.equal(cls.quarantined.length, 0, "both doors signed cleanly — nothing quarantines yet");
        assert.equal(cls.valid.size, readDir(nbDir).txns.length, "birth + grow + grant + comment thread + reply, all chain-valid");
      }

      // ── 3. zettel_grant admits a second seat over EACH door; both grantees' writes verify ──
      // Grant 1, over the HTTP grant route: julian (founder) admits "nik" — nik sorts ABOVE
      // julian, which only the founder's exemption permits (spec §3a rule 1). This ALSO answers
      // arm (b)'s "founder-grants-higher succeeds" half.
      const grantHttp = await fetch(`${origin}${GRANT}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ record: "notebook", seat: "julian", grantee: "nik" }),
      });
      const grantHttpBody = await grantHttp.text();
      assert.equal(grantHttp.status, 200, grantHttpBody);
      assert.deepEqual(JSON.parse(grantHttpBody), { granted: "nik", by: "julian" });

      // Grant 2, over the MCP tool: the founder's agent cc/tracer admits "amy" (amy sorts below
      // cc/tracer — the ordinary rank rule, no founder exemption needed).
      const grantMcp = JSON.parse(await tool(origin, "zettel_grant", { record: "notebook", seat: "cc/tracer", grantee: "amy" })) as
        { granted: string; by: string };
      assert.deepEqual(grantMcp, { granted: "amy", by: "cc/tracer" });

      // Both grantees' writes verify on disk. nik and amy are people, so they write through the
      // browser's door (POST /txn), which signs the tv:0 carrier for an authorized seat.
      await writeAsPerson(origin, "notebook", nbDir, keysRoot, "nik", (c) => c.append("Nik's line.", "test/tracer", 0));
      await writeAsPerson(origin, "notebook", nbDir, keysRoot, "amy", (c) => c.append("Amy's line.", "test/tracer", 0));
      {
        const { txns } = readDir(nbDir);
        const cls = classifyRecord(txns);
        assert.equal(cls.kind, "signed");
        if (cls.kind !== "signed") throw new Error("unreachable");
        assert.equal(cls.quarantined.length, 0);
        assert.equal(cls.valid.size, txns.length, "every file, including both grantees' writes, chain-valid");
        assert.equal(cls.authorized.has("nik"), true);
        assert.equal(cls.authorized.has("amy"), true);
      }

      // ── 4. Tampered txn: flip one byte in an existing file, directly (the one sanctioned
      // direct-file touch) ─────────────────────────────────────────────────────────────────
      const beforeTamper = readDir(nbDir);
      const amyFile = beforeTamper.txns.find((t) => t.json.includes("Amy's line."))!;
      const tamperedJson = amyFile.json.replace("Amy's line.", "Amy'S LINE.");
      assert.notEqual(tamperedJson, amyFile.json);
      writeFileSync(join(nbDir, "txns", amyFile.name), tamperedJson);
      {
        const { baseJson, txns } = readDir(nbDir);
        const cls = classifyRecord(txns);
        assert.equal(cls.kind, "signed");
        if (cls.kind !== "signed") throw new Error("unreachable");
        assert.equal(cls.quarantined.length, 1, "exactly the tampered file quarantines");
        assert.equal(cls.quarantined[0]!.name, amyFile.name);
        assert.match(cls.quarantined[0]!.reason, /does not chain-validate|signature/);
        // The rest of the doc is intact: nik's line and julian's earlier content still read.
        const doc = loadDoc(baseJson, txns, () => {}, () => {});
        const text = materialize(doc);
        assert.match(text, /The first line of the notebook\./);
        assert.match(text, /Nik's line\./);
        assert.doesNotMatch(text, /Amy'?[sS]? ?[Ll][Ii][Nn][Ee]\.?/, "the tampered write does not replay");
      }

      // ── Arm (b): member-grants-higher refused at the door AND quarantines if smuggled ──────
      // nik (a granted MEMBER, not the founder) tries to grant "zz" — zz sorts above nik, and
      // only the founder is exempt from the rank rule. Refused at BOTH doors; nik is a person, so
      // the door nik can reach is the grant route (the SAME `grantAtDoor` behind the MCP tool).
      const memberGrantRefusal = await grantAsPersonRefused(origin, "notebook", "nik", "zz");
      assert.match(memberGrantRefusal, /rank rule|does not sort strictly below/);

      // The SAME illegal grant, smuggled in as a file — signed with nik's own (real) key, so
      // the SIGNATURE verifies; only the rank rule catches it. `writeTxn` is the one sanctioned
      // direct-file write (a `tv:1` file always passes its choke untouched) — this is the
      // impersonation arm's file-write half, mirroring identity-fold.test.ts's own fixtures.
      const nikKey = keyFor("nik", keysRoot);
      {
        const { baseJson, txns } = readDir(nbDir);
        const carrier = new Client("nik", baseJson, txns).append(".", "test/tracer", 0);
        const forgedGrant = signTxnFile(carrier, { key: nikKey.publicKey, grant: { seat: "zz", keys: [mintKeypair().publicKey] } }, nikKey.privateKeyPem);
        writeTxn(nbDir, forgedGrant);
        const after = classifyRecord(readDir(nbDir).txns);
        assert.equal(after.kind, "signed");
        if (after.kind !== "signed") throw new Error("unreachable");
        const q = after.quarantined.find((x) => x.name === forgedGrant.name);
        assert.ok(q !== undefined, "the smuggled grant file quarantines");
        assert.match(q!.reason, /rank|outrank|sorts/i);
      }

      // ── Arm (c): a wrong-key signature quarantines loudly with the rule named ──────────────
      {
        const { baseJson, txns } = readDir(nbDir);
        const foreign = mintKeypair();
        const carrier = new Client("julian", baseJson, txns).append("forged as julian by a total stranger", "test/tracer", 0);
        const forged = signTxnFile(carrier, { key: foreign.publicKey }, foreign.privateKeyPem);
        writeTxn(nbDir, forged);
        const { baseJson: b2, txns: t2 } = readDir(nbDir);
        const after = classifyRecord(t2);
        assert.equal(after.kind, "signed");
        if (after.kind !== "signed") throw new Error("unreachable");
        const q = after.quarantined.find((x) => x.name === forged.name);
        assert.ok(q !== undefined, "the wrong-key write quarantines");
        assert.match(q!.reason, /key|authorized/i);
        const text = materialize(loadDoc(b2, t2, () => {}, () => {}));
        assert.doesNotMatch(text, /forged as julian/, "the wrong-key write does not replay");
        assert.match(text, /Nik's line\./, "legitimate content still reads");
      }

      // ── Arm (a): shuffled-arrival determinism — the SAME set, ten seeded permutations of the
      // in-memory TxnFile[] fed directly to classifyRecord/loadDoc, identical canonicalized
      // classification + identical digest + identical sorted quarantine list across every one
      // (Ruling 13, fix round 1 — see `shuffles()`'s own comment above for why this is an array
      // shuffle, not a filesystem one) ─────────────────────────────────────────────────────────
      {
        const { baseJson: nbBaseJson, txns: finalTxns } = readDir(nbDir);
        const canon = (cls: unknown): string =>
          JSON.stringify(cls, (_k, v) => (v instanceof Map ? [...v.entries()].sort() : v instanceof Set ? [...v].sort() : v));

        const first = classifyRecord(finalTxns);
        assert.equal(first.kind, "signed");
        if (first.kind !== "signed") throw new Error("unreachable");
        // The gate is only meaningful over a record that already carries real quarantined
        // entries — arms (b)/(c) above already landed the forged grant and the wrong-key write,
        // so this holds by construction, asserted here so a future reordering of the file
        // cannot silently make this arm vacuous again.
        assert.ok(first.quarantined.length > 0, "arm (a) needs a record with real quarantined entries to be a meaningful proof");
        const canonFirst = canon(first);
        const quarantineNamesFirst = [...first.quarantined.map((q) => q.name)].sort();
        const digestFirst = docDigest(loadDoc(nbBaseJson, finalTxns, () => {}, () => {}));

        for (const perm of shuffles(finalTxns, 10)) {
          const cls = classifyRecord(perm);
          assert.equal(canon(cls), canonFirst, "classifyRecord's classification is order-independent under a genuine array shuffle");
          assert.equal(cls.kind, "signed");
          if (cls.kind !== "signed") throw new Error("unreachable");
          assert.deepEqual(
            [...cls.quarantined.map((q) => q.name)].sort(), quarantineNamesFirst,
            "identical quarantine name-list under a genuine array shuffle",
          );
          const digest = docDigest(loadDoc(nbBaseJson, perm, () => {}, () => {}));
          assert.equal(digest, digestFirst, "loadDoc's digest is order-independent under a genuine array shuffle");
        }
      }

      // ── Arm (e): delete the birth txn from a COPY → loadDoc reads empty under the denial
      // storm, never as forged content ──────────────────────────────────────────────────────
      {
        const eDir = join(tmp("arm-e-"), "notebook.zettel");
        cpSync(nbDir, eDir, { recursive: true });
        rmSync(join(eDir, "txns", birthName));
        const { baseJson, txns } = readDir(eDir);
        const cls = classifyRecord(txns);
        assert.equal(cls.kind, "malformed-signed");
        if (cls.kind !== "malformed-signed") throw new Error("unreachable");
        assert.match(cls.reason, /founding|birth/i);
        const doc = loadDoc(baseJson, txns, () => {}, () => {});
        assert.equal(materialize(doc), "", "the denial storm reads as empty, never as forged content");
      }

      // ── 5. Unsigned record round-trips byte-identical ────────────────────────────────────
      // No MCP knob for `unsigned: true` (zettel_create_record's schema takes only name/seat),
      // so this is the sanctioned fallback: custodyHandlers pointed at the SAME heldRoot,
      // in-process — the record is still just files under heldRoot, which the live server
      // reads fresh on every request.
      const plainCustody = custodyHandlers(heldRoot, { keysRoot });
      plainCustody.birth("plain", "julian", { unsigned: true });
      const plainDir = join(heldRoot, "plain.zettel");
      assert.equal(classifyRecord(readDir(plainDir).txns).kind, "unsigned");

      await writeAsPerson(origin, "plain", plainDir, keysRoot, "julian", (c) => c.append("an ordinary unsigned line", "test/tracer", 0));
      {
        const { txns } = readDir(plainDir);
        const written = txns.find((t) => t.json.includes("an ordinary unsigned line"))!;
        assert.equal((JSON.parse(written.json) as { tv: unknown }).tv, 0, "an unsigned record's write path is untouched: still tv:0");
      }

      const plainDest = join(tmp("plain-dest-"), "plain.zettel");
      const plainExport = JSON.parse(await tool(origin, "zettel_export_record", { record: "plain", dest: plainDest })) as
        { txns: number; digest: string };
      {
        const held = readDir(plainDir);
        const copy = readDir(plainDest);
        assert.equal(plainExport.txns, held.txns.length);
        assert.equal(copy.baseJson, held.baseJson);
        assert.deepEqual(copy.txns, held.txns, "every txn byte-identical");
        assert.equal(docDigest(loadDoc(copy.baseJson, copy.txns)), docDigest(loadDoc(held.baseJson, held.txns)));
      }

      // ── Arm (d): unsigned + a smuggled tv:1 file — tv:0 content round-trips untouched, the
      // intruder is skipped with the named receipt ─────────────────────────────────────────
      {
        const { baseJson, txns } = readDir(plainDir);
        const stranger = mintKeypair();
        const carrier = new Client("smuggler", baseJson, txns).append("an intruder's line", "test/tracer", 0);
        const intruder = signTxnFile(carrier, { key: stranger.publicKey }, stranger.privateKeyPem);
        writeTxn(plainDir, intruder);
        const { baseJson: b2, txns: t2 } = readDir(plainDir);
        const cls = classifyRecord(t2);
        assert.equal(cls.kind, "unsigned");
        if (cls.kind !== "unsigned") throw new Error("unreachable");
        assert.equal(cls.skipped.length, 1);
        assert.equal(cls.skipped[0]!.name, intruder.name);
        assert.match(cls.skipped[0]!.reason, /signing is a birth property/);
        const text = materialize(loadDoc(b2, t2, () => {}, () => {}));
        assert.match(text, /an ordinary unsigned line/, "the tv:0 content survives untouched");
        assert.doesNotMatch(text, /an intruder's line/, "the smuggled tv:1 file never replays");
      }

      // ── Arm (f), spec §8: a CLI-style write against an EXPORTED, clean signed copy refuses
      // whole-write; the copy's quarantine set stays empty (nothing landed) ────────────────────
      // A dedicated, untampered signed record — "notebook" already carries this slice's
      // adversarial fixtures, and arm (f) needs a copy whose quarantine set is genuinely empty
      // both before AND after the refused write.
      birthAsPerson(heldRoot, keysRoot, "exportme", "julian", { clear: true });
      const exportmeDir = join(heldRoot, "exportme.zettel");
      await writeAsPerson(origin, "exportme", exportmeDir, keysRoot, "julian", (c) => c.append("a clean line", "test/tracer", 0));
      {
        const cls = classifyRecord(readDir(exportmeDir).txns);
        assert.equal(cls.kind, "signed");
        if (cls.kind !== "signed") throw new Error("unreachable");
        assert.equal(cls.quarantined.length, 0);
      }
      const exportmeDest = join(tmp("exportme-dest-"), "exportme.zettel");
      await tool(origin, "zettel_export_record", { record: "exportme", dest: exportmeDest });
      {
        const { baseJson, txns } = readDir(exportmeDest);
        // The CLI's own filesystem-direct write path, in-process: readDir + new Client +
        // writeTxn with the minted tv:0 file (no door involved at all — the exact CLI shape).
        const rogue = new Client("julian", baseJson, txns).append("a filesystem-direct sneak", "cli", 0);
        assert.equal((JSON.parse(rogue.json) as { tv: unknown }).tv, 0);
        assert.throws(() => writeTxn(exportmeDest, rogue), (err: unknown) => {
          assert.match((err as Error).message, /^this record is signed, and no CLI verb can sign/);
          return true;
        });
        const after = readDir(exportmeDest);
        assert.deepEqual(
          after.txns.map((t) => t.name).sort(), txns.map((t) => t.name).sort(),
          "the refusal is whole-write — nothing landed on the exported copy",
        );
        const cls = classifyRecord(after.txns);
        assert.equal(cls.kind, "signed");
        if (cls.kind !== "signed") throw new Error("unreachable");
        assert.equal(cls.quarantined.length, 0, "the copy's quarantine set stays empty");
      }

      // ── Timing (ADR 027's perf note): the cold-load wall time of classifyRecord+loadDoc over
      // the tracer's signed record. Reported, not asserted. ────────────────────────────────────
      {
        const { baseJson, txns } = readDir(nbDir);
        const t0 = performance.now();
        classifyRecord(txns);
        loadDoc(baseJson, txns, () => {}, () => {});
        const elapsedMs = performance.now() - t0;
        console.log(
          `[identity-tracer] cold classifyRecord+loadDoc over ${txns.length} txns ` +
          `(notebook, post-tracer): ${elapsedMs.toFixed(3)}ms`,
        );
      }
    } finally {
      await stop();
    }
  },
);
