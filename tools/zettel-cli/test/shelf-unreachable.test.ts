import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../src/shelf.ts";

// A ROOT CAN FAIL IN TWO PLACES, AND ONLY ONE OF THEM USED TO BE VISIBLE.
//
// `realpathSync` catches the volume that is gone. `readdirSync` catches the volume that is still
// mounted and cannot be listed -- and that one was swallowed by the catch meant for unreadable
// SUBdirectories, because the first thing the walk pops is the root itself.

const record = (dir: string): void => {
  mkdirSync(join(dir, "txns"), { recursive: true });
  writeFileSync(join(dir, "base.json"), JSON.stringify({ blocks: [] }));
};

const bootRoot = (...names: readonly string[]): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "unreachable-")));
  for (const name of names) record(join(root, `${name}.zettel`));
  return root;
};

test("strict is the DEFAULT -- an absent root still throws, so no existing caller shifts", () => {
  assert.throws(() => scan(["/no/such/root"]), /does not exist or cannot be read/u);
});

test("report: an absent root is named with a reason instead of thrown", () => {
  const good = bootRoot("margin");
  const out = scan([good, "/no/such/root"], { onUnreachableRoot: "report" });
  assert.equal(out.docs.length, 1, "the reachable root still yields its document");
  assert.equal(out.unreachable.length, 1);
  assert.equal(out.unreachable[0]!.root, "/no/such/root");
  assert.match(out.unreachable[0]!.reason, /ENOENT|does not exist/u);
});

test("report: a root that RESOLVES but cannot be LISTED is reported, not silently skipped", () => {
  const good = bootRoot("margin");
  const blind = realpathSync(mkdtempSync(join(tmpdir(), "blind-")));
  record(join(blind, "hidden.zettel"));
  chmodSync(blind, 0o000); // resolves, refuses to list -- the unmounted-volume shape
  try {
    const out = scan([good, blind], { onUnreachableRoot: "report" });
    assert.equal(out.docs.length, 1, "only the readable root's document is found");
    assert.equal(out.unreachable.length, 1, "the unlistable ROOT must not read as ordinary noise");
    assert.equal(out.unreachable[0]!.root, blind);
  } finally {
    chmodSync(blind, 0o700);
  }
});

test("a subdirectory that cannot be listed stays NOISE -- that judgement is unchanged", () => {
  const root = bootRoot("margin");
  const deaf = join(root, "deaf");
  mkdirSync(deaf, { recursive: true });
  chmodSync(deaf, 0o000);
  try {
    const out = scan([root], { onUnreachableRoot: "report" });
    assert.equal(out.unreachable.length, 0, "only the ROOT is a mistake; below it is noise");
    assert.equal(out.docs.length, 1);
  } finally {
    chmodSync(deaf, 0o700);
  }
});

test("strict throws for the unlistable root too, not only the absent one", () => {
  const blind = realpathSync(mkdtempSync(join(tmpdir(), "blind-strict-")));
  chmodSync(blind, 0o000);
  try {
    assert.throws(() => scan([blind]), /could not be listed/u);
  } finally {
    chmodSync(blind, 0o700);
  }
});
