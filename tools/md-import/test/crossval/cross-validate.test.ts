import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
// The REAL model functions (ADR 015), imported by relative path from the rebased
// workspace and run under the tsx loader (the model's internal `.js` specifiers need it) —
// see package.json's `test:model` script. A relative import (not a bare `@zettel/model`
// specifier) means the gate needs no node_modules symlink and reproduces on a fresh checkout.
// This file is deliberately NOT matched by the zero-dep `node --test test/*.test.ts` glob.
import { serialize, deserialize, canonicalJson as modelCanonicalJson } from "../../../../packages/model/src/index.ts";
import { importMarkdown } from "../../src/import.ts";
import { canonicalJson as ourCanonicalJson } from "../../src/canonical-json.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(join(HERE, "..", "fixtures", name), "utf8");

// The gate the Phase-1 report proposed: the importer's hand-built JSON must be a genuine
// ADR-015 canonical document — it round-trips through the real model byte-for-byte, and our
// standalone stringifier agrees with the model's on the same value.
for (const name of ["rich.md", "first-principles.md"]) {
  test(`${name}: serialize(deserialize(out)) === out (real model)`, () => {
    const out = importMarkdown(fixture(name));
    assert.equal(serialize(deserialize(out)), out);
  });

  test(`${name}: our canonicalJson is byte-identical to the model's`, () => {
    const out = importMarkdown(fixture(name));
    const value = JSON.parse(out);
    assert.equal(ourCanonicalJson(value), modelCanonicalJson(value));
    assert.equal(ourCanonicalJson(value), out);
  });
}
