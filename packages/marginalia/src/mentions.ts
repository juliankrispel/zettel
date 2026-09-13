import type { Doc, Run } from "@zettel/model";
import type { ReplyInputBlock, ReplyMarkSpan } from "./comments.js";

// A mention is a VOID inline object: one position, zero slots, `props.seat` naming the seat
// summoned. Structured reply blocks carry it as an object entry whose offset is in CONTENT
// space (text characters plus earlier objects); no placeholder character crosses either door.
export const MENTION_OBJECT = "mention";

export interface MentionRef { readonly offset: number; readonly seat: string }

// One structural rewrite of a paragraph's text: [from, to) becomes a mention object.
interface Edit { readonly from: number; readonly to: number; readonly seat: string }
interface ExpandedPara {
  readonly para: ReplyInputBlock;
  readonly existing: readonly Edit[];
}

// `@` only triggers at a word boundary — start of paragraph, or after a non-alphanumeric. This
// is what keeps `julian@example.com` an email address rather than a summons.
const isBoundary = (prev: string | undefined): boolean => prev === undefined || !/[\p{L}\p{N}]/u.test(prev);

// Editing starts from real inline objects, while newly typed mentions are still text. Expand
// only the existing mention objects back to their visible source long enough to run one token
// pass, then return to structural objects. This is not a Markdown representation: block kinds
// and marks never acquire source punctuation.
const expandObjects = (para: ReplyInputBlock): ExpandedPara => {
  const objects = para.objects ?? [];
  if (objects.length === 0) return { para, existing: [] };
  let source = "";
  let plainOffset = 0;
  let objectIndex = 0;
  const existing: Edit[] = [];
  for (const object of objects) {
    const nextPlainOffset = object.offset - objectIndex;
    source += para.text.slice(plainOffset, nextPlainOffset);
    const from = source.length;
    source += `@${object.seat}`;
    existing.push({ from, to: source.length, seat: object.seat });
    plainOffset = nextPlainOffset;
    objectIndex += 1;
  }
  source += para.text.slice(plainOffset);
  const expandedOffset = (offset: number): number => {
    let shift = 0;
    for (const object of objects) {
      if (object.offset >= offset) break;
      shift += object.seat.length; // one object position becomes '@' + seat
    }
    return offset + shift;
  };
  const { objects: _objects, ...withoutObjects } = para;
  return {
    existing,
    para: {
      ...withoutObjects,
      text: source,
      spans: para.spans.map((span) => ({
        ...span,
        from: expandedOffset(span.from),
        to: expandedOffset(span.to),
      })),
    },
  };
};

// Map an OLD offset into the post-edit space. `bias` decides what happens to an offset that
// falls strictly INSIDE a replaced token: a span start clamps to the replacement's start, a
// span end clamps to its end — so a mark that only partially overlapped a token comes out
// covering the whole chip rather than slicing it.
const mapOffset = (o: number, edits: readonly Edit[], bias: "start" | "end"): number => {
  let shift = 0;
  for (const e of edits) {
    const replacementLength = 1;
    if (o <= e.from) break;
    if (o >= e.to) { shift += replacementLength - (e.to - e.from); continue; }
    return bias === "start" ? e.from + shift : e.from + shift + replacementLength;
  }
  return o + shift;
};

// A rewritten paragraph is the SAME paragraph with new text/spans/objects — never a fresh one.
// `text`, `spans` and `objects` are the only fields this pass has any claim on; everything else
// an `InlinePara` carries (`kind`, `lang`, `checked`, and whatever a later slice adds) is the
// caller's, and is carried through by REST rather than by an enumerated copy. Rebuilding from
// scratch is what silently demoted a list item with an `@mention` to a paragraph: `kind` is
// optional, so dropping it type-checks and reads as "the author wrote prose".
const applyEdits = (para: ReplyInputBlock, edits: readonly Edit[]): ReplyInputBlock => {
  if (edits.length === 0) return para;
  const { text: _text, spans: _spans, objects: _objects, ...carried } = para;
  let text = "";
  let cursor = 0;
  const objects: MentionRef[] = [];
  for (const e of edits) {
    text += para.text.slice(cursor, e.from);
    objects.push({ offset: text.length + objects.length, seat: e.seat });
    cursor = e.to;
  }
  text += para.text.slice(cursor);
  const spans: ReplyMarkSpan[] = [];
  for (const sp of para.spans) {
    const from = mapOffset(sp.from, edits, "start");
    const to = mapOffset(sp.to, edits, "end");
    if (to > from) spans.push({ type: sp.type, from, to, value: sp.value });
  }
  return objects.length > 0 ? { ...carried, text, spans, objects } : { ...carried, text, spans };
};

