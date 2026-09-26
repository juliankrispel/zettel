import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { classifyRecord, sealContent, unsealContent } from "@zettel/collaboration";
import { buildSnapshot } from "../src/snapshot.ts";
import { snapshotPathFor, writeSnapshot, readSnapshot, dropSnapshot } from "../src/snapshot-store.ts";
import { signedSealedRecord, signedClearRecord } from "./signed-fixtures.ts";
import { reading, causalPrefix } from "./helpers/record-reading.ts";
import { tmpDirFor } from "../../../scripts/test-tmp-dir.ts";

/**
 * Where a snapshot lives, and under whose regime.
 *
 * Two properties carry this file: a snapshot NEVER appears inside the record directory, and a
 * sealed record's snapshot is never written in the clear. Everything else here is the cache's
 * staleness discipline — every untrustworthy reason answers `null`, so the reader falls back to a
 * full replay, and exactly one reason is allowed to throw.
 */

const everyFileUnder = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(d, e.name));
      else out.push(relative(dir, join(d, e.name)));
    }
  };
  walk(dir);
  return out.sort();
};

test("a snapshot never lands inside the record directory", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-outside");
  const { baseJson, txns, cls, opts } = reading(fx);
  const before = everyFileUnder(fx.dir);

  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts);
  assert.notEqual(snap, null);
  writeSnapshot(fx.dir, stateRoot, snap!, txns, opts);

  // THE PROPERTY, stated twice. A path test alone would pass for a path that merely LOOKS outside,
  // and a file-listing test alone would pass if the write silently did nothing.
  const path = resolve(snapshotPathFor(fx.dir, stateRoot));
  assert.ok(!path.startsWith(resolve(fx.dir)), `snapshot landed inside the record: ${path}`);
  assert.ok(existsSync(path), "nothing was written, so the listing below proves nothing");
  assert.deepEqual(everyFileUnder(fx.dir), before, "the record directory gained or lost a file");
});

test("two records with the same basename in different roots do not collide", (t) => {
  const root = tmpDirFor(t, "snapshot-store-collide");
  const stateRoot = tmpDirFor(t, "snapshot-store-collide-state");
  const a = snapshotPathFor(join(root, "one", "notes.zettel"), stateRoot);
  const b = snapshotPathFor(join(root, "two", "notes.zettel"), stateRoot);
  assert.notEqual(a, b);
  // And a record whose name tries to climb out lands inside `stateRoot` regardless, because the
  // path is a HASH of the resolved directory rather than any part of its name.
  const evil = snapshotPathFor(join(root, "..", "..", "etc", "x.zettel"), stateRoot);
  assert.ok(resolve(evil).startsWith(resolve(stateRoot)), evil);
});

test("round trip on a clear record returns the snapshot it was given", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-clear");
  const { baseJson, txns, cls, opts } = reading(fx);
  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!;

  writeSnapshot(fx.dir, stateRoot, snap, txns, opts);
  const back = readSnapshot(fx.dir, stateRoot, txns, cls, opts);

  assert.notEqual(back, null, "a snapshot written a moment ago did not come back");
  assert.deepEqual(back, snap);
});

test("round trip on a sealed record returns the snapshot, and the file holds no plaintext", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-sealed");
  const { baseJson, txns, cls, opts } = reading(fx);
  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!;

  writeSnapshot(fx.dir, stateRoot, snap, txns, opts);
  const bytes = readFileSync(snapshotPathFor(fx.dir, stateRoot), "utf8");

  // NON-VACUITY FIRST. Asserting "the ciphertext does not contain X" is worthless unless the
  // plaintext contains X — and this is the founder's first paragraph, written by the fixture.
  const probe = "First paragraph, by the founder.";
  assert.ok(snap.baseJson.includes(probe), "fixture changed: the probe is not in the plaintext");
  assert.ok(!bytes.includes(probe), "a sealed record's snapshot was written in the clear");

  assert.deepEqual(readSnapshot(fx.dir, stateRoot, txns, cls, opts), snap);
});

