import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { claimButlerLock, liveButlerLock, readButlerLock, butlerLockPath } from "../src/lock.ts";

// Unit-level coverage for the two-butlers guard's filesystem claim. See lock.ts's header for
// the incident this exists to prevent. Butler.test.ts and single-instance.test.ts cover the
// CLI-process behavior (refusal text, reuse); this file pins the primitive underneath it.

const tmp = (): string => mkdtempSync(join(tmpdir(), "butler-lock-"));
const cleanup = (dir: string): void => rmSync(dir, { recursive: true, force: true });

// A pid guaranteed to be dead by the time this returns: a synchronous child that has already
// exited. Its pid is real (the OS assigned it) but no process answers to it any more.
const deadPid = (): number => spawnSync(process.execPath, ["-e", "process.exit(0)"]).pid!;

test("claimButlerLock succeeds on an empty directory and records pid/port/startedAt", () => {
  const dir = tmp();
  try {
    const claim = claimButlerLock(dir, 4321);
    assert.equal(claim.ok, true);
    const onDisk = readButlerLock(dir);
    assert.equal(onDisk?.pid, process.pid);
    assert.equal(onDisk?.port, 4321);
    assert.equal(typeof onDisk?.startedAt, "number");
  } finally {
    cleanup(dir);
  }
});

test("a second claim against a live lock refuses and names the existing claim", () => {
  const dir = tmp();
  try {
    const first = claimButlerLock(dir, 4321);
    assert.equal(first.ok, true);
    const second = claimButlerLock(dir, 4322);
    assert.equal(second.ok, false);
    if (second.ok) return;
    assert.equal(second.existing.pid, process.pid, "the live claimant is THIS process in-test");
    assert.equal(second.existing.port, 4321, "the refusal must report the port already claimed, not the new request");
  } finally {
    cleanup(dir);
  }
});

test("liveButlerLock is null when no lock file exists", () => {
  const dir = tmp();
  try {
    assert.equal(liveButlerLock(dir), null);
  } finally {
    cleanup(dir);
  }
});

test("a lock naming a dead pid is stale: liveButlerLock ignores it and claimButlerLock reclaims it", () => {
  const dir = tmp();
  try {
    const pid = deadPid();
    writeFileSync(butlerLockPath(dir), JSON.stringify({ pid, port: 1111, startedAt: 1 }));
    assert.equal(liveButlerLock(dir), null, "a dead pid must not read as a live lock");
    const claim = claimButlerLock(dir, 2222);
    assert.equal(claim.ok, true, "a stale lock must be reclaimed silently, not treated as a conflict");
    const onDisk = readButlerLock(dir);
    assert.equal(onDisk?.pid, process.pid);
    assert.equal(onDisk?.port, 2222);
  } finally {
    cleanup(dir);
  }
});

test("release() removes a lock this process owns, and is a no-op the second time", () => {
  const dir = tmp();
  try {
    const claim = claimButlerLock(dir, 4321);
    assert.equal(claim.ok, true);
    if (!claim.ok) return;
    assert.ok(existsSync(butlerLockPath(dir)));
    claim.release();
    assert.equal(existsSync(butlerLockPath(dir)), false);
    assert.doesNotThrow(() => claim.release());
  } finally {
    cleanup(dir);
  }
});

test("release() never deletes a lock file this process no longer owns", () => {
  const dir = tmp();
  try {
    const claim = claimButlerLock(dir, 4321);
    assert.equal(claim.ok, true);
    if (!claim.ok) return;
    // Simulate the file having been reclaimed by a different pid since our claim (e.g. this
    // process's lock went stale and a fresh butler already took over) -- release() must check
    // ownership rather than unconditionally unlink whatever is on disk.
    writeFileSync(butlerLockPath(dir), JSON.stringify({ pid: process.pid + 1, port: 9, startedAt: 9 }));
    claim.release();
    assert.ok(existsSync(butlerLockPath(dir)), "release() deleted a lock it no longer owns");
  } finally {
    cleanup(dir);
  }
});

test("updatePort rewrites the port field while preserving pid and startedAt", () => {
  const dir = tmp();
  try {
    const claim = claimButlerLock(dir, 0);
    assert.equal(claim.ok, true);
    if (!claim.ok) return;
    const before = readButlerLock(dir)!;
    claim.updatePort(9999);
    const after = readButlerLock(dir)!;
    assert.equal(after.port, 9999, "port 0 ('any free port') must be replaced by the port actually bound");
    assert.equal(after.pid, before.pid);
    assert.equal(after.startedAt, before.startedAt);
  } finally {
    cleanup(dir);
  }
});

test("readButlerLock treats malformed JSON as no lock", () => {
  const dir = tmp();
  try {
    writeFileSync(butlerLockPath(dir), "not json");
    assert.equal(readButlerLock(dir), null);
  } finally {
    cleanup(dir);
  }
});

test("readButlerLock treats a lock missing required fields as no lock", () => {
  const dir = tmp();
  try {
    writeFileSync(butlerLockPath(dir), JSON.stringify({ pid: 1 }));
    assert.equal(readButlerLock(dir), null);
  } finally {
    cleanup(dir);
  }
});
