import { canonicalJson, type Doc } from "@zettel/model";

/**
 * Are these the same document? Returns `null` when they are, or a sentence naming the first
 * difference when they are not.
 *
 * WHY THIS EXISTS RATHER THAN `serialize(a) === serialize(b)`. A byte comparison answers a
 * stricter question than anyone usually means: whether two documents were written down the same
 * way. On 2026-09-24 that cost a day — a snapshot path and a full replay produced `meki` with all
 * 61,552 characters identical by id, liveness and order, the same 637 marks and the same 12
 * islands, in different bytes, because runs had coalesced differently. Byte equality called that a
 * defect and sent us hunting a mechanism that did not exist.
 *
 * Row 173 has since made `serialize` canonical, so today the two agree — and
 * `same-document.test.ts` pins that they do, which is the real gate on row 173 staying true. Use
 * THIS for equivalence: it answers the question people mean, it says which part differs, and it
 * survives the next encoding change without a false alarm.
 *
 * Compared, in this order: characters by identity, liveness and order; marks; islands (by id,
 * type, props, and their slot documents, recursively); unplaced islands.
 */
export const sameDocument = (a: Doc, b: Doc): string | null =>
  firstDifference(a, b, "");

interface CharRow { readonly id: string; readonly dead: boolean; readonly ch: string }

/** Every character, in document order, as identity plus liveness. A text run spans `text.length`
 *  characters from `startId`; every other run occupies exactly one position. */
const charsOf = (d: Doc): CharRow[] => {
  const out: CharRow[] = [];
  for (const r of d.store.runs()) {
    const anchor = (r as { startId?: { agent: string; counter: number }; id?: { agent: string; counter: number } }).startId
      ?? (r as { id: { agent: string; counter: number } }).id;
    const n = r.kind === "text" ? r.text.length : 1;
    for (let k = 0; k < n; k++) {
      // The CHARACTER as well as its name. An id determines its character in a well-formed
      // record -- ids are immutable -- so this should never be the thing that differs. It is
      // compared anyway: an equivalence function that assumes the invariant it is being used to
      // check would report "same document" on a corrupted one, which is the failure mode this
      // whole file exists to avoid.
      const ch = r.kind === "text" ? r.text[k]! : `\u0000${r.kind}`;
      out.push({ id: `${anchor.agent}:${anchor.counter + k}`, dead: r.deleted === true, ch });
    }
  }
  return out;
};

const islandsOf = (d: Doc): { key: string; slots: Record<string, Doc> }[] => {
  const out: { key: string; slots: Record<string, Doc> }[] = [];
  for (const r of d.store.runs()) {
    if (r.kind !== "island") continue;
    out.push({
      key: canonicalJson({ id: r.id, islandType: r.islandType, props: r.props, deleted: r.deleted === true }),
      slots: r.slots as Record<string, Doc>,
    });
  }
  return out;
};

const firstDifference = (a: Doc, b: Doc, path: string): string | null => {
  const where = path === "" ? "" : ` (in ${path})`;

  const ca = charsOf(a), cb = charsOf(b);
  if (ca.length !== cb.length) return `character count differs${where}: ${ca.length} vs ${cb.length}`;
  for (let i = 0; i < ca.length; i++) {
    const x = ca[i]!, y = cb[i]!;
    if (x.id !== y.id) return `character ${i} differs${where}: ${x.id} vs ${y.id}`;
    if (x.dead !== y.dead) return `character ${i} (${x.id}) liveness differs${where}: ${x.dead ? "deleted" : "live"} vs ${y.dead ? "deleted" : "live"}`;
    if (x.ch !== y.ch) return `character ${i} (${x.id}) content differs${where}: ${JSON.stringify(x.ch)} vs ${JSON.stringify(y.ch)} -- one of these records is corrupt, since an id fixes its character`;
  }

  const ma = canonicalJson([...a.markOps]), mb = canonicalJson([...b.markOps]);
  if (ma !== mb) return `marks differ${where}: ${a.markOps.length} vs ${b.markOps.length} ops`;

  const ia = islandsOf(a), ib = islandsOf(b);
  if (ia.length !== ib.length) return `island count differs${where}: ${ia.length} vs ${ib.length}`;
  for (let i = 0; i < ia.length; i++) {
    if (ia[i]!.key !== ib[i]!.key) return `island ${i} differs${where}`;
    const slotNames = [...new Set([...Object.keys(ia[i]!.slots), ...Object.keys(ib[i]!.slots)])].sort();
    for (const slot of slotNames) {
      const sa = ia[i]!.slots[slot], sb = ib[i]!.slots[slot];
      if (sa === undefined || sb === undefined) return `island ${i} slot "${slot}" present on only one side${where}`;
      const inner = firstDifference(sa, sb, path === "" ? `island ${i} slot ${slot}` : `${path} > island ${i} slot ${slot}`);
      if (inner !== null) return inner;
    }
  }

  const ua = canonicalJson([...a.unplaced.keys()].sort()), ub = canonicalJson([...b.unplaced.keys()].sort());
  if (ua !== ub) return `unplaced islands differ${where}`;

  return null;
};