test("no key, no file: a sealed record whose key this reader lacks is never written in the clear", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-nokey");
  const empty = tmpDirFor(t, "snapshot-store-nokey-keys");
  const { baseJson, txns, cls, opts } = reading(fx);
  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, { keysRoot: fx.keysRoot })!;

  // The same snapshot, offered by a reader holding no keys at all. A plaintext file here would be
  // a leak of end-to-end encrypted content, which is the one outcome that cannot be undone.
  writeSnapshot(fx.dir, stateRoot, snap, txns, { keysRoot: empty });
  assert.ok(!existsSync(snapshotPathFor(fx.dir, stateRoot)), "wrote a file without a key to seal it");
});

test("a reader without the key gets null, not a throw", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-stranger");
  const empty = tmpDirFor(t, "snapshot-store-stranger-keys");
  const { baseJson, txns, cls, opts } = reading(fx);
  writeSnapshot(fx.dir, stateRoot, buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!, txns, opts);

  // Ordinary, not a defect: this reader simply cannot open that epoch. Full replay is the answer,
  // and it must not lose the file on the way — a stranger's read is not evidence of corruption.
  assert.equal(readSnapshot(fx.dir, stateRoot, txns, cls, { keysRoot: empty }), null);
  assert.ok(existsSync(snapshotPathFor(fx.dir, stateRoot)), "a stranger's read dropped the cache");
});

test("an absent, unparseable, or foreign-version file is null", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-junk");
  const { baseJson, txns, cls, opts } = reading(fx);
  const path = snapshotPathFor(fx.dir, stateRoot);

  assert.equal(readSnapshot(fx.dir, stateRoot, txns, cls, opts), null, "absent");

  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!;
  writeSnapshot(fx.dir, stateRoot, snap, txns, opts);
  assert.notEqual(readSnapshot(fx.dir, stateRoot, txns, cls, opts), null, "the good file must read back");

  const good = readFileSync(path, "utf8");

  writeFileSync(path, "{not json", "utf8");
  assert.equal(readSnapshot(fx.dir, stateRoot, txns, cls, opts), null, "unparseable");

  const parsed = JSON.parse(good) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...parsed, store: 99 }), "utf8");
  assert.equal(readSnapshot(fx.dir, stateRoot, txns, cls, opts), null, "a version this build does not know");
});

test("a moved epoch retires the snapshot", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-epoch");
  const { baseJson, txns, cls, opts } = reading(fx);
  const path = snapshotPathFor(fx.dir, stateRoot);
  writeSnapshot(fx.dir, stateRoot, buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!, txns, opts);

  const good = JSON.parse(readFileSync(path, "utf8")) as { snapshot: { epochTips: string[] | null } };
  // SABOTAGE THE FIELD THAT EXISTS. The plan said `epoch`; the type is `epochTips`, a sorted SET —
  // setting the wrong name leaves the real field valid and the case passes proving nothing (audit
  // row 4). So assert the field is there before moving it.
  assert.ok(Array.isArray(good.snapshot.epochTips) && good.snapshot.epochTips.length > 0,
    "fixture has no epoch tips to move");
  const moved = { ...good, snapshot: { ...good.snapshot, epochTips: ["epoch-that-never-was"] } };
  writeFileSync(path, JSON.stringify(moved), "utf8");

  assert.equal(readSnapshot(fx.dir, stateRoot, txns, cls, opts), null,
    "a snapshot built under a retired epoch was accepted");
});

test("dropSnapshot removes it, and dropping one that is gone is the same outcome", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-drop");
  const { baseJson, txns, cls, opts } = reading(fx);
  writeSnapshot(fx.dir, stateRoot, buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!, txns, opts);
  assert.ok(existsSync(snapshotPathFor(fx.dir, stateRoot)));

  dropSnapshot(fx.dir, stateRoot);
  assert.ok(!existsSync(snapshotPathFor(fx.dir, stateRoot)));
  dropSnapshot(fx.dir, stateRoot); // again, on nothing
  assert.equal(readSnapshot(fx.dir, stateRoot, txns, cls, opts), null);
});

