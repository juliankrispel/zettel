import { CONTAINMENT, canContain } from "@zettel/projection";
import { parsePositionId } from "@zettel/model";
import { APPEND_ALLOWED_MARKS, APPEND_MAX_LIST_NESTING } from "@zettel/collaboration";

const isListKind = (kind: string): boolean => kind === "list" || kind === "ordered-list";

export interface InputBlock {
  readonly kind: string;          // record marker type; defaults to "paragraph"
  readonly text: string;
  readonly spans: readonly { type: string; from: number; to: number; value?: string }[];
  readonly id?: string;           // local label, this write only, never stored
  readonly parent?: string;       // earlier label, or a live BLOCK-HANDLE
  readonly checked?: boolean;
  readonly lang?: string;
}

// DERIVED, never copied. A literal list here would drift from the record's own containment
// table the first time that table gained a type, and the drift would be invisible until the
// day the two spellings disagreed about a document that already existed.
export const LEGAL_KINDS: ReadonlySet<string> = new Set(
  [...Object.keys(CONTAINMENT), ...Object.values(CONTAINMENT).flat()].filter((k) => k !== "root"),
);

// RULING A (2026-08-15, pre-flight): derivation answers "what may contain what". It cannot
// answer "what may a PERSON author", and marginalia is the case where those two questions
// have different answers — it is the comments region the system mints for itself via
// `ensureMarginalia`, and a second one at root is not something a person may author.
export const RESERVED_KINDS: ReadonlySet<string> = new Set(["marginalia"]);
export const WRITABLE_KINDS: ReadonlySet<string> = new Set([...LEGAL_KINDS].filter((k) => !RESERVED_KINDS.has(k)));

// A handle is `<counter>.<base64url(agent)>` (ADR 014 / serializePositionId) -- the SAME grammar
// the model's own parser owns, read through it rather than restated as a second regex: a
// hand-rolled shape check here previously matched `agent:counter` (colon-separated), which no
// real handle this CLI ever prints is shaped like (found integrating this validator end-to-end
// in `zettel append --blocks`: a real `read --handles --json` handle fell through to "not defined
// above it" instead of reaching `typeOfHandle`). A label that parses as a position id is refused
// rather than resolved by precedence: one namespace, no shadowing, nothing to remember.
const isHandleShaped = (token: string): boolean => {
  try { parsePositionId(token); return true; } catch { return false; }
};

export const parseBlocks = (json: string): readonly InputBlock[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error(`zettel append --blocks: could not parse JSON — ${(err as Error).message}. Nothing was written.`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error("zettel append --blocks: expected a JSON array of blocks. Nothing was written.");
  }
  return parsed.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`zettel append --blocks: block ${index + 1} must be an object. Nothing was written.`);
    const o = raw as Record<string, unknown>;
    const unknown = Object.keys(o).filter(key => !["kind", "text", "spans", "id", "parent", "checked", "lang"].includes(key));
    if (unknown.length) throw new Error(`zettel append --blocks: block ${index + 1} has unsupported fields ${unknown.join(", ")}. Nothing was written.`);
    // FIX ROUND 1 (Critical, from the shipped-code review): absence refuses; it never
    // substitutes. A field that is genuinely ABSENT keeps its documented default (`kind` ->
    // "paragraph", `spans` -> []) -- that is the one case where filling in a value is not a
    // substitution, because nothing was said. A field that IS present but the wrong type is a
    // caller who meant something and typed it wrong; defaulting it past that would write
    // something they did not ask for into an append-only record, so it refuses instead,
    // naming the field and the block.
    const name = typeof o["id"] === "string" ? `block '${o["id"]}'` : `block ${index + 1}`;
    const wrongType = (field: string, expected: string): never => {
      throw new Error(`zettel append --blocks: ${name} has a non-${expected} '${field}'. Nothing was written.`);
    };
    const str = (field: string): string | undefined => {
      const v = o[field];
      if (v === undefined) return undefined;
      if (typeof v !== "string") wrongType(field, "string");
      return v as string;
    };
    const bool = (field: string): boolean | undefined => {
      const v = o[field];
      if (v === undefined) return undefined;
      if (typeof v !== "boolean") wrongType(field, "boolean");
      return v as boolean;
    };

    const kind = str("kind") ?? "paragraph";           // documented default: absence, not substitution
    const text = str("text") ?? "";                     // documented default: absence, not substitution
    const spansRaw = o["spans"];
    if (spansRaw !== undefined && !Array.isArray(spansRaw)) wrongType("spans", "array");
    const spans = (spansRaw as InputBlock["spans"] | undefined) ?? [];  // documented default: absence
    const id = str("id");
    const parent = str("parent");
    const checked = bool("checked");
    const lang = str("lang");

    return {
      kind,
      text,
      spans,
      ...(id !== undefined ? { id } : {}),
      ...(parent !== undefined ? { parent } : {}),
      ...(checked !== undefined ? { checked } : {}),
      ...(lang !== undefined ? { lang } : {}),
    };
  });
};

