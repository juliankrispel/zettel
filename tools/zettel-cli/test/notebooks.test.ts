// The notebook's rules, asserted where they are decided rather than through a running supervisor:
// who founds one, who may write in it, and what happens when a host cannot make one at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ensureNotebook, notebookName } from "../src/notebooks.ts";

const custodyThatRecords = () => {
  const births: { name: string; seat: string; clear: boolean | undefined }[] = [];
  return {
    births,
    birth: (name: string, seat: string, opts?: { readonly clear?: boolean }) => {
      births.push({ name, seat, clear: opts?.clear });
      return {};
    },
  };
};

test("a seat's notebook is named from the whole seat, so two runners under one name cannot share one", () => {
  assert.equal(notebookName("archivist/claude"), "archivist-claude's notebook");
  assert.equal(notebookName("archivist/codex"), "archivist-codex's notebook");
  assert.notEqual(notebookName("archivist/claude"), notebookName("archivist/codex"));
});

test("it is founded by the person and granted to the staff, born signed and readable", () => {
  const custody = custodyThatRecords();
  const grants: unknown[] = [];
  const home = ensureNotebook({
    seat: "archivist/claude", owner: "julian", custody,
    resolveDir: () => null,
    grant: (args) => { grants.push(args); return { ok: true }; },
  });
  assert.deepEqual(home, { kind: "ready", name: "archivist-claude's notebook", created: true });
  // The FOUNDER is the person: the seat on the birth transaction is the owner's, never the staff's.
  assert.deepEqual(custody.births, [{ name: "archivist-claude's notebook", seat: "julian", clear: true }]);
  assert.deepEqual(grants, [{ record: "archivist-claude's notebook", seat: "julian", grantee: "archivist/claude" }]);
});

test("an existing notebook is the notebook: nothing is born and nothing is granted twice", () => {
  const custody = custodyThatRecords();
  const grants: unknown[] = [];
  const home = ensureNotebook({
    seat: "archivist/claude", owner: "julian", custody,
    resolveDir: (name) => (name === "archivist-claude's notebook" ? { dir: "/held/archivist-claude" } : null),
    grant: (args) => { grants.push(args); return { ok: true }; },
  });
  assert.deepEqual(home, { kind: "ready", name: "archivist-claude's notebook", created: false });
  assert.deepEqual(custody.births, []);
  assert.deepEqual(grants, []);
});

test("a host with no seat of its own gets no notebook, rather than one founded under the staff", () => {
  const custody = custodyThatRecords();
  const home = ensureNotebook({
    seat: "archivist/claude", owner: null, custody,
    resolveDir: () => null,
    grant: () => ({ ok: true }),
  });
  assert.equal(home.kind, "refused");
  assert.match(home.kind === "refused" ? home.reason : "", /founded by the person/);
  assert.deepEqual(custody.births, [], "nothing is written when the founder is missing");
});

test("a host holding no custody refuses by name", () => {
  const home = ensureNotebook({
    seat: "archivist/claude", owner: "julian", custody: null,
    resolveDir: () => null,
    grant: () => ({ ok: true }),
  });
  assert.equal(home.kind, "refused");
  assert.match(home.kind === "refused" ? home.reason : "", /no custody/);
});

test("a refused grant refuses the notebook: a record the staff cannot write is not its memory", () => {
  const custody = custodyThatRecords();
  const home = ensureNotebook({
    seat: "archivist/claude", owner: "julian", custody,
    resolveDir: () => null,
    grant: () => ({ ok: false, refusal: "no key for archivist/claude in this keystore" }),
  });
  assert.equal(home.kind, "refused");
  assert.match(home.kind === "refused" ? home.reason : "", /no key for archivist\/claude/);
  // THE RECORD STAYS. Records are cheap and append-only; a half-made one is evidence, and this
  // repo's rule is to preserve a misbehaving record rather than delete it to try again.
  assert.equal(custody.births.length, 1);
});

test("this host's own seat has no staff notebook", () => {
  const home = ensureNotebook({
    seat: "julian", owner: "julian", custody: custodyThatRecords(),
    resolveDir: () => null,
    grant: () => ({ ok: true }),
  });
  assert.equal(home.kind, "refused");
});
