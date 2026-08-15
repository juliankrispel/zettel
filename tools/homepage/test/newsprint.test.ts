import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { serialize, materialize, resolveAnchor, serializePositionId, offsetOf, positionIdAt, parsePositionId, type Doc, type PositionId } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";
import { readThreads, COMMENT_MARK } from "@zettel/marginalia";
import { renderHomepage } from "../src/render.ts";

// The newsprint-surface gates at the record layer (the DOM-walk half is verified in-browser).
// These prove the mapping math and the transactions the page produces: a comment anchored to a
// block sub-range, and a block edit whose marks survive by name with node-side publish parity.

registerCommentIsland();
const HERE = dirname(fileURLToPath(import.meta.url));
const root = join(HERE, "..", "..", "..");
const dir = join(root, "site", "homepage.zettel");
const chrome = readFileSync(join(HERE, "..", "chrome.html"), "utf8");
const base = readFileSync(join(dir, "base.json"), "utf8");
const txnFiles = (): { name: string; json: string }[] => {
  const out: { name: string; json: string }[] = [];
  const walk = (d: string, p: string): void => { for (const e of readdirSync(d, { withFileTypes: true })) { const rel = p ? `${p}/${e.name}` : e.name; if (e.isDirectory()) walk(join(d, e.name), rel); else if (e.name.endsWith(".json")) out.push({ name: rel, json: readFileSync(join(d, e.name), "utf8") }); } };
  try { walk(join(dir, "txns"), ""); } catch { /* no txns */ }
  return out;
};

// The block whose live text contains `includes`, in LIVE offset space (skip tombstones) — the
// same space comment()/materialize()/offsetOf() use, which is what data-pos handles resolve to.
const blockOf = (doc: Doc, includes: string): { start: number; text: string; marker: PositionId } => {
  const runs = [...doc.store.runs()];
  let off = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.deleted) continue;
    if (r.kind === "marker") {
      let t = "";
      for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) if (!runs[j]!.deleted) t += (runs[j] as { text: string }).text;
      if (t.includes(includes)) return { start: off + 1, text: t, marker: r.id };
    }
    off += r.kind === "text" ? r.text.length : 1;
  }
  throw new Error(`block not found: ${includes}`);
};

test("first-newsprint-comment: a comment anchored to a block sub-range reads back the selected text", () => {
  const c = new Client("julian", base, txnFiles());
  const blk = blockOf(c.doc, "rich text framework");
  const from = blk.start + blk.text.indexOf("framework"), to = from + "framework".length;

  // the addressable render exposes this block's handle as data-pos — the hook the browser maps from
  const addr = renderHomepage(serialize(c.doc), chrome, { addressable: true });
  assert.ok(addr.includes(`data-pos="${serializePositionId(blk.marker)}"`), "the block's handle is a data-pos on the page");

  const { handle } = c.comment(from, to, "test", 1_785_000_000_000);
  const thread = readThreads(c.doc).find((t) => t.handle === handle)!;
  assert.equal(thread.anchorText, "framework", "the comment anchors to exactly the selected text");
  assert.equal(thread.resolved, false, "a fresh comment is visible in the reading");
  const mark = c.doc.markOps.find((o) => o.type === COMMENT_MARK && o.value === handle)!;
  assert.equal(resolveAnchor(c.doc, mark.start), from, "the comment mark resolves to the selection start");
});

test("block-edit round-trip: editing a block keeps its glosses by name and has node-side publish parity", () => {
  const c = new Client("julian", base, txnFiles());
  const glossesBefore = c.doc.markOps.filter((o) => o.type === "gloss").length;
  const firstGlossStart = resolveAnchor(c.doc, c.doc.markOps.find((o) => o.type === "gloss")!.start);

  // edit the END of the abstract (the glosses live in the common prefix -> survive by name)
  const blk = blockOf(c.doc, "sequence of positions");
  c.replaceBlockText(blk.start, blk.text, blk.text + " (edited)", "test", 1_785_000_000_001);

  assert.ok(materialize(c.doc).includes(blk.text + " (edited)".slice(0, 8)) || materialize(c.doc).includes("naive oracle. (edited)"), "the edit landed in the abstract");
  const published = renderHomepage(serialize(c.doc), chrome); // addressable:false = the publish path
  assert.ok(published.includes("(edited)"), "node-side publish render shows the edit");
  assert.ok(!published.includes("data-pos"), "publish parity: no addressability attributes");

  // the glosses survived by name — same count, and the first (in the untouched prefix) unmoved
  assert.equal(c.doc.markOps.filter((o) => o.type === "gloss").length, glossesBefore, "gloss marks survive the edit");
  assert.equal(resolveAnchor(c.doc, c.doc.markOps.find((o) => o.type === "gloss")!.start), firstGlossStart, "a gloss in the untouched prefix keeps its exact range (re-anchored by name)");
});

// The shipped record must hold NO duplicate position ids: offsetOf and positionIdAt are the store's
// two offset indexes, and they agree for every live position iff each text run reserved one id per
// character. A collision (the § 11 board-refresh allocation bug) makes them disagree, which silently
// splices edits into the wrong block. This gate would have caught that record before it shipped.
const roundTripFailures = (d: Doc): number => {
  const n = materialize(d).length;
  let bad = 0;
  for (let o = 0; o < n; o++) if (offsetOf(d, positionIdAt(d, o)) !== o) bad++;
  return bad;
};

test("the shipped record has consistent offset indexes (no duplicate position ids)", () => {
  const c = new Client("julian", base, txnFiles());
  assert.equal(roundTripFailures(c.doc), 0, "base + all txns mint no colliding position ids");
});

test("post-tombstone board-card edit round-trips via the browser's contentStartOf (offsetOf+1)", () => {
  const c = new Client("julian", base, txnFiles());
  // a § 11 board card — inserted AFTER the board-refresh tombstones, the region where the old
  // record's offset spaces diverged. Address it exactly as the page does: the block handle -> a
  // live content-start via offsetOf(marker)+1, then a whole-block replace.
  const blk = blockOf(c.doc, "Track changes as a projection mode");
  const browserStart = offsetOf(c.doc, parsePositionId(serializePositionId(blk.marker)))! + 1;
  assert.equal(browserStart, blk.start, "offsetOf(marker)+1 agrees with the live walk (indexes consistent)");

  c.replaceBlockText(browserStart, blk.text, blk.text + " ✎", "test", 1_785_000_000_100);
  const mat = materialize(c.doc);
  assert.ok(mat.includes("Track changes as a projection mode ✎"), "the edit lands in-place on the card");
  assert.equal((mat.match(/Track changes as a projection mode/g) ?? []).length, 1, "the card is not duplicated");
  assert.equal(roundTripFailures(c.doc), 0, "the edit keeps the record consistent");
});