export const validateBlocks = (
  blocks: readonly InputBlock[],
  typeOfHandle: (handle: string) => string | null,   // RULING B: the TYPE, not just liveness
  placementParentType: string | null,
  // FIX ROUND 2: the record-aware twin of `typeOfHandle` -- the list-nesting depth a NEW block
  // parented directly to this LIVE handle would inherit, per `listDepthOf` (client-core.ts).
  // Defaults to a no-op (every handle depth 0) so the existing unit-test call sites, which
  // never exercise nesting, are unaffected.
  listDepthOfHandle: (handle: string) => number = () => 0,
  // The nesting depth a block whose `parent` is UNDECLARED inherits -- 0 for a fresh top-level
  // write, or the placement parent's own `listDepthOfHandle` value when `--after`/`--before`
  // targets a live block that is itself already nested.
  placementParentDepth = 0,
): void => {
  if (blocks.length === 0) {
    throw new Error("zettel append --blocks: no blocks. Nothing was written.");
  }
  // label -> kind and childDepth, for blocks seen SO FAR. Built as we go, which is what makes a
  // forward reference structurally impossible rather than merely detected. `childDepth` is the
  // list-nesting depth a NEW block parented to this label would inherit -- this label's own
  // depth, plus one more if the label is itself a list/ordered-list container. Mirrors
  // `listDepthOf`'s definition exactly, so a same-write label and a live handle compose without
  // the write ever needing to know which kind of parent it got.
  const seen = new Map<string, { kind: string; childDepth: number }>();

  blocks.forEach((block, index) => {
    const name = block.id === undefined ? `block ${index + 1}` : `block '${block.id}'`;
    const fail = (msg: string): never => {
      throw new Error(`zettel append --blocks: ${msg}. Nothing was written.`);
    };

    if (RESERVED_KINDS.has(block.kind)) {
      fail(`${name} has kind '${block.kind}', a region this record mints for itself and no writer may author`);
    }
    if (!WRITABLE_KINDS.has(block.kind)) {
      fail(`${name} has unsupported kind '${block.kind}'. Legal kinds: ${[...WRITABLE_KINDS].sort().join(", ")}`);
    }
    if (block.id !== undefined) {
      if (isHandleShaped(block.id)) {
        fail(`block ${index + 1} has label '${block.id}', which is shaped like a block handle`);
      }
      if (seen.has(block.id)) fail(`block ${index + 1} reuses label '${block.id}'`);
    }

    // FIX ROUND 1 (Critical, from the shipped-code review): a null parent means "no declared
    // parent", never "no containment check". `shadowTypeFor` in corrections.ts already treats
    // an undeclared parent as ROOT, not as an exemption -- this matches that convention, and
    // it keeps containment enforced in exactly one place (the `canContain` call below) rather
    // than making every future caller of `validateBlocks` responsible for remembering to pass
    // `"root"` instead of `null`. There is now no branch that returns anything but a real
    // parent TYPE, so there is no branch left that can skip the check that follows.
    const parentType = ((): string => {
      if (block.parent === undefined) return placementParentType ?? "root";
      const local = seen.get(block.parent);
      if (local !== undefined) return local.kind;
      if (isHandleShaped(block.parent)) {
        // RULING B: the handle's ACTUAL type, so it reaches the same canContain check every
        // other parent reaches. Returning null here would skip containment for exactly the
        // parent kind that points at a block this write did not create -- the one case where
        // the writer has the least idea what it is parenting into.
        const type = typeOfHandle(block.parent);
        if (type === null) {
          return fail(`${name} names parent '${block.parent}', which is not a live block in this record`);
        }
        return type;
      }
      return fail(`${name} names parent '${block.parent}', which is not defined above it`);
    })();

    if (!canContain(parentType, block.kind)) {
      fail(`${parentType} cannot contain ${block.kind}, so ${name} is not a valid child`);
    }

    // FIX ROUND 2: M2.5 § 4 drew the nesting line as "not yet supported", not "the model
    // cannot hold it" -- CONTAINMENT permits list-item to contain list arbitrarily deep, so
    // without this check `--blocks` would accept nesting the markdown door refuses, and the
    // two doors would disagree about what is WRITABLE (exactly the divergence the convergence
    // gate exists to catch). `parentDepth` mirrors `parentType`'s resolution -- same-write
    // label, then live handle -- so it is record-aware the same way: a live handle that is
    // ALREADY nested (from an earlier append) contributes its real depth, not zero, which is
    // what stops two successive one-level appends from stacking depth the ceiling forbids one
    // append at a time.
    const parentDepth = block.parent === undefined
      ? placementParentDepth
      : (seen.get(block.parent)?.childDepth ?? listDepthOfHandle(block.parent));

    if (isListKind(block.kind) && parentDepth > APPEND_MAX_LIST_NESTING) {
      fail(
        `${name} would nest a list ${parentDepth} levels deep, past the limit of ` +
        `${APPEND_MAX_LIST_NESTING} level(s) of nesting (M2.5 § 4 -- deeper is not yet supported)`,
      );
    }
    const childDepth = parentDepth + (isListKind(block.kind) ? 1 : 0);

    if (block.checked !== undefined && block.kind !== "list-item") {
      fail(`${name} has 'checked', which only a list-item may carry`);
    }
    if (block.lang !== undefined && block.kind !== "code") {
      fail(`${name} has 'lang', which only a code block may carry`);
    }

    for (const span of block.spans) {
      if (!span || typeof span !== "object" || Array.isArray(span)
        || Object.keys(span).some(key => !["type", "from", "to", "value"].includes(key))
        || (span.value !== undefined && typeof span.value !== "string")) fail(`${name} has an invalid span`);
      if (!APPEND_ALLOWED_MARKS.has(span.type as never)) {
        fail(`${name} has unsupported mark '${span.type}'. Legal marks: ${[...APPEND_ALLOWED_MARKS].sort().join(", ")}`);
      }
      if (!Number.isInteger(span.from) || !Number.isInteger(span.to)
        || span.from < 0 || span.to <= span.from || span.to > block.text.length) {
        fail(`${name} has an invalid '${span.type}' mark range`);
      }
      if (span.type === "link" && (typeof span.value !== "string" || span.value.length === 0)) {
        fail(`${name} has a link without a destination`);
      }
    }

    if (block.id !== undefined) seen.set(block.id, { kind: block.kind, childDepth });
  });
};
