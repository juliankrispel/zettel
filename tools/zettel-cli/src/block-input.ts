import { CONTAINMENT, canContain } from "@zettel/projection";
import { APPEND_ALLOWED_MARKS } from "../../collab-proto/src/client-core.ts";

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

// A handle is `<seat>:<counter>`. A label that could be mistaken for one is refused rather than
// resolved by precedence: one namespace, no shadowing, nothing to remember.
const HANDLE_SHAPED = /^[^\s:]+:\d+$/;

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
  return parsed.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    return {
      kind: typeof o["kind"] === "string" ? o["kind"] : "paragraph",
      text: typeof o["text"] === "string" ? o["text"] : "",
      spans: Array.isArray(o["spans"]) ? (o["spans"] as InputBlock["spans"]) : [],
      ...(typeof o["id"] === "string" ? { id: o["id"] } : {}),
      ...(typeof o["parent"] === "string" ? { parent: o["parent"] } : {}),
      ...(typeof o["checked"] === "boolean" ? { checked: o["checked"] } : {}),
      ...(typeof o["lang"] === "string" ? { lang: o["lang"] } : {}),
    };
  });
};

export const validateBlocks = (
  blocks: readonly InputBlock[],
  typeOfHandle: (handle: string) => string | null,   // RULING B: the TYPE, not just liveness
  placementParentType: string | null,
): void => {
  if (blocks.length === 0) {
    throw new Error("zettel append --blocks: no blocks. Nothing was written.");
  }
  // label -> kind, for blocks seen SO FAR. Built as we go, which is what makes a forward
  // reference structurally impossible rather than merely detected.
  const seen = new Map<string, string>();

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
      if (HANDLE_SHAPED.test(block.id)) {
        fail(`block ${index + 1} has label '${block.id}', which is shaped like a block handle`);
      }
      if (seen.has(block.id)) fail(`block ${index + 1} reuses label '${block.id}'`);
    }

    const parentType = ((): string | null => {
      if (block.parent === undefined) return placementParentType;
      const local = seen.get(block.parent);
      if (local !== undefined) return local;
      if (HANDLE_SHAPED.test(block.parent)) {
        // RULING B: the handle's ACTUAL type, so it reaches the same canContain check every
        // other parent reaches. Returning null here would skip containment for exactly the
        // parent kind that points at a block this write did not create -- the one case where
        // the writer has the least idea what it is parenting into.
        const type = typeOfHandle(block.parent);
        if (type === null) {
          fail(`${name} names parent '${block.parent}', which is not a live block in this record`);
        }
        return type;
      }
      return fail(`${name} names parent '${block.parent}', which is not defined above it`);
    })();

    if (parentType !== null && !canContain(parentType, block.kind)) {
      fail(`${parentType} cannot contain ${block.kind}, so ${name} is not a valid child`);
    }

    if (block.checked !== undefined && block.kind !== "list-item") {
      fail(`${name} has 'checked', which only a list-item may carry`);
    }
    if (block.lang !== undefined && block.kind !== "code") {
      fail(`${name} has 'lang', which only a code block may carry`);
    }

    for (const span of block.spans) {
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

    if (block.id !== undefined) seen.set(block.id, block.kind);
  });
};
