// THE NOTEBOOK, MADE FOR REAL — custody and the grant door, not fakes agreeing with each other.
//
// notebooks.test.ts pins the rules against stubs, which is where the rules belong. This one
// answers the question stubs cannot: does a notebook actually come into existence, signed, owned
// by the person, with exactly one staff able to write in it?
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyRecord } from "@zettel/collaboration";
import { readDir } from "../src/doc-io.ts";
import { custodyHandlers } from "../src/custody.ts";
import { grantAtDoor } from "../src/identity-door.ts";
import { ensureNotebook, notebookName } from "../src/notebooks.ts";

const home = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));

test("a staff's notebook is born signed, founded by the person, and writable by that staff alone", () => {
  const heldRoot = home("notebook-held-");
  const keysRoot = home("notebook-keys-");
  const custody = custodyHandlers(heldRoot, { keysRoot });
  const resolveDir = (name: string): { readonly dir: string } | null => {
    const dir = join(heldRoot, `${name}.zettel`);
    try { readDir(dir); return { dir }; } catch { return null; }
  };
  const grant = grantAtDoor({ resolveDir }, keysRoot);

  const first = ensureNotebook({ seat: "archivist/claude", owner: "julian", custody, resolveDir, grant });
  assert.deepEqual(first, { kind: "ready", name: notebookName("archivist/claude"), created: true });

  const dir = join(heldRoot, `${notebookName("archivist/claude")}.zettel`);
  const cls = classifyRecord(readDir(dir).txns);
  assert.equal(cls.kind, "signed", "a notebook is signed, so no CLI verb can write to it");
  if (cls.kind !== "signed") throw new Error("unreachable");
  assert.equal(cls.founder, "julian", "the person founds it — the staff is a member, not the authority");
  assert.ok(cls.authorized.has("archivist/claude"), "its own staff holds a key");
  assert.deepEqual([...cls.authorized.keys()].sort(), ["archivist/claude", "julian"],
    "founder and staff, nobody else: the grant set IS who may instruct this staff");

  // IDEMPOTENT BY THE SHELF: a second cold start finds the record and mints nothing.
  const again = ensureNotebook({ seat: "archivist/claude", owner: "julian", custody, resolveDir, grant });
  assert.deepEqual(again, { kind: "ready", name: notebookName("archivist/claude"), created: false });
  assert.equal(readDir(dir).txns.length, cls.valid.size, "no second birth, no second grant");
  assert.equal(cls.regime, "clear", "readable: the owner can read what their staff was told");
});

test("two runners sharing a first segment get two notebooks, not one", () => {
  const heldRoot = home("notebook-held-two-");
  const keysRoot = home("notebook-keys-two-");
  const custody = custodyHandlers(heldRoot, { keysRoot });
  const resolveDir = (name: string): { readonly dir: string } | null => {
    const dir = join(heldRoot, `${name}.zettel`);
    try { readDir(dir); return { dir }; } catch { return null; }
  };
  const grant = grantAtDoor({ resolveDir }, keysRoot);

  const claude = ensureNotebook({ seat: "archivist/claude", owner: "julian", custody, resolveDir, grant });
  const codex = ensureNotebook({ seat: "archivist/codex", owner: "julian", custody, resolveDir, grant });
  assert.equal(claude.kind, "ready");
  assert.equal(codex.kind, "ready");
  assert.notEqual(claude.kind === "ready" ? claude.name : "", codex.kind === "ready" ? codex.name : "");

  const codexDir = join(heldRoot, `${notebookName("archivist/codex")}.zettel`);
  const cls = classifyRecord(readDir(codexDir).txns);
  if (cls.kind !== "signed") throw new Error("a notebook is signed");
  assert.ok(!cls.authorized.has("archivist/claude"), "one staff cannot instruct another's notebook");
});
