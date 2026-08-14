import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordDirName } from "../src/shelf.ts";

// tools/zettel-cli runs its tests via `node --test` (see package.json), not vitest.

const refusal = (typed: string): string => {
  const r = recordDirName(typed);
  assert.equal(r.kind, "refused", `expected ${JSON.stringify(typed)} to be refused, got ${JSON.stringify(r)}`);
  return r.kind === "refused" ? r.reason : "";
};

const accepted = (typed: string): { path: string; corrected: boolean } => {
  const r = recordDirName(typed);
  assert.equal(r.kind, "ok", `expected ${JSON.stringify(typed)} to be accepted, got ${JSON.stringify(r)}`);
  return r.kind === "ok" ? { path: r.path, corrected: r.corrected } : { path: "", corrected: false };
};

// ---- correction ------------------------------------------------------------

test("a bare name gains the suffix, and says it was corrected", () => {
  assert.deepEqual(accepted("plainbox"), { path: "plainbox.zettel", corrected: true });
});

test("a name that already carries the suffix is untouched, and is NOT reported as corrected", () => {
  assert.deepEqual(accepted("plainbox.zettel"), { path: "plainbox.zettel", corrected: false });
});

test("a trailing slash is stripped before the suffix is considered", () => {
  assert.deepEqual(accepted("plainbox/"), { path: "plainbox.zettel", corrected: true });
  assert.deepEqual(accepted("plainbox.zettel/"), { path: "plainbox.zettel", corrected: false });
});

test("correction keeps the parent the caller typed, and stays relative if they were", () => {
  assert.deepEqual(accepted("notes/plainbox"), { path: "notes/plainbox.zettel", corrected: true });
  assert.deepEqual(accepted("/srv/notes/plainbox"), { path: "/srv/notes/plainbox.zettel", corrected: true });
});

// ---- refusals, each asserted on its OWN reason ------------------------------

test("an empty basename is refused as naming no record — NOT as a dot-name", () => {
  const why = refusal("/");
  assert.match(why, /names no record/);
  assert.doesNotMatch(why, /dot-named/, "one predicate catches both, but the message is chosen by cause");
  assert.match(refusal(""), /names no record/);
});

test("`.` and `..` are refused as dot-names, naming the mechanism", () => {
  assert.match(refusal("."), /dot-named/);
  assert.match(refusal(".."), /dot-named/);
});

test("a hidden name is refused for the same reason as `.`", () => {
  assert.match(refusal(".notes"), /dot-named/);
});

test("a case-variant suffix is refused with the name the caller meant", () => {
  const why = refusal("Foo.ZETTEL");
  assert.match(why, /ends in '\.zettel' exactly/);
  assert.match(why, /"Foo\.zettel"/);
});

test("a double suffix is refused, naming the mechanism and the fix", () => {
  const why = refusal("Foo.zettel.zettel");
  assert.match(why, /ends in '\.zettel' once/);
  assert.match(why, /"Foo\.zettel\.zettel"/);
  assert.match(why, /"Foo\.zettel"/);
});

test("a double suffix is still refused with a trailing slash stripped first", () => {
  const why = refusal("Foo.zettel.zettel/");
  assert.match(why, /ends in '\.zettel' once/);
  assert.match(why, /"Foo\.zettel\.zettel"/);
});

// ---- nesting (touches the filesystem, because `scan()` does) ----------------

test("a record inside a record is refused, naming the enclosing record", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-name-nest-"));
  try {
    mkdirSync(join(root, "outer.zettel"), { recursive: true });
    const why = refusal(join(root, "outer.zettel", "notes"));
    assert.match(why, /cannot live inside another record/);
    assert.match(why, /outer\.zettel/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("nesting is caught THROUGH A SYMLINK — the check realpaths, because scan() does", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-name-link-"));
  try {
    mkdirSync(join(root, "outer.zettel"), { recursive: true });
    symlinkSync(join(root, "outer.zettel"), join(root, "link"));
    // Lexically `<root>/link/notes` has no `.zettel` ancestor. On disk it is inside one, which is
    // the only view `scan()` has.
    assert.match(refusal(join(root, "link", "notes")), /cannot live inside another record/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an ordinary parent that merely EXISTS is not mistaken for nesting", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-name-plain-"));
  try {
    assert.deepEqual(accepted(join(root, "plainbox")), { path: join(root, "plainbox.zettel"), corrected: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