// Find every mention token in one left-to-right pass. Seats are matched
// by LONGEST literal prefix against the known set — never by a token regex, because a seat is
// whatever row 14 derived (`cc/confident-pasteur-d734d6`, `advisor/claude`), and any grammar we
// invented here would be a second, weaker definition of a seat.
const editsFor = (text: string, byLength: readonly string[]): Edit[] => {
  const edits: Edit[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch !== "@" || !isBoundary(text[i - 1])) continue;
    const seat = byLength.find((s) => text.startsWith(s, i + 1));
    if (seat === undefined) continue;
    edits.push({ from: i, to: i + 1 + seat.length, seat });
    i += seat.length; // the loop's own i++ steps past the last matched char
  }
  return edits;
};

// Turn `@seat` tokens into mention objects. Runs after source parsing or structured extraction,
// so `spans` already exist over the pre-mention text and are remapped here.
// `seats` is a parameter and never fetched: the package cannot see the butler's roster, and the
// caller (browser or CLI) is the one that knows which seats are addressable.
export const parseMentions = (paras: readonly ReplyInputBlock[], seats: readonly string[]): ReplyInputBlock[] => {
  const available = [...new Set(seats)].filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
  return paras.map((raw) => {
    // An existing structural reference remains a reference even if that seat is no longer in
    // the current roster/record-derived suggestion set. Availability controls NEW tokens; it
    // must never erase a saved object during an otherwise unrelated edit. Preserve only the
    // exact expanded ranges of those objects: adding their seats to the token vocabulary would
    // accidentally authorize a newly typed token for a departed seat elsewhere in the block.
    const { para, existing } = expandObjects(raw.caption === undefined ? raw : { ...raw, caption: parseMentions(raw.caption, seats) });
    const typed = editsFor(para.text, available).filter((candidate) =>
      !existing.some((saved) => candidate.from < saved.to && saved.from < candidate.to));
    const edits = [...existing, ...typed].sort((a, b) => a.from - b.from);
    return applyEdits(para, edits);
  });
};

// The wake contract, imported by `zettel watch` (board row 4) rather than reimplemented there.
//
// Three properties, all gated: (1) UNIQUE — one reply naming a seat three times wakes it once,
// so the doorbell's idempotence lives here and not in the caller's accident; (2) INVERSE
// TRANSACTIONS NEVER WAKE — an inverse splice carries `deleteIds` and no insert content, and a
// redo/revive carries `reviveIds` and no content either (model/transaction.ts's invertSplice;
// creation asserts no liveness), so undoing near a summons can never re-ring it; (3) QUARANTINE,
// NOT THROW — the doorbell reads files that may be malformed or hostile, and a bad file must not
// take down the process whose whole job is to keep listening.
//
// Deliberately structural and deliberately NOT a `meta` hint: txn metadata is claimed and never
// verified, and the record is append-only, so a hint disagreeing with its own ops would be a
// permanent lie.
const seatOf = (run: unknown): string | undefined => {
  const r = run as { kind?: unknown; objectType?: unknown; props?: { seat?: unknown } } | null;
  if (!r || r.kind !== "inline-object" || r.objectType !== MENTION_OBJECT) return undefined;
  const seat = r.props?.seat;
  return typeof seat === "string" && seat.length > 0 ? seat : undefined;
};

// Island slots hold their own docs; a mention could arrive inside one if a future builder creates
// a thread and its first reply in a single op. The doorbell parses files through txn-io before
// calling here, so a slot is a real Doc and `store.runs` is a FUNCTION — anything else is skipped
// rather than guessed at.
const slotRuns = (run: unknown): unknown[] => {
  const island = run as { kind?: unknown; slots?: Record<string, { store?: { runs?: unknown } }> } | null;
  if (!island || island.kind !== "island" || !island.slots) return [];
  const out: unknown[] = [];
  for (const slot of Object.values(island.slots)) {
    const runs = slot?.store?.runs;
    if (typeof runs === "function") {
      try { out.push(...(runs.call(slot.store) as unknown[])); } catch { /* unreadable slot: skip */ }
    }
  }
  return out;
};

export const mentionedSeats = (txn: unknown): readonly string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  const ops = (txn as { ops?: unknown } | null)?.ops;
  if (!Array.isArray(ops)) return out;
  const visit = (run: unknown): void => {
    const seat = seatOf(run);
    if (seat !== undefined && !seen.has(seat)) { seen.add(seat); out.push(seat); }
    for (const nested of slotRuns(run)) visit(nested);
  };
  for (const op of ops) {
    const content = (op as { insert?: { content?: unknown } } | null)?.insert?.content;
    if (Array.isArray(content)) for (const run of content) visit(run);
  }
  return out;
};

// Every seat named on a txn envelope — the incrementally-maintainable record half of the
// mentionable set. Each applied envelope's `agent` is a seat that has written here (including
// reply-only authors, whose prose lives in island slots and never appears at the top level).
// Prefer this on hot paths: O(1) per txn, never replays history. `seatsInDoc` remains the
// oracle for tests and cold paths that already hold a materialized doc.
export const seatsFromEnvelopes = (agents: Iterable<string>): readonly string[] => {
  const seats = new Set<string>();
  for (const agent of agents) seats.add(agent);
  return [...seats].sort();
};

