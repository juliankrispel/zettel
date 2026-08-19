#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import {
  arrayStore, spliceAt, positionCount, serializePositionId, resolveAnchor, retireMark,
  type Doc, type Run, type Op, type MarkOp, type Transaction, type Allocator,
} from "@zettel/model";
import { glossIsland } from "@zettel/island-gloss";
import { Client } from "../../collab-proto/src/client-core.ts";
import type { TxnFile } from "../../collab-proto/src/doc-dir.ts";

// Task 7: a one-shot, APPEND-ONLY migration of the live homepage record's OLD string-valued
// gloss/xrefgloss marks into `gloss` model islands (Task 1-2's @zettel/island-gloss) + handle
// marks — the exact representation Task 3/4's read/build path (tools/homepage/src/record.ts)
// already expects. Mints exactly ONE new txn file, entirely under a FRESH agent id
// (CLAUDE.md's collab protocol, non-negotiable): never edits, deletes, or mints into any
// other agent's id space — in particular never into `import/html`'s (that would collide
// with existing ids and orphan anchors elsewhere in the record).
//
// The algorithm (per mark op needing migration):
//   1. Mint a one-paragraph `gloss` island whose "body" slot holds the OLD slip text,
//      ids all in this migration's own counter space. Splice every migrated mark's island
//      into the doc in one batch, appended after all existing content (a pure insert).
//   2. Retire the old mark BY NAME (ADR 019): append a `remove` mark op whose `target` is the
//      original op's id, over the original's own Anchor objects (`retireMark` copies them —
//      exact, and no bias mismatch is possible), then append a new `add` mark op, same anchors,
//      same type, whose value is `serializePositionId(islandId)` — the handle record.ts's
//      jsonToBlocks/slipByHandle already knows how to resolve back into the slip text.
//
// Why by name, and not by order: this file used to claim the migration won because the new add
// is "always the LAST entry for that (type, exact resolved range) in the final doc.markOps",
// append/replay order being what retired the old mark. That was FALSE, and it is the defect
// this whole ADR exists to fix — `serialize()` canonicalizes markOps into pidCompare
// (agent-name-first) order and EVERY render path serializes first, so at render time "last" is
// "alphabetically greatest author", and `import/html` beats `cc/gloss-migrate` every time. The
// migration was silently reverted at render. The old comment's own premise was right — a
// "cc/…" op can never outrank an "import/html" one by id (ADR 012 §(c)) — it just drew the
// wrong conclusion from it, trusting an order that serialization does not preserve. Naming the
// id removes ordering from the question entirely: no order, append, replay or canonical, can
// revive an op that a remove has named. See docs/mark-lww-atemporality-finding.md.

export const AGENT = "cc/gloss-migrate";
const GLOSS_TYPES = new Set<string>(["gloss", "xrefgloss"]);

// ---- doc directory on disk (mirrors tools/zettel-cli/src/index.ts's readDir/writeTxn) ----

const readDir = (dir: string): { baseJson: string; txns: TxnFile[] } => {
  const basePath = join(dir, "base.json");
  if (!existsSync(basePath)) throw new Error(`migrate-gloss-to-island: no base.json in ${dir}`);
  const txnsDir = join(dir, "txns");
  const txns: TxnFile[] = [];
  const walk = (d: string, prefix: string): void => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else if (e.name.endsWith(".json")) txns.push({ name: rel, json: readFileSync(join(d, e.name), "utf8") });
    }
  };
  walk(txnsDir, "");
  return { baseJson: readFileSync(basePath, "utf8"), txns };
};

const writeTxn = (dir: string, file: TxnFile): void => {
  const target = join(dir, "txns", file.name);
  mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target)) throw new Error(`migrate-gloss-to-island: txn ${file.name} already exists (append-only)`);
  writeFileSync(target, file.json);
};

// ---- migration targets -------------------------------------------------------------------

// A gloss/xrefgloss "add" mark op needs migrating iff its value is a plain string that is
// NOT already the handle of a gloss island actually present in the doc (i.e. not already
// migrated). Checked against the doc's real islands rather than by string shape (e.g. trying
// to parse a PositionId token) — a slip that happens to look like a handle token is still a
// plain slip if no island with that id exists.
const existingGlossHandles = (doc: Doc): Set<string> => {
  const out = new Set<string>();
  for (const r of doc.store.runs()) if (r.kind === "island" && r.islandType === "gloss") out.add(serializePositionId(r.id));
  return out;
};

