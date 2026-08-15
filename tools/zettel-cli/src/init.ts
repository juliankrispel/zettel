import { mkdirSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { doc as emptyDocOf, marker, tx, spliceAt, serialize, positionCount, type Doc, type Allocator } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { withTxnDoor, withTxnMessage, writeTxn } from "./doc-io.ts";
import { recordDirName } from "./shelf.ts";

// Built via serialize(), not hand-written JSON: the persistence envelope (`v: FORMAT_VERSION`
// in serialize.ts) is @zettel/model's to own, and an empty base is exactly `serialize(doc())`
// with no runs/markOps — asking the format for its own empty value keeps this in lockstep with
// FORMAT_VERSION rather than pinning a literal that drifts the moment the format bumps.
const EMPTY_BASE = serialize(emptyDocOf());

const digestOf = (json: string): string => "sha256:" + createHash("sha256").update(json).digest("hex").slice(0, 16);

// `zettel init <dir>` — creates a fresh record. Writes an empty base
// (serialize()'s own empty envelope: runs:[], markOps:[]) then a single
// "birth marker" transaction under the running seat. The marker is a
// paragraph so the newly-init'd doc is mountable as an empty paragraph the
// moment `zettel edit` opens it.
//
// The seat owns the birth transaction (row 14's identity rule). A caller
// that reaches here with an empty seat is a caller bug, not user input; we
// throw loudly so the dispatch layer (index.ts) can decide how to surface it.
export const cmdInit = (typed: string, seat: string, message: string | null = null): string => {
  // THE NAME IS SETTLED BEFORE ANYTHING TOUCHES THE DISK. `recordDirName` is this function's first
  // act and `mkdirSync` is downstream of it, which is what makes "a refusal creates nothing"
  // structural rather than a promise -- see G-B4, which keeps it true after someone reorders this.
  const named = recordDirName(typed);
  if (named.kind === "refused") throw new Error(named.reason);
  const dir = named.path;

  if (!seat) throw new Error("zettel init: no agent identity for the birth transaction");
  if (existsSync(dir) && readdirSync(dir).length > 0) {
    // NAMED BY ITS REAL PATH: the caller may have typed `plainbox`, and the directory that is not
    // empty is `plainbox.zettel`.
    throw new Error(`zettel init: ${dir} is not empty`);
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "base.json"), EMPTY_BASE);

  // Load the empty base into a Client and use its `edit` path to mint the
  // birth marker -- same allocator + range-token filename shape every other
  // write verb produces (row 1's allocator rule inherited for free).
  const client = new Client(seat, EMPTY_BASE);
  const file = client.edit((doc: Doc, alloc: Allocator) => {
    const id = alloc.alloc(1)[0]!;
    return tx({ origin: "init", agent: seat },
      spliceAt(doc, 0, 0, [marker(id, "paragraph")]));
  }, 0); // time=0 is a claimed timestamp; init has no meaningful wall-time claim
  writeTxn(dir, withTxnDoor(withTxnMessage(file, message), "init"));

  const doc = client.doc;
  console.log(`zettel init ${dir}`);
  console.log(`  seat        : ${seat}`);
  // Only when the name actually moved. Saying it every time would train people to skim the one
  // line that reports a surprise.
  if (named.corrected) {
    console.log(`  named       : you typed '${typed}' — records are '*.zettel', so this is '${basename(dir)}'`);
  }
  console.log(`  txns=1 · positions=${positionCount(doc)} · digest=${digestOf(serialize(doc))}`);
  // Records-are-cheap rule: if THIS record misbehaves later (undo does the wrong thing, the
  // doc won't converge, anything that looks like a birth-time defect), don't `rm -rf` it to
  // try again -- preserve the directory. A deleted misbehaving record is a diagnosis you can
  // never re-run; a fresh `zettel init` costs nothing, but the evidence in a bad one does not.
  console.log("  note        : if this record misbehaves, keep the directory -- it's evidence, and records are cheap");
  return dir;
};
