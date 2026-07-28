import { materialize, resolveAnchor, serializePositionId, retiredSet, isLiveClaim, type Doc, type MarkOp, type AgentId } from "@zettel/model";
import type { GlossProps } from "@zettel/island-gloss";
import { readThreads, type Thread } from "./comments.js";

// The unified annotation reader: comments (comments.ts's Thread) and glosses (this file's
// Gloss), read through one surface for the homepage rail/panel. marginalia is DOM-free AND
// tools-free, so the gloss mark-type strings are defined LOCALLY here (mirroring how
// comments.ts defines COMMENT_MARK locally) rather than imported from tools/homepage.
const GLOSS_MARK_TYPES = new Set(["gloss", "xrefgloss"]); // record.ts's GLOSS_TYPES, mirrored

export type AnnotationType = "comment" | "gloss";

export interface Affordances {
  readonly reply: boolean;
  readonly react: boolean;
  readonly resolve: boolean;
  readonly retract: boolean;
  readonly editBody: boolean;
}

// The affordance matrix — ONE source of truth for which actions each annotation type
// supports, not scattered booleans at each call site. Comments carry the full conversational
// surface (reply/react/resolve) but their body is never edited directly (edits happen via
// reply). Glosses have no conversational state at all (no resolved, no reactions, no replies —
// GlossProps is only `{ variant }`), but their body IS directly editable.
const AFFORDANCE_MATRIX: Record<AnnotationType, Affordances> = {
  comment: { reply: true, react: true, resolve: true, retract: true, editBody: false },
  gloss: { reply: false, react: false, resolve: false, retract: true, editBody: true },
};

export const affordances = (type: AnnotationType): Affordances => AFFORDANCE_MATRIX[type];

export interface Gloss {
  readonly handle: string;
  readonly variant: "gloss" | "xrefgloss";
  readonly anchor: { readonly from: number; readonly to: number } | null; // resolved doc offsets
  readonly anchorText: string; // the glossed prose (best-effort; "" if since deleted)
  readonly bodyText: string; // the gloss island's `body` slot's live text runs, concatenated
  readonly deleted: boolean;
  readonly deletedBy?: AgentId | undefined; // exactOptionalPropertyTypes: allow explicit `undefined` writes below
}

// A gloss body slot's shape is [marker(block), ...text] (gloss-command.ts's `glossBody`) --
// concatenate ONLY the live text runs, skipping the leading block marker. Do NOT use
// `materialize` here: it renders a marker run as a literal " " character, which would leak a
// spurious leading space into every real gloss's bodyText (record.ts's own `slipByHandle`
// and gloss-migration.test.ts's own body-text assertion both already do this same text-only
// concatenation, never `materialize`, for exactly this reason).
const glossBodyText = (body: Doc | undefined): string => {
  if (!body) return "";
  let out = "";
  for (const r of body.store.runs()) if (r.kind === "text" && !r.deleted) out += r.text;
  return out;
};

// Every gloss island in the doc, joined to its `gloss`/`xrefgloss` anchor mark by handle —
// mirrors readThreads (comments.ts) exactly, minus the conversational fields a gloss doesn't
// have (no resolved, no reactions, no replies).
export const readGlosses = (doc: Doc, opts?: { showDeleted?: boolean }): Gloss[] => {
  const showDeleted = opts?.showDeleted === true;
  // ADR 019: a retired anchor is gone from this lookup — see readThreads for the same clause.
  const retired = retiredSet(doc.markOps);
  const markByHandle = new Map<string, MarkOp>();
  for (const op of doc.markOps)
    if (GLOSS_MARK_TYPES.has(op.type) && op.action === "add" && isLiveClaim(op, retired)) markByHandle.set(String(op.value), op);
  const full = materialize(doc);

  const out: Gloss[] = [];
  for (const r of doc.store.runs()) {
    if (r.kind !== "island" || r.islandType !== "gloss") continue;
    if (r.deleted && !showDeleted) continue; // default reading hides deleted glosses
    const handle = serializePositionId(r.id);
    const mark = markByHandle.get(handle);
    let anchor: Gloss["anchor"] = null;
    let anchorText = "";
    if (mark && !r.deleted) { // a retracted gloss's anchor mark was removed
      const from = resolveAnchor(doc, mark.start), to = resolveAnchor(doc, mark.end);
      anchor = { from, to };
      anchorText = full.slice(from, to);
    }
    const props = r.props as unknown as GlossProps; // Props is Record<string,unknown>; island-gloss casts the same way
    out.push({
      handle,
      variant: props.variant,
      anchor,
      anchorText,
      bodyText: glossBodyText(r.slots["body"]),
      deleted: r.deleted === true,
      deletedBy: r.deleted ? r.livenessId?.agent : undefined,
    });
  }
  return out;
};

// The unified reader: every comment thread + every gloss, each carrying its `type`
// discriminant and the matching affordance set. This is the ONE surface the homepage rail and
// panel read through (later tasks) — they never need to know comments.ts and this file exist
// separately.
// This discriminated union is sound only because neither `Thread` nor `Gloss` owns a `type`
// field of its own. Do NOT add a `type` field to Thread/Gloss — it would collapse this
// discriminant to `never`.
export type Annotation =
  | ({ readonly type: "comment"; readonly affordances: Affordances } & Thread)
  | ({ readonly type: "gloss"; readonly affordances: Affordances } & Gloss);

export const readMarginalia = (doc: Doc, opts?: { showDeleted?: boolean }): Annotation[] => [
  ...readThreads(doc, opts).map((t): Annotation => ({ type: "comment", ...t, affordances: affordances("comment") })),
  ...readGlosses(doc, opts).map((g): Annotation => ({ type: "gloss", ...g, affordances: affordances("gloss") })),
];