// The op that CURRENTLY governs a given (type, exact resolved [s,e)) span: whichever
// gloss/xrefgloss op targeting that exact span appears LAST in doc.markOps (append order) —
// the same "last append wins" rule tools/homepage/src/record.ts's marksInRange now applies
// when rendering. Re-running the migration must see the span's post-migration state (the
// new handle-valued `add`), not the retired original, or it would try to "migrate" an
// already-migrated span a second time — this is what makes the script idempotent.
const currentGlossAddOps = (doc: Doc): MarkOp[] => {
  const winners = new Map<string, MarkOp>();
  for (const op of doc.markOps) {
    if (!GLOSS_TYPES.has(op.type)) continue;
    const s = resolveAnchor(doc, op.start), e = resolveAnchor(doc, op.end);
    if (e <= s) continue; // collapsed (e.g. its anchor text was since deleted) — nothing to migrate
    winners.set(`${op.type}|${s}|${e}`, op);
  }
  return [...winners.values()].filter((op) => op.action === "add");
};

export const migratableMarkOps = (doc: Doc): MarkOp[] => {
  const handles = existingGlossHandles(doc);
  return currentGlossAddOps(doc).filter((op) => typeof op.value === "string" && !handles.has(op.value as string));
};

// ---- the migration transaction -----------------------------------------------------------

// Build the migration's single Transaction against `doc`, using `alloc` (agent-scoped,
// counter-continuing) for every id it mints. Returns null when there is nothing to migrate.
export const buildMigration = (doc: Doc, alloc: Allocator): Transaction | null => {
  const targets = migratableMarkOps(doc);
  if (targets.length === 0) return null;

  const islandRuns: Run[] = [];
  const markOps: Op[] = [];
  for (const op of targets) {
    const islandId = alloc.alloc(1)[0]!;
    const slip = op.value as string;
    const bodyRuns: Run[] = [{ kind: "marker", id: alloc.alloc(1)[0]!, markerType: "paragraph", attrs: {} }];
    if (slip.length > 0) bodyRuns.push({ kind: "text", startId: alloc.alloc(slip.length)[0]!, text: slip, attrs: {} });
    const body: Doc = { store: arrayStore(bodyRuns), markOps: [], unplaced: new Map() };
    islandRuns.push(glossIsland(islandId, body, op.type as "gloss" | "xrefgloss"));

    markOps.push(retireMark(op, alloc.alloc(1)[0]!)); // ADR 019: names `op` — no ordering can revive it
    markOps.push({
      op: "mark",
      markOp: { id: alloc.alloc(1)[0]!, type: op.type, action: "add", start: op.start, end: op.end, value: serializePositionId(islandId) },
    });
  }

  const spliceOp = spliceAt(doc, positionCount(doc), 0, islandRuns); // append all islands after the content, in one batch
  return { ops: [spliceOp, ...markOps], meta: { origin: "migrate-gloss-to-island", agent: AGENT } };
};

// ---- entry point ---------------------------------------------------------------------------

export interface MigrationResult { readonly migrated: number; readonly txnFile?: string }

// Load the doc dir, migrate every legacy gloss/xrefgloss mark, and append exactly ONE txn
// file (never touching any existing file). Returns { migrated: 0 } and writes nothing when
// there is nothing to migrate (an empty transaction is never a valid batch — see
// Client.commit's own guard — and an empty txn file would violate append-only hygiene for no
// reason). `time` is the claimed wall-time (epoch ms), injected for deterministic tests.
export const migrateGlossToIsland = (dir: string, time?: number): MigrationResult => {
  const { baseJson, txns } = readDir(dir);
  const client = new Client(AGENT, baseJson, txns);
  if (migratableMarkOps(client.doc).length === 0) return { migrated: 0 };

  let migrated = 0;
  const file = client.edit((doc, alloc) => {
    const txn = buildMigration(doc, alloc);
    if (!txn) throw new Error("migrate-gloss-to-island: unexpected empty migration"); // guarded above
    migrated = (txn.ops.length - 1) / 2; // 1 splice + (remove, add) per migrated mark
    return txn;
  }, "gloss-migration", time);
  writeTxn(dir, file);
  return { migrated, txnFile: file.name };
};

// ---- CLI -------------------------------------------------------------------------------

export const main = (): void => {
  const dir = process.argv[2];
  if (!dir) { console.error("usage: migrate-gloss-to-island.ts <dir>"); process.exit(1); }
  const res = migrateGlossToIsland(dir);
  if (res.migrated === 0) console.log("migrate-gloss-to-island: nothing to migrate");
  else console.log(`migrate-gloss-to-island: migrated ${res.migrated} gloss mark(s) -> ${res.txnFile}`);
};

if (import.meta.url === `file://${process.argv[1] ?? ""}`) main();