/**
 * THE TRIPWIRE.
 *
 * `writeSnapshot` calls `sealBase`, which takes no filename: it hardcodes `BASE_FILE_NAME`
 * internally (`seal.ts:148`), as does `unsealBase` (`seal.ts:160`). So sealing a snapshot under its
 * own path is UNCONSTRUCTIBLE through that door — but `sealContent` takes a `fileName` and is one
 * import away, and "the name should match the path" is a plausible-sounding refactor.
 *
 * The plan claimed such a file "decrypts to nothing, silently". It does not. `fileName` is in BOTH
 * the HKDF key derivation (`contentSubkey`) and the GCM additional data (`contentAad`), so the tag
 * fails and it THROWS. This test pins that, because the reader one level up is built on the throw:
 * a silent `null` would be read as ordinary staleness and the corruption would never be reported.
 */
test("a content seal opened under a different name throws, rather than returning nothing", () => {
  const fx = signedSealedRecord();
  const cls = classifyRecord(reading(fx).txns);
  assert.equal(cls.kind, "signed");
  const salt = cls.kind === "signed" ? cls.salt : null;
  assert.notEqual(salt, null, "a sealed fixture must carry a record salt");

  const epochKey = Buffer.alloc(32, 7);
  const plaintext = JSON.stringify({ hello: "world" });
  const enc = sealContent({
    epochKey, recordSalt: salt!, epochName: "e1", fileName: "snapshots/deadbeef.json", plaintext,
  });

  // Same key, same salt, same epoch, same bytes — only the NAME differs.
  assert.throws(
    () => unsealContent({ epochKey, recordSalt: salt!, epochName: "e1", fileName: "base.json", enc }),
    /authenticate/i,
    "a mis-named seal returned instead of throwing; the reader's corruption path is now unreachable",
  );

  // NON-VACUITY: under its own name it opens cleanly, so the throw above is about the name and
  // nothing else.
  assert.equal(
    unsealContent({ epochKey, recordSalt: salt!, epochName: "e1", fileName: "snapshots/deadbeef.json", enc }),
    plaintext,
  );
});

/** A guard against the refactor itself: the store must not be passing a path as a seal name. */
test("the sealed snapshot on disk opens under base.json, the name the store seals with", (t) => {
  const fx = signedSealedRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-name");
  const { baseJson, txns, cls, opts } = reading(fx);
  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!;
  writeSnapshot(fx.dir, stateRoot, snap, txns, opts);

  const stored = JSON.parse(readFileSync(snapshotPathFor(fx.dir, stateRoot), "utf8")) as {
    sealed: boolean; base: string;
  };
  assert.equal(stored.sealed, true);
  const envelope = JSON.parse(stored.base) as { tv: number; epoch: string; enc: string };
  assert.equal(envelope.tv, 2, "not a sealed-base envelope; the store changed its seal door");
  assert.ok(typeof envelope.enc === "string" && envelope.enc.length > 0);
});

test("the write is atomic, and leaves no temp files behind", (t) => {
  const fx = signedClearRecord();
  const stateRoot = tmpDirFor(t, "snapshot-store-atomic");
  const { baseJson, txns, opts } = reading(fx);
  const snap = buildSnapshot(baseJson, causalPrefix(txns, 3), fx.dir, opts)!;

  // Reads trigger writes now, so two opens of one record can write at once. Whichever lands last
  // wins; what must never happen is a reader meeting a half-written file.
  writeSnapshot(fx.dir, stateRoot, snap, txns, opts);
  writeSnapshot(fx.dir, stateRoot, snap, txns, opts);

  const dir = dirname(snapshotPathFor(fx.dir, stateRoot));
  const strays = readdirSync(dir).filter((f) => f.endsWith(".tmp"));
  assert.deepEqual(strays, [], "a temp file survived the write");
  assert.equal(readdirSync(dir).length, 1, "one record, one snapshot file");
  assert.notEqual(readSnapshot(fx.dir, stateRoot, txns, classifyRecord(txns), opts), null);
});
