import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { marker, text, spliceAt, tx, type Doc, type Splice, type PositionId, type Allocator } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";

// The advisor's § 11 board refresh, applied as record transactions (agent advisor/board-refresh),
// one per logical move, each with a claimed wall-time. Moves are insert-here + delete-there in one
// transaction; deletes are by position-id (offset-independent), inserts by live offset computed
// against the current doc — so an insert and a later delete never disturb each other's addressing.

registerCommentIsland();
const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = join(HERE, "..", "..", "..", "site", "homepage.zettel");
const base = readFileSync(join(DIR, "base.json"), "utf8");

const BUILT = "built", INPROG = "inprogress", NEXT = "next";
const card = (alloc: Allocator, column: string, s: string) =>
  [marker(alloc.alloc(1)[0]!, "board-card", { column }), text(alloc.alloc(s.length)[0]!, s)];

// live offset of the marker whose following live text contains `sub`
const markerOffsetOf = (doc: Doc, sub: string): number => {
  const runs = [...doc.store.runs()];
  let off = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.deleted) continue;
    if (r.kind === "marker") {
      let t = "";
      for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) if (!runs[j]!.deleted) t += (runs[j] as { text: string }).text;
      if (t.includes(sub)) return off;
    }
    off += r.kind === "text" ? r.text.length : 1;
  }
  throw new Error(`board card not found: ${sub}`);
};
const blockEndOffset = (doc: Doc, sub: string): number => {
  const runs = [...doc.store.runs()];
  let off = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.deleted) continue;
    if (r.kind === "marker") {
      let t = "", len = 1;
      for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) if (!runs[j]!.deleted) { t += (runs[j] as { text: string }).text; len += (runs[j] as { text: string }).text.length; }
      if (t.includes(sub)) return off + len;
    }
    off += r.kind === "text" ? r.text.length : 1;
  }
  throw new Error(`board card not found: ${sub}`);
};
// the position ids of a live block (marker + its live text chars) — for offset-independent delete
const deleteIdsOf = (doc: Doc, sub: string): PositionId[] => {
  const runs = [...doc.store.runs()];
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i]!;
    if (r.kind !== "marker" || r.deleted) continue;
    let t = "";
    const ids: PositionId[] = [r.id];
    for (let j = i + 1; j < runs.length && runs[j]!.kind === "text"; j++) {
      const tr = runs[j] as { text: string; startId: PositionId; deleted?: boolean };
      if (tr.deleted) continue;
      t += tr.text;
      for (let k = 0; k < tr.text.length; k++) ids.push({ agent: tr.startId.agent, counter: tr.startId.counter + k });
    }
    if (t.includes(sub)) return ids;
  }
  throw new Error(`board card not found: ${sub}`);
};
const del = (ids: PositionId[], alloc: Allocator): Splice => ({ op: "splice", deleteIds: ids, livenessId: alloc.alloc(1)[0]! });

const client = new Client("advisor/board-refresh", base);
const meta = (origin: string) => ({ origin, agent: "advisor/board-refresh" });
const T0 = 1_784_937_600_000; // claimed base wall-time (2026-07-24); one per transaction
let n = 0;
const names: string[] = [];
const stamp = () => T0 + n++ * 60_000;

const EDITING = "Editing view: text, selection, marks, links, nested lists";
const ATZED = "@zettel/editor in its first form"; // card 6 — inserts land before it

// T1 — append ", table cells" to the Editing-view card (Built)
names.push(client.edit((doc, a) => tx(meta("board:t1-edit"), spliceAt(doc, blockEndOffset(doc, EDITING), 0, [text(a.alloc(", table cells".length)[0]!, ", table cells")])), "board-refresh", stamp()).name);

// T2 — move Track changes (Next) -> Built, before @zettel/editor
names.push(client.edit((doc, a) => tx(meta("board:t2-move"),
  spliceAt(doc, markerOffsetOf(doc, ATZED), 0, card(a, BUILT, "Track changes as a projection mode")),
  del(deleteIdsOf(doc, "Track changes as a projection mode"), a)), "board-refresh", stamp()).name);

// T3 — move Attribution readers (In progress) -> Built, before @zettel/editor
names.push(client.edit((doc, a) => tx(meta("board:t3-move"),
  spliceAt(doc, markerOffsetOf(doc, ATZED), 0, card(a, BUILT, "Attribution readers — who wrote, marked, deleted what")),
  del(deleteIdsOf(doc, "Attribution readers — who wrote, marked, deleted what"), a)), "board-refresh", stamp()).name);

// T4 — add to Built, before @zettel/editor
names.push(client.edit((doc, a) => tx(meta("board:t4-add"), spliceAt(doc, markerOffsetOf(doc, ATZED), 0, card(a, BUILT, "Canonical document serialization — save and restore, islands included"))), "board-refresh", stamp()).name);

// T5 — add to Built, before @zettel/editor
names.push(client.edit((doc, a) => tx(meta("board:t5-add"), spliceAt(doc, markerOffsetOf(doc, ATZED), 0, card(a, BUILT, "Islands as standalone packages — table, figure, comment, through one frozen seam"))), "board-refresh", stamp()).name);

// T6 — add to Built, before @zettel/editor
names.push(client.edit((doc, a) => tx(meta("board:t6-add"), spliceAt(doc, markerOffsetOf(doc, ATZED), 0, card(a, BUILT, "Merged cells, resolved at read time"))), "board-refresh", stamp()).name);

// T7 — add to In progress, after IME (which stays)
names.push(client.edit((doc, a) => tx(meta("board:t7-add"), spliceAt(doc, blockEndOffset(doc, "IME & composition input"), 0, card(a, INPROG, "Undoable structural table ops — the last undo barrier"))), "board-refresh", stamp()).name);

// T8 — add to Next as its first card (before Object surface)
names.push(client.edit((doc, a) => tx(meta("board:t8-add"), spliceAt(doc, markerOffsetOf(doc, "Object surface: mentions, embeds"), 0, card(a, NEXT, "The mount transaction seam — commands in, transactions out"))), "board-refresh", stamp()).name);

// T9 — tombstone the Island-editing card (Deferred)
names.push(client.edit((doc, a) => tx(meta("board:t9-remove"), del(deleteIdsOf(doc, "Island editing — an explicit undo barrier until its slice lands"), a)), "board-refresh", stamp()).name);

// write the txn files into the record directory (agent-namespaced names need a subdir)
for (const f of client.files().slice(-names.length)) {
  const target = join(DIR, "txns", f.name);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, f.json);
}
console.log(JSON.stringify({ txns: names }, null, 2));