// Every seat that has written into this doc — the record half of the mentionable set (the other
// half, who is connected right now, is the butler's ephemeral roster and reaches the composer as
// a parameter). Recurses into island slots because a seat that has only ever REPLIED wrote
// nothing at the top level, and being unmentionable until you edit prose would be a silly gap.
// That includes REPLIED-INTO-AN-UNPLACED-THREAD: `doc.unplaced` islands hold no position, so
// `store.runs()` never sees them, and the walk visits `doc.unplaced` on every recursion level
// for exactly the same reason `findIsland` checks it first (spec §2) — an id is never in both.
export const seatsInDoc = (doc: Doc): readonly string[] => {
  const seats = new Set<string>();
  const walk = (d: Doc): void => {
    for (const run of d.store.runs() as Iterable<Run>) {
      seats.add(run.kind === "text" ? run.startId.agent : run.id.agent);
      if (run.kind === "island") for (const slot of Object.values(run.slots)) walk(slot);
    }
    for (const [, island] of d.unplaced) {
      seats.add(island.id.agent);
      for (const slot of Object.values(island.slots)) walk(slot);
    }
    for (const op of d.markOps) seats.add(op.id.agent);
  };
  walk(doc);
  return [...seats].sort();
};

/**
 * WHO A DOOR MAY LINK AN `@token` TO: written ∪ granted ∪ roster.
 *
 * ONE SET, ONE PLACE, because the cost of two was measured. Until 2026-09-13 the MCP doors linked
 * against `seatsInDoc` alone — WHO HAS WRITTEN HERE — while the zoom composer's `@` menu offered
 * a three-way union of roster, working claims and authors. So a staff seat that had been granted
 * but had never written was offered by the menu and refused by the door, and refused SILENTLY: the
 * `@archivist/claude` stayed plain characters, `decideDispatch` reported `mentioned=[]`, nothing
 * spawned, and every layer returned ok. A relay rehearsal lost an hour to it, and a demo would
 * have lost the demo (receipts/2026-09-13-relay-rehearsal.md, board row 141).
 *
 * GRANTED IS THE HALF THAT WAS MISSING, and it is the one that matters: a grant is the record's
 * own statement that this seat may write here. A seat that may write is a seat you may address —
 * "allowed" and "present" are different questions, and mentioning is about the first.
 *
 * `roster` stays a parameter rather than an assumption: who is CONNECTED is the butler's knowledge
 * and no CLI door has it. Absent, the union is simply the two halves a door can actually see.
 */
export const mentionableSeats = (
  doc: Doc,
  granted: Iterable<string> = [],
  roster: Iterable<string> = [],
): readonly string[] => [...new Set([...seatsInDoc(doc), ...granted, ...roster])];

/**
 * A `@token` in this text naming a seat the door WOULD have linked, but did not.
 *
 * THE SILENCE WAS THE EXPENSIVE PART. When a mention fails to link there is nothing to see: the
 * characters land as prose, the write returns ok, dispatch reports `mentioned=[]`, and the seat
 * never wakes. The only honest end for that path is a refusal — this repo's own law is that
 * absence refuses and never substitutes — so a door checks its own work and says the name it
 * could not honour.
 *
 * Deliberately narrow: it asks only about seats in `linkable`, the set the door itself just used.
 * An `@` in front of a word that is nobody's seat is ordinary prose and must stay ordinary prose;
 * refusing on that would make every email address and every "@ the time" unwritable.
 */
export const unlinkedMentions = (
  markdown: string, linkable: Iterable<string>, linked: Iterable<string>,
): readonly string[] => {
  const already = new Set(linked);
  const out: string[] = [];
  // Longest first, so `@a/b` is never reported because `@a` also appears in it.
  for (const seat of [...new Set(linkable)].sort((a, b) => b.length - a.length)) {
    if (already.has(seat) || out.some((found) => found.startsWith(seat))) continue;
    const at = markdown.indexOf(`@${seat}`);
    if (at === -1) continue;
    // A seat name must end where the token ends: `@nik` in `@nikolai` names nobody.
    const after = markdown[at + seat.length + 1];
    if (after !== undefined && /[\p{L}\p{N}_/-]/u.test(after)) continue;
    out.push(seat);
  }
  return out;
};

/** What a door says when it could not link a name it recognises. Named, never silent. */
export const unlinkedMentionRefusal = (door: string, seats: readonly string[]): string =>
  `zettel ${door.split("/")[0]!}: ${seats.join(", ")} ${seats.length === 1 ? "is" : "are"} known in this record `
  + "but the mention did not link — the write was refused rather than landing as plain text, "
  + "because an unlinked mention wakes nobody and says nothing.";

